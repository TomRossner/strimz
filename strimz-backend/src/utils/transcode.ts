import { spawn } from 'child_process';
import { createRequire } from 'module';

// A CommonJS package whose export is the path to its ffmpeg binary (null on an unsupported system)
export const ffmpegPath: string | null = createRequire(import.meta.url)('ffmpeg-static');

/**
 * Audio the app's player (Chromium's <video>) can decode. Anything else (DTS, AC3, E-AC3,
 * TrueHD...) plays as silent video, so it is converted to AAC on the fly instead.
 */
const PLAYABLE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);

/** Video the player can show: only these can be copied as they are into the converted stream */
const PLAYABLE_VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);

const PROBE_TIMEOUT_MS = 30000;

export type AudioStream = {
    /** Its position among the file's audio streams (ffmpeg's 0:a:N) */
    index: number;
    codec: string;
    language: string | null;
    isDefault: boolean;
    /** ffmpeg's name for its channels ("stereo", "5.1(side)"...) */
    channels: string | null;
};

export type MediaProbe = {
    /** ffmpeg's names for the file's format ("matroska,webm", "mov,mp4,m4a,3gp,3g2,mj2"...) */
    container: string | null;
    duration: number;
    /** The file's first timestamp: usually 0, but some formats start later (e.g. MPEG-TS) */
    startTime: number;
    videoCodec: string | null;
    /** The picture's size in pixels, when ffmpeg says it */
    width: number | null;
    height: number | null;
    /** The picture's frame rate (e.g. 23.976, 24, 25), when ffmpeg says it */
    fps: number | null;
    /** How the picture is stored ("yuv420p", "yuv420p10le"...), when ffmpeg says it */
    pixelFormat: string | null;
    /** How brightness is encoded: "smpte2084" (HDR10), "arib-std-b67" (HLG), "bt709"... when the file says */
    colorTransfer: string | null;
    audio: AudioStream[];
    /** The audio that plays by default, as an index into audio (null: no audio) */
    defaultAudio: number | null;
    /** The audio can't be played as it is, but converting it makes the file playable */
    needsTranscode: boolean;
};

export const isTranscodeAvailable = () => !!ffmpegPath;

const parseDuration = (text: string) => {
    const match = text.match(/Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (!match) return 0;
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
};

/** Reads ffmpeg's description of an input ("Stream #0:1(fre): Audio: dts (DTS), ... (default)") */
export const parseProbe = (text: string): MediaProbe => {
    const audio: AudioStream[] = [];
    let videoCodec: string | null = null;
    let fps: number | null = null;
    let width: number | null = null;
    let height: number | null = null;
    let pixelFormat: string | null = null;
    let colorTransfer: string | null = null;

    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/Stream #0:\d+(?:\[0x[0-9a-f]+\])?(?:\(([a-z]{2,3})\))?: (Video|Audio): ([a-z0-9_]+)/i);
        if (!match) continue;
        const [, language, kind, codec] = match;
        if (kind === 'Video') {
            // Cover art is stored as a video stream too: the first real one is the movie
            if (!videoCodec && !/attached pic/.test(line)) {
                videoCodec = codec.toLowerCase();
                const rate = Number(line.match(/, (\d+(?:\.\d+)?) fps/)?.[1]);
                fps = rate > 0 ? rate : null;
                // ", 3840x1600 [SAR 1:1 DAR 12:5],": the first WIDTHxHEIGHT after the codec
                const size = line.match(/, (\d{2,5})x(\d{2,5})\b/);
                if (size) {
                    width = Number(size[1]);
                    height = Number(size[2]);
                }
                // ", yuv420p10le(tv, bt2020nc/bt2020/smpte2084, progressive)," or ", yuv420p(progressive),":
                // the format, then its range and colors (one name for all three, or space/primaries/transfer)
                const format = line.match(/, ((?:yuvj?|p0|nv|gray|rgb|bgr|gbr)[a-z0-9_]*)(?:\(([^)]*)\))?, \d{2,5}x\d{2,5}/);
                if (format) {
                    pixelFormat = format[1];
                    for (const part of (format[2] ?? '').split(',').map((item) => item.trim())) {
                        if (part.includes('/')) colorTransfer = part.split('/')[2] ?? null;
                        else if (/^(bt|smpte|arib)/.test(part)) colorTransfer = part;
                    }
                }
            }
            continue;
        }
        audio.push({
            index: audio.length,
            codec: codec.toLowerCase(),
            language: language && language !== 'und' ? language : null,
            isDefault: /\(default\)/.test(line),
            channels: line.match(/\d+ Hz, ([^,]+),/)?.[1]?.trim() ?? null,
        });
    }

    const defaultStream = audio.find((stream) => stream.isDefault) ?? audio[0];
    const defaultAudio = defaultStream ? defaultStream.index : null;
    const needsTranscode = !!defaultStream
        && !PLAYABLE_AUDIO.has(defaultStream.codec)
        && !!videoCodec
        && PLAYABLE_VIDEO.has(videoCodec);

    const startTime = Number(text.match(/Duration: [^,]+, start: (-?\d+(?:\.\d+)?)/)?.[1] ?? 0);

    const container = text.match(/Input #0, (.+?), from /)?.[1] ?? null;

    return {
        container, duration: parseDuration(text), startTime, videoCodec, width, height, fps, pixelFormat, colorTransfer,
        audio, defaultAudio, needsTranscode,
    };
};

