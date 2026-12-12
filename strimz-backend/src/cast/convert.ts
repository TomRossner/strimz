import { spawn } from 'child_process';
import type { MediaProbe } from '../utils/transcode.js';
import { ffmpegPath, seekArgs } from '../utils/transcode.js';
import { checkCastable } from './compat.js';

/**
 * How a movie is sent to a TV, from the least changed to the most:
 * - direct: the file as it is (the TV seeks in it itself)
 * - convert: what the TV likely can't play is converted as it plays (4K to 1080p, HDR to SDR,
 *   5.1 AAC, DTS or TrueHD sound to Dolby AC3 5.1), the rest is copied
 * - strict: what every Chromecast plays: H.264 8-bit up to 1080p, stereo AAC
 * A TV that refuses one is given the next.
 */
export type CastLevel = 'direct' | 'convert' | 'strict';

type VideoPlan =
    | { copy: true }
    | { copy: false; downscale: boolean; hdr: 'smpte2084' | 'arib-std-b67' | null };

type AudioPlan = 'copy' | 'aac' | 'ac3' | 'none';

export type Conversion = {
    video: VideoPlan;
    audio: AudioPlan;
    /** The sound converted or copied (ffmpeg's 0:a:N), if any */
    audioIndex: number | null;
    audioChannels: number;
    /** The input has no timestamps of its own (AVI): ffmpeg makes them */
    makeTimestamps: boolean;
};

export type CastAttempt =
    | { level: 'direct'; contentType: string }
    | { level: 'convert' | 'strict'; conversion: Conversion };

/** What a converted movie is sent as: Matroska is written as it plays and takes any codec */
export const CONVERTED_TYPE = 'video/x-matroska';

const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;

const VIDEO_COPIED = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const AUDIO_COPIED = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'ac3', 'eac3']);
const AUDIO_COPIED_STRICT = new Set(['aac', 'mp3']);

/** How many channels ffmpeg's name for them stands for ("stereo", "5.1(side)", "6 channels"...) */
export const channelCount = (channels: string | null | undefined) => {
    if (!channels) return 2;
    const named: Record<string, number> = { mono: 1, stereo: 2, '2.1': 3, '3.0': 3, quad: 4, '4.0': 4, '5.0': 5, '5.1': 6, '6.1': 7, '7.1': 8 };
    const name = channels.replace(/\(.*\)$/, '').trim();
    if (named[name]) return named[name];
    const count = Number(name.match(/^(\d+) channels?$/)?.[1]);
    return count > 0 ? count : 2;
};

const isUltraHd = (probe: MediaProbe) => (probe.width ?? 0) > MAX_WIDTH || (probe.height ?? 0) > MAX_HEIGHT;
const isEightBit = (probe: MediaProbe) => !probe.pixelFormat || /^(yuv420p|yuvj420p|nv12)$/.test(probe.pixelFormat);
const hdrOf = (probe: MediaProbe) => (probe.colorTransfer === 'smpte2084' || probe.colorTransfer === 'arib-std-b67'
    ? probe.colorTransfer
    : null);

const planConversion = (probe: MediaProbe, strict: boolean): Conversion => {
    const codec = probe.videoCodec ?? '';
    const copyVideo = strict
        ? codec === 'h264' && isEightBit(probe) && !isUltraHd(probe)
        : VIDEO_COPIED.has(codec) && !isUltraHd(probe);

    const audio = probe.defaultAudio !== null ? probe.audio[probe.defaultAudio] : null;
    let audioPlan: AudioPlan = 'none';
    if (audio) {
        const channels = channelCount(audio.channels);
        // AAC in 5.1 is what some TVs refuse while they play Dolby's 5.1
        const copyAudio = strict
            ? AUDIO_COPIED_STRICT.has(audio.codec) && channels <= 2
            : AUDIO_COPIED.has(audio.codec) && !(audio.codec === 'aac' && channels > 2);
        audioPlan = copyAudio ? 'copy' : !strict && channels > 2 ? 'ac3' : 'aac';
    }

    return {
        video: copyVideo ? { copy: true } : { copy: false, downscale: isUltraHd(probe), hdr: hdrOf(probe) },
        audio: audioPlan,
        audioIndex: audio ? audio.index : null,
        audioChannels: audio ? channelCount(audio.channels) : 0,
        makeTimestamps: /\bavi\b/.test(probe.container ?? ''),
    };
};

