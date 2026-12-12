import { RefObject, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { API_URL } from '@/utils/constants';
import { Cue } from '@/utils/types';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectSubtitleDelay, selectSubtitleFilePath, selectSubtitleRate } from '@/store/movies/movies.selectors';
import { setSubtitleDelay, setSubtitleRate } from '@/store/movies/movies.slice';

export type AutoSyncState =
    | { status: 'idle' }
    | { status: 'syncing' }
    | { status: 'done'; message: string }
    /** canRetry: whether syncing again (elsewhere, or later) could turn out otherwise */
    | { status: 'failed'; message: string; canRetry: boolean };

/**
 * A line nobody says: a sound or music description ("[door slams]", "♪ ... ♪"), in SDH subtitles.
 * Any language: right-to-left files stored in visual order (Hebrew, Arabic) have the brackets
 * the other way round ("]דלת נטרקת[").
 */
const isSpoken = (text: string) => {
    const plain = text.replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').trim();
    if (!plain || /^[\s♪♫#*~-]+$/.test(plain)) return false;
    if (/^♪[\s\S]*♪$/.test(plain)) return false;
    const withoutDescriptions = plain
        .replace(/\[[^\]]*\]|\([^)]*\)|\][^[]*\[|\)[^(]*\(/g, '')
        .replace(/^[A-Z][A-Z .'-]+:/gm, '')
        .trim();
    return /[\p{L}\p{N}]/u.test(withoutDescriptions);
};

const FAILURES: Record<string, string> = {
    'Too few subtitle lines around here': "There isn't enough dialogue around here to sync. Try again at a part where people talk.",
    'Too few lines for the dialogue': "These subtitles only have lines for a small part of the dialogue (for example, only the parts in another language), too few to sync by listening. Set the delay by hand instead.",
    'No delay clearly fits':"No delay clearly fits here. Try again at a part where people talk, or these subtitles may be for another version of the movie.",
    'Not enough of the movie could be heard yet': "Not enough of the movie has loaded yet. Try again in a moment.",
    'The video has no sound': "The video has no sound to sync with.",
};

/** Failures about the subtitles or the video themselves: syncing again would only say the same */
const FINAL_FAILURES = new Set(['Too few lines for the dialogue', 'The video has no sound']);

export const formatDelay = (delay: number) => `${delay > 0 ? '+' : ''}${Math.round(delay * 100) / 100}s`;

/** Speeds subtitles are commonly timed for, against this file's: subtitle seconds per movie second */
const KNOWN_SPEEDS = [
    { rate: 24 / 23.976, subtitles: '23.976', movie: '24' },
    { rate: 23.976 / 24, subtitles: '24', movie: '23.976' },
    { rate: 25 / 24, subtitles: '24', movie: '25' },
    { rate: 24 / 25, subtitles: '25', movie: '24' },
    { rate: 25 / 23.976, subtitles: '23.976', movie: '25' },
    { rate: 23.976 / 25, subtitles: '25', movie: '23.976' },
];

/** A speed correction in words: "23.976 → 24 fps", or the percentage for an unusual one */
export const describeSubtitleRate = (rate: number) => {
    const known = KNOWN_SPEEDS.find((speed) => Math.abs(speed.rate - rate) < 0.00005);
    if (known) return `${known.subtitles} → ${known.movie} fps`;
    const percent = Math.round((rate - 1) * 10000) / 100;
    return `${percent > 0 ? '+' : ''}${percent}% speed`;
};

/** To 0.05s: finer than the sync can tell, and short to read */
const roundDelay = (delay: number) => Math.round(delay * 20) / 20;

/** How long a success stays on the video; a failure stays until dismissed */
const SUCCESS_TOAST_MS = 6000;

/**
 * Sets the subtitle delay that lines the subtitles up with the movie: the server listens to the
 * dialogue around where the user is and finds the best shift (see the backend's subsync). For
 * subtitles that are right but start early or late; ones made for another cut or frame rate drift,
 * and no single delay fixes them.
 *
 * The result shows as a toast over the video (the subtitles panel may be closed by then), with
 * Undo to put back the delay it replaced.
 */
export const useSubtitleAutoSync = (
    videoRef: RefObject<HTMLVideoElement | null>,
    src: string,
    cues: Cue[],
) => {
    const dispatch = useAppDispatch();
    const subtitleFilePath = useAppSelector(selectSubtitleFilePath);
    const subtitleDelay = useAppSelector(selectSubtitleDelay);
    const subtitleRate = useAppSelector(selectSubtitleRate);
    const [state, setState] = useState<AutoSyncState>({ status: 'idle' });
    const [isToastShown, setIsToastShown] = useState(false);
    // The timing before the last successful sync, for Undo
    const [previous, setPrevious] = useState<{ delay: number; rate: number } | null>(null);

    // Another file: what was said about the last one no longer applies, and a sync still running
    // for it must not set this one's delay
    const runRef = useRef(0);
    const [syncedFor, setSyncedFor] = useState(subtitleFilePath);
    if (syncedFor !== subtitleFilePath) {
        setSyncedFor(subtitleFilePath);
        setState({ status: 'idle' });
        setIsToastShown(false);
        setPrevious(null);
    }
    useEffect(() => {
        runRef.current += 1;
    }, [subtitleFilePath]);

    // A success fades on its own: the subtitles themselves show whether it worked
    useEffect(() => {
        if (!isToastShown || state.status !== 'done') return;
        const timeout = setTimeout(() => setIsToastShown(false), SUCCESS_TOAST_MS);
        return () => clearTimeout(timeout);
    }, [isToastShown, state]);

    const isAvailable = !!src && src.startsWith(`${API_URL}/stream/`) && cues.length > 0;

    const sync = async () => {
        const video = videoRef.current;
        if (!video || !isAvailable || state.status === 'syncing') return;
        const run = ++runRef.current;
        const before = { delay: subtitleDelay, rate: subtitleRate };
        setState({ status: 'syncing' });
        setIsToastShown(true);

        try {
            const { data } = await axios.post<{ delay: number; rate?: number }>(`${API_URL}/stream/subsync`, {
                src,
                at: video.currentTime,
                cues: cues.filter((cue) => isSpoken(cue.text)).map((cue) => [cue.start, cue.end]),
            });
            if (run !== runRef.current) return;
            const delay = roundDelay(data.delay);
            const rate = data.rate && Number.isFinite(data.rate) ? data.rate : 1;
            dispatch(setSubtitleDelay(delay));
            dispatch(setSubtitleRate(rate));
            const isUnchanged = delay === before.delay && rate === before.rate;
            setPrevious(isUnchanged ? null : before);
            setState({
                status: 'done',
                message: isUnchanged
                    ? 'Subtitles are already in sync'
                    : rate !== 1
                        ? `Subtitles synced: timed for another speed (${describeSubtitleRate(rate)}), corrected`
                        : `Subtitles synced: delay set to ${formatDelay(delay)}`,
            });
        } catch (error) {
            if (run !== runRef.current) return;
            const reason = axios.isAxiosError(error) ? (error.response?.data as { error?: string } | undefined)?.error : undefined;
            const message = (reason && FAILURES[reason])
                || (axios.isAxiosError(error) && error.response?.status === 501
                    ? "Syncing isn't available on this computer."
                    : "Couldn't sync: the movie's audio couldn't be read.");
            setPrevious(null);
            setState({ status: 'failed', message, canRetry: !(reason && FINAL_FAILURES.has(reason)) });
        }
    };

    /** Puts back the timing the last sync replaced */
    const undo = () => {
        if (!previous) return;
        dispatch(setSubtitleDelay(previous.delay));
        dispatch(setSubtitleRate(previous.rate));
        setState({ status: 'done', message: `Delay put back to ${formatDelay(previous.delay)}` });
        setPrevious(null);
        setIsToastShown(false);
    };

    const dismissToast = () => setIsToastShown(false);

    return { state, sync, undo, canUndo: previous !== null, isToastShown, dismissToast, isAvailable };
};

export type SubtitleAutoSync = ReturnType<typeof useSubtitleAutoSync>;
