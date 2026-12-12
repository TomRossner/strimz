import { createHash } from 'crypto';

/**
 * The player's subtitles, for the TV: the TV's player reads them as a WebVTT file. The player sends
 * its cues as they are, with the timing it shows them at (its delay and rate), and how they look.
 */

export type SubtitleCue = { start: number; end: number; text: string };

export type SubtitleStyle = {
    /** '#rrggbb' */
    color: string;
    /** 'transparent', or 'rgba(r,g,b,a)' */
    background: string;
    /** A CSS font list ("Georgia, serif") */
    font: string;
    /** The player's size in pixels (30 is its medium) */
    size: number;
};

export type CastSubtitles = {
    cues: SubtitleCue[];
    /** A cue shows while (movie time × rate + delay) is within it, as in the player */
    delay: number;
    rate: number;
    language: string | null;
    style: SubtitleStyle;
};

export const MAX_CUES = 20000;
const MAX_TEXT = 2000;
const DEFAULT_SIZE = 30;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** The player's subtitles as sent, checked; null if they make no sense */
export const readSubtitles = (value: unknown): CastSubtitles | null => {
    if (!value || typeof value !== 'object') return null;
    const raw = value as Record<string, unknown>;
    if (!Array.isArray(raw.cues) || raw.cues.length > MAX_CUES) return null;
    const cues = raw.cues
        .filter((cue): cue is SubtitleCue => !!cue && isNumber(cue.start) && isNumber(cue.end) && cue.end > cue.start
            && typeof cue.text === 'string')
        .map((cue) => ({ start: cue.start, end: cue.end, text: cue.text.slice(0, MAX_TEXT) }));
    const style = (raw.style && typeof raw.style === 'object' ? raw.style : {}) as Record<string, unknown>;
    return {
        cues,
        delay: isNumber(raw.delay) ? raw.delay : 0,
        rate: isNumber(raw.rate) && raw.rate > 0.5 && raw.rate < 2 ? raw.rate : 1,
        language: typeof raw.language === 'string' ? raw.language.slice(0, 20) : null,
        style: {
            color: typeof style.color === 'string' ? style.color : '#ffffff',
            background: typeof style.background === 'string' ? style.background : 'transparent',
            font: typeof style.font === 'string' ? style.font : 'sans-serif',
            size: isNumber(style.size) ? style.size : DEFAULT_SIZE,
        },
    };
};

const vttTime = (seconds: number) => {
    const ms = Math.max(0, Math.round(seconds * 1000));
    const h = Math.floor(ms / 3600000);
    const m = Math.floor(ms / 60000) % 60;
    const s = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};

/** A cue's text as WebVTT takes it: no blank line (it would end the cue) and no arrow */
const vttText = (text: string) => text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .replace(/-->/g, '→');

/**
 * The subtitles as a WebVTT file, on the TV's clock: the TV's time 0 is the movie's `offset` (a
 * converted movie starts where it was asked to), and each cue is moved by the player's timing.
 */
export const toVtt = (subtitles: CastSubtitles, offset: number) => {
    const lines = ['WEBVTT', ''];
    for (const cue of subtitles.cues) {
        // Shown while time × rate + delay is in [start, end): from (start - delay) / rate
        const start = (cue.start - subtitles.delay) / subtitles.rate - offset;
        const end = (cue.end - subtitles.delay) / subtitles.rate - offset;
        const text = vttText(cue.text);
        if (end <= 0 || !text) continue;
        lines.push(`${vttTime(start)} --> ${vttTime(end)}`, text, '');
    }
    return lines.join('\n');
};

/** Stands for which subtitles they are and their timing (not their look): the content of their file */
export const subtitlesContentKey = ({ cues, delay, rate, language }: CastSubtitles) => createHash('sha1')
    .update(JSON.stringify({ cues, delay, rate, language }))
    .digest('hex');

/** '#rrggbb' or 'rgba(r,g,b,a)' as the TV takes colors ('#RRGGBBAA'), else the fallback */
const castColor = (value: string, fallback: string) => {
    if (/^#[0-9a-f]{6}$/i.test(value)) return `${value.toUpperCase()}FF`;
    if (value === 'transparent') return '#00000000';
    const rgba = value.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
    if (!rgba) return fallback;
    const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
    const alpha = rgba[4] === undefined ? 1 : Number(rgba[4]);
    return `#${hex(+rgba[1])}${hex(+rgba[2])}${hex(+rgba[3])}${hex(alpha * 255)}`.toUpperCase();
};

/** How the TV draws them, close to the player: its color, background, kind of font and size */
export const toTextTrackStyle = ({ color, background, font, size }: SubtitleStyle) => ({
    foregroundColor: castColor(color, '#FFFFFFFF'),
    backgroundColor: castColor(background, '#00000000'),
    // The player draws a shadow under the text
    edgeType: 'DROP_SHADOW',
    edgeColor: '#000000FF',
    fontGenericFamily: /monospace/i.test(font) ? 'MONOSPACED_SANS_SERIF' : /(^|,)\s*serif/i.test(font) ? 'SERIF' : 'SANS_SERIF',
    fontScale: Math.min(2, Math.max(0.5, Math.round((size / DEFAULT_SIZE) * 100) / 100)),
});
