import { RefObject, useEffect, useState } from 'react';
import axios from 'axios';
import { API_URL } from '@/utils/constants';

type AudioProbe = {
    needsTranscode: boolean;
    duration?: number;
    defaultAudio?: number | null;
    audio?: { codec: string }[];
};

export type AudioTranscodeState = {
    /** The audio being converted (e.g. 'dts'), while it is */
    convertingCodec: string | null;
    /** Converting failed: the video plays as it is, without sound */
    failed: boolean;
};

const NATIVE_TIME = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
const NATIVE_RATE = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'playbackRate')!;

const nativeTime = (video: HTMLVideoElement) => NATIVE_TIME.get!.call(video) as number;
const nativeRate = (video: HTMLVideoElement) => NATIVE_RATE.get!.call(video) as number;
const setNativeRate = (video: HTMLVideoElement, rate: number) => NATIVE_RATE.set!.call(video, rate);

/** Only the app's own streams can be converted (the server refuses anything else) */
const isOwnStream = (src: string) => src.startsWith(`${API_URL}/stream/`);

const NOT_CONVERTING: AudioTranscodeState = { convertingCodec: null, failed: false };

const PROBE_RETRIES = 3;
const PROBE_RETRY_DELAY_MS = 5000;

/**
 * Plays videos whose audio the player can't decode (DTS, AC3, TrueHD...: silent otherwise) by
 * switching to a stream the server converts on the fly: same picture, AAC audio.
 *
 * That stream can't be seeked: each jump asks the server for a new one starting there. It starts
 * on the keyframe before the requested time (the server says which), plays the few seconds up to
 * it fast, then plays normally. The video element's currentTime and duration are overridden to
 * give the movie's time (not the stream's), and setting currentTime jumps: the rest of the player
 * (controls, subtitles, saved position) works on it as on any video.
 */