/**
 * The ways to try sending a movie, in order. A step that would send the same thing as the one
 * before it is left out.
 */
export const planAttempts = (probe: MediaProbe): CastAttempt[] => {
    const attempts: CastAttempt[] = [];
    const check = checkCastable(probe);
    if (check.castable) attempts.push({ level: 'direct', contentType: check.contentType });
    if (!probe.videoCodec) return attempts;

    const convert = planConversion(probe, false);
    const strict = planConversion(probe, true);
    attempts.push({ level: 'convert', conversion: convert });
    if (JSON.stringify(strict) !== JSON.stringify(convert)) attempts.push({ level: 'strict', conversion: strict });
    return attempts;
};

/**
 * The kind of movie as far as TVs are concerned: a TV that needed converting for one movie needs
 * the same for another of the same kind (the same 4K HEVC with 5.1 AAC, say).
 */
export const movieKind = (probe: MediaProbe) => {
    const audio = probe.defaultAudio !== null ? probe.audio[probe.defaultAudio] : null;
    const container = /\bmp4\b|\bmov\b/.test(probe.container ?? '') ? 'mp4'
        : /\bmatroska\b|\bwebm\b/.test(probe.container ?? '') ? 'mkv' : probe.container ?? '?';
    return [
        container,
        probe.videoCodec ?? '-',
        isUltraHd(probe) ? 'uhd' : 'hd',
        isEightBit(probe) ? '8bit' : 'hibit',
        hdrOf(probe) ?? 'sdr',
        audio?.codec ?? '-',
        audio && channelCount(audio.channels) > 2 ? 'surround' : 'stereo',
    ].join('|');
};

/** For the log: what an attempt sends */
export const describeAttempt = (attempt: CastAttempt) => {
    if (attempt.level === 'direct') return 'the file as it is';
    const { video, audio } = attempt.conversion;
    const picture = video.copy ? 'picture copied'
        : `picture converted to H.264${video.downscale ? ' 1080p' : ''}${video.hdr ? ' SDR' : ''}`;
    const sound = { copy: 'sound copied', aac: 'sound converted to stereo AAC', ac3: 'sound converted to AC3', none: 'no sound' }[audio];
    return `${attempt.level}: ${picture}, ${sound}`;
};

// ---------- Encoding ----------

type Encoder = 'h264_nvenc' | 'h264_qsv' | 'h264_amf' | 'libx264';

/** The graphics card's encoders, tried in this order: much faster than the processor's */
const HARDWARE_ENCODERS: Encoder[] = ['h264_nvenc', 'h264_qsv', 'h264_amf'];
const ENCODER_TEST_MS = 10000;

const RATE = ['-b:v', '8M', '-maxrate', '12M', '-bufsize', '16M'];
const ENCODER_ARGS: Record<Encoder, string[]> = {
    h264_nvenc: ['-c:v', 'h264_nvenc', '-preset', 'p4', '-rc', 'vbr', '-cq', '21', ...RATE, '-profile:v', 'high'],
    h264_qsv: ['-c:v', 'h264_qsv', '-preset', 'medium', ...RATE, '-profile:v', 'high'],
    h264_amf: ['-c:v', 'h264_amf', '-quality', 'balanced', '-rc', 'vbr_peak', ...RATE, '-profile:v', 'high'],
    libx264: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-maxrate', '12M', '-bufsize', '16M', '-profile:v', 'high', '-level:v', '4.1'],
};

