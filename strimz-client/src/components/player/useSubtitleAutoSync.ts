import { RefObject, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { API_URL } from '@/utils/constants';
import { Cue } from '@/utils/types';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectSubtitleFilePath } from '@/store/movies/movies.selectors';
import { setSubtitleDelay } from '@/store/movies/movies.slice';

export type AutoSyncState =
    | { status: 'idle' }
    | { status: 'syncing' }
    | { status: 'done' | 'failed'; message: string };

/** A line nobody says: a sound or music description ("[door slams]", "♪ ... ♪"), in SDH subtitles */
const isSpoken = (text: string) => {
    const plain = text.replace(/<[^>]+>/g, '').replace(/\{[^}]*\}/g, '').trim();
    if (!plain || /^[\s♪♫#*~-]+$/.test(plain)) return false;
    if (/^♪[\s\S]*♪$/.test(plain)) return false;
    const withoutDescriptions = plain.replace(/\[[^\]]*\]|\([^)]*\)/g, '').replace(/^[A-Z][A-Z .'-]+:/gm, '').trim();
    return /[\p{L}\p{N}]/u.test(withoutDescriptions);
};

const FAILURES: Record<string, string> = {
    'Too few subtitle lines around here': "There isn't enough dialogue around here to sync. Try again at a part where people talk.",
    'No delay clearly fits': "No delay clearly fits here. Try again at a part where people talk, or these subtitles may be for another version of the movie.",
    'Not enough of the movie could be heard yet': "Not enough of the movie has loaded yet. Try again in a moment.",
    'The video has no sound': "The video has no sound to sync with.",
};

const formatDelay = (delay: number) => `${delay > 0 ? '+' : ''}${delay.toFixed(1)}s`;

/**
 * Sets the subtitle delay that lines the subtitles up with the movie: the server listens to the
 * dialogue around where the user is and finds the best shift (see the backend's subsync). For
 * subtitles that are right but start early or late; ones made for another cut or frame rate drift,
 * and no single delay fixes them.
 */
export const useSubtitleAutoSync = (
    videoRef: RefObject<HTMLVideoElement | null>,
    src: string,
    cues: Cue[],
) => {
    const dispatch = useAppDispatch();
    const subtitleFilePath = useAppSelector(selectSubtitleFilePath);
    const [state, setState] = useState<AutoSyncState>({ status: 'idle' });

    // Another file: what was said about the last one no longer applies, and a sync still running
    // for it must not set this one's delay
    const runRef = useRef(0);
    const [syncedFor, setSyncedFor] = useState(subtitleFilePath);
    if (syncedFor !== subtitleFilePath) {
        setSyncedFor(subtitleFilePath);
        setState({ status: 'idle' });
    }
    useEffect(() => {
        runRef.current += 1;
    }, [subtitleFilePath]);

    const isAvailable = !!src && src.startsWith(`${API_URL}/stream/`) && cues.length > 0;

    const sync = async () => {
        const video = videoRef.current;
        if (!video || !isAvailable || state.status === 'syncing') return;
        const run = ++runRef.current;
        setState({ status: 'syncing' });

        try {
            const { data } = await axios.post<{ delay: number }>(`${API_URL}/stream/subsync`, {
                src,
                at: video.currentTime,
                cues: cues.filter((cue) => isSpoken(cue.text)).map((cue) => [cue.start, cue.end]),
            });
            if (run !== runRef.current) return;
            const delay = Math.round(data.delay * 10) / 10;
            dispatch(setSubtitleDelay(delay));
            setState({ status: 'done', message: delay === 0 ? 'Already in sync' : `Synced: delay set to ${formatDelay(delay)}` });
        } catch (error) {
            if (run !== runRef.current) return;
            const reason = axios.isAxiosError(error) ? (error.response?.data as { error?: string } | undefined)?.error : undefined;
            const message = (reason && FAILURES[reason])
                || (axios.isAxiosError(error) && error.response?.status === 501
                    ? "Syncing isn't available on this computer."
                    : "Couldn't sync: the movie's audio couldn't be read.");
            setState({ status: 'failed', message });
        }
    };

    return { state, sync, isAvailable };
};