export const useAudioTranscode = (
    videoRef: RefObject<HTMLVideoElement | null>,
    src: string,
    isVideoMounted: boolean,
): AudioTranscodeState => {
    const [probe, setProbe] = useState<{ src: string; result: AudioProbe } | null>(null);
    const [state, setState] = useState<{ src: string; value: AudioTranscodeState } | null>(null);

    const [attempt, setAttempt] = useState({ src, count: 0 });
    const attemptCount = attempt.src === src ? attempt.count : 0;

    // Read the video's audio as soon as its source is known (while the waiting screen shows)
    useEffect(() => {
        if (!src || !isOwnStream(src)) return;
        let cancelled = false;
        let retry: ReturnType<typeof setTimeout> | undefined;
        axios.get<AudioProbe>(`${API_URL}/stream/probe`, { params: { src } })
            .then(({ data }) => {
                if (!cancelled) setProbe({ src, result: data });
            })
            .catch((error) => {
                if (cancelled) return;
                // A torrent may not have its first pieces yet: try again a few times. Not knowing
                // just means playing the video as it is.
                if (attemptCount < PROBE_RETRIES) {
                    retry = setTimeout(() => setAttempt({ src, count: attemptCount + 1 }), PROBE_RETRY_DELAY_MS);
                } else {
                    console.warn('Could not read the video\'s audio:', error);
                }
            });
        return () => {
            cancelled = true;
            clearTimeout(retry);
        };
    }, [src, attemptCount]);

    const result = probe?.src === src ? probe.result : null;
    const needsTranscode = !!result?.needsTranscode;

    useEffect(() => {
        const video = videoRef.current;
        if (!isVideoMounted || !video || !result || !needsTranscode) return;

        const duration = result.duration && result.duration > 0 ? result.duration : NaN;
        const audioIndex = result.defaultAudio ?? 0;
        const codec = result.audio?.[audioIndex]?.codec || 'audio';

        // The movie time of the stream's time 0
        let offset = 0;
        // After a jump, the time shown until the stream gets there
        let pendingTime: number | null = null;
        // The stream's time to fast-forward to (null: playing normally)
        let catchUpTo: number | null = null;
        // The speed the user chose, put back after fast-forwarding
        let userRate = nativeRate(video);
        let jumpId = 0;
        let frame = 0;
        let disposed = false;

        setState({ src, value: { convertingCodec: codec, failed: false } });

        const stopCatchUp = () => {
            cancelAnimationFrame(frame);
            frame = 0;
            if (catchUpTo !== null) setNativeRate(video, userRate);
            catchUpTo = null;
            pendingTime = null;
        };

        // Plays the stream's lead-in (from the keyframe to the requested time) fast, slowing
        // down near the end so it stops on time. Waits while paused.
        const catchUp = () => {
            frame = 0;
            if (disposed || catchUpTo === null) return;
            const left = catchUpTo - nativeTime(video);
            if (left <= 0.02) {
                stopCatchUp();
                return;
            }
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
                setNativeRate(video, left > 2 ? 16 : left > 0.6 ? 4 : 1.5);
            }
            frame = requestAnimationFrame(catchUp);
        };

        const fail = (error: unknown) => {
            if (disposed) return;
            console.error('Audio conversion failed, playing the video as it is:', error);
            const resumeAt = pendingTime ?? nativeTime(video) + offset;
            // Back to the original video (restore reloads it), where it was
            video.addEventListener('loadedmetadata', () => {
                NATIVE_TIME.set!.call(video, resumeAt);
            }, { once: true });
            restore();
            setState({ src, value: { convertingCodec: null, failed: true } });
        };

        const jump = async (time: number) => {
            if (!Number.isFinite(time)) return;
            const target = Math.max(0, Number.isFinite(duration) ? Math.min(time, duration - 0.5) : time);
            const id = ++jumpId;
            if (catchUpTo === null) userRate = nativeRate(video);
            cancelAnimationFrame(frame);
            pendingTime = target;

            let streamStart: number;
            try {
                const { data } = await axios.get<{ offset: number }>(`${API_URL}/stream/transcode/start`, {
                    params: { src, at: target },
                });
                streamStart = data.offset;
            } catch (error) {
                if (id === jumpId) fail(error);
                return;
            }
            if (disposed || id !== jumpId) return;

            offset = streamStart;
            catchUpTo = target - streamStart;
            const shouldPlay = wantsToPlay;
            // Loading resets the speed and, with autoplay, would play a paused video
            video.autoplay = shouldPlay;
            video.addEventListener('loadedmetadata', () => {
                if (disposed || id !== jumpId) return;
                setNativeRate(video, userRate);
                catchUp();
            }, { once: true });
            // Set on the element, this source wins over the <source> child (the original video)
            video.src = `${API_URL}/stream/transcode?${new URLSearchParams({
                src,
                start: target.toFixed(3),
                audio: String(audioIndex),
            })}`;
            if (shouldPlay) video.play().catch(() => {});
        };

        // Whether the video should be playing. Not video.paused: before it first starts (still
        // buffering, which is usually when the switch happens) a video that is about to autoplay
        // is paused too, and switching then left it paused. Swapping the source fires no pause
        // event, so these follow the user (and the end of the movie) only.
        let wantsToPlay = !(video.paused && video.played.length > 0);
        const onPlay = () => { wantsToPlay = true; };
        const onPause = () => { wantsToPlay = false; };

        const onError = () => {
            // Only the converted stream's errors: the original video's are the player's business
            if (video.getAttribute('src')) fail(video.error);
        };

        const restore = () => {
            disposed = true;
            jumpId += 1;
            stopCatchUp();
            video.removeEventListener('error', onError);
            video.removeEventListener('play', onPlay);
            video.removeEventListener('pause', onPause);
            Reflect.deleteProperty(video, 'currentTime');
            Reflect.deleteProperty(video, 'duration');
            video.autoplay = true;
            if (video.getAttribute('src')) {
                video.removeAttribute('src');
                // Out of the page, the player is closing: releaseVideo stops it
                if (video.isConnected) video.load();
            }
        };

        // Where the original video got to (it may have gone back to where the movie was left)
        const startAt = nativeTime(video);

        Object.defineProperty(video, 'currentTime', {
            configurable: true,
            get: () => pendingTime ?? nativeTime(video) + offset,
            set: (time: number) => {
                void jump(Number(time));
            },
        });
        Object.defineProperty(video, 'duration', {
            configurable: true,
            get: () => duration,
        });
        video.addEventListener('error', onError);
        video.addEventListener('play', onPlay);
        video.addEventListener('pause', onPause);

        void jump(startAt);

        return restore;
    }, [videoRef, src, isVideoMounted, result, needsTranscode]);

    return state?.src === src ? state.value : NOT_CONVERTING;
};