/** Whether an encoder works here: ffmpeg lists them all, but each needs its maker's graphics card */
const encoderWorks = (encoder: Encoder) => new Promise<boolean>((resolve) => {
    if (!ffmpegPath) return resolve(false);
    const ffmpeg = spawn(ffmpegPath, [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.2',
        '-frames:v', '2', '-vf', `format=${encoder === 'h264_qsv' ? 'nv12' : 'yuv420p'}`,
        '-c:v', encoder, '-f', 'null', '-',
    ], { windowsHide: true });
    const timer = setTimeout(() => ffmpeg.kill('SIGKILL'), ENCODER_TEST_MS);
    ffmpeg.on('error', () => {
        clearTimeout(timer);
        resolve(false);
    });
    ffmpeg.on('close', (code) => {
        clearTimeout(timer);
        resolve(code === 0);
    });
});

let encoder: Promise<Encoder> | null = null;

/** The fastest H.264 encoder that works on this computer, found once */
export const pickEncoder = () => {
    encoder ??= (async () => {
        let picked: Encoder = 'libx264';
        for (const candidate of HARDWARE_ENCODERS) {
            if (await encoderWorks(candidate)) {
                picked = candidate;
                break;
            }
        }
        console.log(`[cast] Video is converted with ${picked}`);
        return picked;
    })();
    return encoder;
};

const videoFilters = (video: Extract<VideoPlan, { copy: false }>, encoder: Encoder) => {
    const filters = [video.downscale
        ? `scale=${MAX_WIDTH}:${MAX_HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2`
        // Encoders need an even size
        : 'scale=trunc(iw/2)*2:trunc(ih/2)*2'];
    if (video.hdr) {
        // HDR's brightness squeezed into what an SDR picture holds (H.264 on a Chromecast is SDR)
        filters.push(
            `zscale=tin=${video.hdr}:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=100`,
            'format=gbrpf32le',
            'zscale=p=bt709',
            'tonemap=tonemap=hable:desat=0',
            'zscale=t=bt709:m=bt709:r=tv',
        );
    }
    filters.push(`format=${encoder === 'h264_qsv' ? 'nv12' : 'yuv420p'}`);
    return filters.join(',');
};

/**
 * Starts ffmpeg writing the movie for the TV from `start`, as Matroska that plays as it arrives.
 * Converted video starts exactly at `start`; copied video starts on the keyframe before it (see
 * findStreamStart), which is then the stream's time 0.
 */
export const startConversion = (conversion: Conversion, src: string, start: number, videoEncoder: Encoder | null) => {
    if (!ffmpegPath) throw new Error('ffmpeg is not available');
    const { video, audio, audioIndex } = conversion;

    const videoArgs = video.copy
        ? ['-c:v', 'copy']
        : [
            '-vf', videoFilters(video, videoEncoder ?? 'libx264'),
            ...ENCODER_ARGS[videoEncoder ?? 'libx264'],
            // A keyframe every 2 seconds: the TV can start soon after any of them
            '-force_key_frames', 'expr:gte(t,n_forced*2)',
        ];

    const audioArgs = audio === 'none' || audioIndex === null ? ['-an']
        : audio === 'copy' ? ['-c:a', 'copy']
            : audio === 'ac3' ? ['-c:a', 'ac3', '-ac', String(Math.min(6, conversion.audioChannels)), '-b:a', '640k']
                : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k'];

    const args = [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-protocol_whitelist', 'http,tcp',
        ...(conversion.makeTimestamps ? ['-fflags', '+genpts'] : []),
        // Copied video can only start on a keyframe (before `start`): the sound starts there too,
        // not at `start`. (Starting seconds after the picture, it made the TV show subtitles late.)
        ...(conversion.video.copy && start > 0 ? ['-noaccurate_seek'] : []),
        ...seekArgs(start),
        '-i', src,
        '-map', '0:v:0',
        ...(audioIndex !== null && audio !== 'none' ? ['-map', `0:a:${audioIndex}`] : []),
        ...videoArgs,
        ...audioArgs,
        '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
        '-max_muxing_queue_size', '1024',
        '-f', 'matroska',
        'pipe:1',
    ];
    return spawn(ffmpegPath, args, { windowsHide: true });
};

export type { Encoder };