const probes = new Map<string, Promise<MediaProbe>>();

/**
 * Describes a video's streams. Run once per source: ffmpeg reads the start of the file (and,
 * for a torrent, waits for those pieces), which can take a few seconds.
 */
export const probeMedia = (src: string, cacheKey = src): Promise<MediaProbe> => {
    const cached = probes.get(cacheKey);
    if (cached) return cached;

    const probe = new Promise<MediaProbe>((resolve, reject) => {
        if (!ffmpegPath) return reject(new Error('ffmpeg is not available'));

        // No output: ffmpeg describes the input, then exits complaining there is nothing to do
        const ffmpeg = spawn(ffmpegPath, [
            '-hide_banner', '-nostdin',
            '-protocol_whitelist', 'http,tcp',
            '-i', src,
        ], { windowsHide: true });

        let output = '';
        ffmpeg.stderr.on('data', (chunk) => { output += chunk.toString(); });

        const timer = setTimeout(() => {
            ffmpeg.kill('SIGKILL');
            reject(new Error('Timed out reading the video'));
        }, PROBE_TIMEOUT_MS);

        ffmpeg.on('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        ffmpeg.on('close', () => {
            clearTimeout(timer);
            if (!/Input #0/.test(output)) return reject(new Error('The video could not be read'));
            resolve(parseProbe(output));
        });
    });

    probes.set(cacheKey, probe);
    // A failure isn't remembered: the torrent may just not have had the pieces yet
    probe.catch(() => probes.delete(cacheKey));
    return probe;
};

/**
 * Where a converted stream asked to start at `at` really starts, in the source's timestamps.
 * The picture is copied, and copied video can only start on a keyframe: ffmpeg starts at the
 * one before `at` (up to several seconds earlier), and that frame is the stream's time 0. The
 * player adds this to its clock to show the movie's time. Asks ffmpeg for the first frame it
 * gives from there, as startTranscode will (same input, same -ss: same keyframe).
 */
export const findStreamStart = (src: string, at: number): Promise<number> => new Promise((resolve, reject) => {
    if (!ffmpegPath) return reject(new Error('ffmpeg is not available'));

    // framecrc lists each packet: '#tb 0: 1/1000', then '0, pts, dts, duration, size, crc'
    const ffmpeg = spawn(ffmpegPath, [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-protocol_whitelist', 'http,tcp',
        ...seekArgs(at),
        '-copyts',
        '-i', src,
        '-map', '0:v:0', '-c', 'copy', '-frames:v', '1',
        '-f', 'framecrc', '-',
    ], { windowsHide: true });

    let output = '';
    ffmpeg.stdout.on('data', (chunk) => { output += chunk.toString(); });
    const timer = setTimeout(() => {
        ffmpeg.kill('SIGKILL');
        reject(new Error('Timed out finding where the video starts'));
    }, PROBE_TIMEOUT_MS);

    ffmpeg.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
    });
    ffmpeg.on('close', () => {
        clearTimeout(timer);
        const timeBase = output.match(/#tb 0: (\d+)\/(\d+)/);
        const packet = output.match(/^0,\s*(-?\d+),/m);
        if (!timeBase || !packet) return reject(new Error('Could not find where the video starts'));
        resolve(Number(packet[1]) * Number(timeBase[1]) / Number(timeBase[2]));
    });
});

export const seekArgs = (at: number) => (at > 0 ? ['-ss', at.toFixed(3)] : []);

type TranscodeOptions = {
    src: string;
    /** Where to start, in seconds */
    start: number;
    /** Which audio stream (ffmpeg's 0:a:N) */
    audio: number;
};

/**
 * Starts ffmpeg re-streaming a video as Matroska that plays as it arrives: the picture is copied
 * as it is (cheap), only the audio is converted to stereo AAC. The stream's time 0 is the keyframe
 * findStreamStart gives for the same start: the player adds that time to its clock. (Keeping the
 * source's timestamps instead doesn't work: the player's clock starts at 0 on a stream like this
 * one, which can't be seeked, and it waits there for frames that never come.)
 */
export const startTranscode = ({ src, start, audio }: TranscodeOptions) => {
    if (!ffmpegPath) throw new Error('ffmpeg is not available');

    const args = [
        '-hide_banner', '-nostdin', '-loglevel', 'error',
        '-protocol_whitelist', 'http,tcp',
        ...seekArgs(start),
        '-i', src,
        '-map', '0:v:0',
        '-map', `0:a:${audio}`,
        '-c:v', 'copy',
        '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
        '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
        '-f', 'matroska',
        'pipe:1',
    ];

    return spawn(ffmpegPath, args, { windowsHide: true });
};
