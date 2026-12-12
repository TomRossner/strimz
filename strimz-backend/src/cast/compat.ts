import type { MediaProbe } from '../utils/transcode.js';

/**
 * What a TV with Chromecast built in (Google TV, Android TV) plays as it is. An older Chromecast
 * plays less (no HEVC, often no MKV): the TV then refuses to load the movie, and the user is told.
 */
const CASTABLE_VIDEO = new Set(['h264', 'hevc', 'vp8', 'vp9', 'av1']);
const CASTABLE_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac', 'ac3', 'eac3']);

const AUDIO_NAMES: Record<string, string> = {
    dts: 'DTS',
    truehd: 'Dolby TrueHD',
    mlp: 'Dolby TrueHD',
    pcm_s16le: 'PCM',
    pcm_s24le: 'PCM',
};

export type CastCheck =
    | { castable: true; contentType: string }
    | { castable: false; reason: string };

/** Whether the movie can be sent to the TV as it is, and its type for the TV if so */
export const checkCastable = (probe: MediaProbe): CastCheck => {
    const container = probe.container || '';
    const isMp4 = /\bmp4\b|\bmov\b/.test(container);
    const isMatroska = /\bmatroska\b|\bwebm\b/.test(container);
    if (!isMp4 && !isMatroska) {
        return { castable: false, reason: `This file's format (${container.split(',')[0] || 'unknown'}) can't be cast yet.` };
    }

    if (!probe.videoCodec || !CASTABLE_VIDEO.has(probe.videoCodec)) {
        return { castable: false, reason: `This movie's video (${probe.videoCodec?.toUpperCase() || 'unknown'}) can't be cast yet.` };
    }

    const audio = probe.defaultAudio !== null ? probe.audio[probe.defaultAudio] : null;
    if (audio && !CASTABLE_AUDIO.has(audio.codec)) {
        const name = AUDIO_NAMES[audio.codec] || audio.codec.toUpperCase();
        return { castable: false, reason: `This movie's sound (${name}) can't be played on a TV yet.` };
    }

    return { castable: true, contentType: isMp4 ? 'video/mp4' : 'video/x-matroska' };
};
