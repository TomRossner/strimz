import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import throttle from 'lodash.throttle';
import { useAppSelector } from '@/store/hooks';
import { selectSocket } from '@/store/socket/socket.selectors';
import {
    CastCommand,
    CastDevice,
    CastState,
    CastStatus,
    CastSubtitles,
    castErrorMessage,
    getCastDevices,
    getCastStatus,
    sendCastCommand,
    setCastSubtitles,
    startCasting,
    stopCasting,
} from '@/services/cast';

const NATIVE_TIME = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime')!;
const NATIVE_DURATION = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'duration')!;
const nativePlay = HTMLMediaElement.prototype.play;
const nativePause = HTMLMediaElement.prototype.pause;

/** What the element answers for itself while casting: the TV's state, not its own */
const OVERRIDDEN = ['currentTime', 'duration', 'paused', 'ended', 'volume', 'muted', 'play', 'pause'] as const;

/** The video's own events, which say nothing while the TV plays the movie (it stays paused here) */
const SILENCED_EVENTS = ['play', 'pause', 'playing', 'waiting', 'canplay', 'timeupdate', 'ended', 'volumechange', 'seeking', 'seeked'];

/** States in which the movie is meant to be playing (the player shows Pause) */
const PLAYING_STATES = new Set<CastState>(['connecting', 'loading', 'buffering', 'playing']);

/** How long a jump is shown at its target while the TV still reports where it was */
const SEEK_GRACE_MS = 5000;
/** Subtitle changes are sent once they stop for this long */
const SUBTITLES_SETTLE_MS = 700;
const DEVICES_REFRESH_MS = 4000;
/** A cast that fails this soon after it started is a refusal of the movie, not a loss */
const FAILED_START_MS = 30000;

/** Where the TV is now: its last report, moved on by the time since if it is playing */
const tvTime = (status: CastStatus) => {
    if (status.state !== 'playing') return status.currentTime;
    const time = status.currentTime + (Date.now() - status.updatedAt) / 1000;
    return status.duration > 0 ? Math.min(time, status.duration) : time;
};

export type CastSession = {
    devices: CastDevice[];
    /** The cast of this video, while there is one */
    status: CastStatus | null;
    isCasting: boolean;
    /** Waiting for the TV to accept the movie */
    isStarting: boolean;
    /** Why the last cast couldn't start or ended on its own */
    error: string | null;
    /** Keeps the device list fresh (and the search going) while the list is shown */
    listDevices: (shown: boolean) => void;
    /** Starts the search for TVs over */
    retrySearch: () => void;
    startCast: (device: CastDevice) => Promise<void>;
    stopCast: () => Promise<void>;
    dismissError: () => void;
};

/**
 * Casts the player's movie to a TV, and makes the player its remote control.
 *
 * While casting, the video element answers for the TV: its currentTime, duration, paused, volume
 * and muted are the TV's, and play, pause, seeking and the volume are sent to it. The events the
 * player listens to (play, pause, timeupdate, waiting, ended, volumechange) are fired from the
 * TV's state. The rest of the player (controls, keyboard, saved position, Play next) works on it
 * as on any video. The element itself stays paused.
 */
export const useCastSession = (
    videoRef: RefObject<HTMLVideoElement | null>,
    { src, title, poster, subtitles }: { src: string; title?: string; poster?: string; subtitles: CastSubtitles | null },
): CastSession => {
    const socket = useAppSelector(selectSocket);
    const [devices, setDevices] = useState<CastDevice[]>([]);
    const [anyStatus, setAnyStatus] = useState<CastStatus | null>(null);
    const [isStarting, setIsStarting] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Only this video's cast concerns this player
    const status = anyStatus && anyStatus.src === src ? anyStatus : null;
    const isCasting = !!status?.active;

    const statusRef = useRef<CastStatus | null>(status);
    statusRef.current = status;
    const optionsRef = useRef({ src, title, poster, subtitles });
    optionsRef.current = { src, title, poster, subtitles };
    /** The user stopped the cast while the TV was playing: the movie plays on here */
    const resumeOnEndRef = useRef(false);
    /** Whether the movie was playing here when the cast started, and when that was */
    const castStartRef = useRef({ wasPlaying: false, at: 0 });

    useEffect(() => {
        if (!socket) return;
        const onStatus = (next: CastStatus) => setAnyStatus(next);
        const onDevices = (next: CastDevice[]) => setDevices(next);
        socket.on('castStatus', onStatus);
        socket.on('castDevices', onDevices);
        getCastStatus().then(setAnyStatus).catch(() => {});
        return () => {
            socket.off('castStatus', onStatus);
            socket.off('castDevices', onDevices);
        };
    }, [socket]);

    // Without a connected socket (the app opens it from the Library page: a reload on the player
    // has none), the status is asked for instead, as often as the TV is
    useEffect(() => {
        if (!isCasting && !isStarting) return;
        const timer = window.setInterval(() => {
            if (socket?.connected) return;
            getCastStatus().then(setAnyStatus).catch(() => {});
        }, 1000);
        return () => window.clearInterval(timer);
    }, [isCasting, isStarting, socket]);

    // The TV shows the player's subtitles: another file, turning them off, a new delay or look is
    // sent on (once it settles: the delay is often nudged several times in a row)
    useEffect(() => {
        if (!isCasting) return;
        const timer = window.setTimeout(() => {
            setCastSubtitles(src, subtitles).catch((reason) => console.warn('Could not send the subtitles to the TV:', reason));
        }, SUBTITLES_SETTLE_MS);
        return () => window.clearTimeout(timer);
    }, [isCasting, src, subtitles]);

    const searchDevices = useCallback((restart = false) => {
        getCastDevices(restart).then(setDevices).catch((reason) => console.warn('Could not list cast devices:', reason));
    }, []);

    const retrySearch = useCallback(() => searchDevices(true), [searchDevices]);

    const start = useCallback(async (deviceId: string, deviceName: string, startAt: number) => {
        const { src: castSrc, title: castTitle, poster: castPoster, subtitles: castSubtitles } = optionsRef.current;
        if (!castSrc) return;
        setIsStarting(true);
        setError(null);
        try {
            setAnyStatus(await startCasting({ deviceId, src: castSrc, title: castTitle, poster: castPoster, startAt, subtitles: castSubtitles }));
        } catch (reason) {
            setError(castErrorMessage(reason, `Couldn't cast to ${deviceName}.`));
        } finally {
            setIsStarting(false);
        }
    }, []);

    const startCast = useCallback(async (device: CastDevice) => {
        const video = videoRef.current;
        if (!video) return;
        // If the TV can't take it, the movie goes on here as it was
        castStartRef.current = { wasPlaying: !video.paused, at: Date.now() };
        resumeOnEndRef.current = false;
        await start(device.id, device.name, Number.isFinite(video.currentTime) ? video.currentTime : 0);
    }, [videoRef, start]);

    const stopCast = useCallback(async () => {
        const current = statusRef.current;
        // The movie goes on here, where the TV was, if it was playing there
        resumeOnEndRef.current = !!current && PLAYING_STATES.has(current.state) && current.state !== 'connecting' && current.state !== 'loading';
        try {
            setAnyStatus(await stopCasting());
        } catch (reason) {
            setError(castErrorMessage(reason, 'Couldn\'t stop casting.'));
        }
    }, []);

    // A cast that ended without the user (the TV was turned off, another app took over...): say why
    const wasCastingRef = useRef(false);
    useEffect(() => {
        if (isCasting) {
            wasCastingRef.current = true;
            return;
        }
        if (!wasCastingRef.current) return;
        wasCastingRef.current = false;
        if (anyStatus?.error) setError(anyStatus.error);
    }, [isCasting, anyStatus]);

    // Another movie, or the player closed: the cast ends with it
    const castingSrcRef = useRef<string | null>(null);
    castingSrcRef.current = isCasting ? src : null;
    useEffect(() => () => {
        if (castingSrcRef.current === src) void stopCasting().catch(() => {});
    }, [src]);

    // The computer stays awake while casting (the movie comes from it)
    useEffect(() => {
        window.electronAPI.setCastActive?.(isCasting);
    }, [isCasting]);
    useEffect(() => () => window.electronAPI.setCastActive?.(false), []);

    // The element answers for the TV while casting
    useEffect(() => {
        const video = videoRef.current;
        if (!isCasting || !video) return;

        const current = () => statusRef.current;
        let pendingSeek: { time: number; at: number } | null = null;
        // The movie ended on the TV: where to start when it is played again
        let restartAt: number | null = null;

        const timeNow = () => {
            const status = current();
            if (!status) return NATIVE_TIME.get!.call(video) as number;
            if (pendingSeek) {
                const arrived = Math.abs(status.currentTime - pendingSeek.time) < 3;
                if (!arrived && Date.now() - pendingSeek.at < SEEK_GRACE_MS) return pendingSeek.time;
                pendingSeek = null;
            }
            return tvTime(status);
        };

        const send = (command: CastCommand) => {
            sendCastCommand(command).then(setAnyStatus).catch((reason) => {
                console.warn(`Cast ${command.action} failed:`, reason);
            });
        };
        const sendVolume = throttle((level: number) => send({ action: 'volume', value: level }), 200);

        const restart = (time: number) => {
            const status = current();
            if (!status?.deviceId) return;
            void start(status.deviceId, status.deviceName || 'the TV', time);
        };

        const castSrc = optionsRef.current.src;
        const wasAutoplay = video.autoplay;
        video.autoplay = false;

        // The element's own events (its pause, below, first) would contradict the TV's, fired as
        // untrusted events: they are stopped before the player hears them
        const silence = (event: Event) => {
            if (event.isTrusted) event.stopImmediatePropagation();
        };
        for (const type of SILENCED_EVENTS) video.addEventListener(type, silence, true);

        Object.defineProperties(video, {
            currentTime: {
                configurable: true,
                get: timeNow,
                set: (value: number) => {
                    const time = Math.max(0, Number(value) || 0);
                    if (current()?.state === 'ended') {
                        restartAt = time;
                        return;
                    }
                    pendingSeek = { time, at: Date.now() };
                    send({ action: 'seek', value: time });
                    video.dispatchEvent(new Event('timeupdate'));
                },
            },
            duration: {
                configurable: true,
                get: () => current()?.duration || NATIVE_DURATION.get!.call(video),
            },
            paused: {
                configurable: true,
                get: () => !PLAYING_STATES.has(current()?.state ?? 'stopped'),
            },
            ended: {
                configurable: true,
                get: () => current()?.state === 'ended',
            },
            volume: {
                configurable: true,
                get: () => current()?.volume ?? 1,
                set: (value: number) => sendVolume(Math.min(1, Math.max(0, Number(value) || 0))),
            },
            muted: {
                configurable: true,
                get: () => current()?.muted ?? false,
                set: (value: boolean) => {
                    if (!!value !== (current()?.muted ?? false)) send({ action: 'mute', value: !!value });
                },
            },
            play: {
                configurable: true,
                writable: true,
                value: () => {
                    const state = current()?.state;
                    if (state === 'ended') {
                        restart(restartAt ?? 0);
                        restartAt = null;
                    } else if (state && !PLAYING_STATES.has(state)) {
                        send({ action: 'play' });
                    }
                    return Promise.resolve();
                },
            },
            pause: {
                configurable: true,
                writable: true,
                value: () => {
                    const state = current()?.state;
                    if (state && PLAYING_STATES.has(state) && state !== 'connecting' && state !== 'loading') {
                        send({ action: 'pause' });
                    }
                },
            },
        });

        // The movie stops here: the TV plays it now
        nativePause.call(video);

        // The time moves on while the TV plays
        const ticker = window.setInterval(() => {
            if (!video.paused) video.dispatchEvent(new Event('timeupdate'));
        }, 250);

        return () => {
            window.clearInterval(ticker);
            sendVolume.cancel();
            const last = current();
            const lastTime = timeNow();
            for (const type of SILENCED_EVENTS) video.removeEventListener(type, silence, true);
            for (const name of OVERRIDDEN) Reflect.deleteProperty(video, name);
            video.autoplay = wasAutoplay;
            // Back here as it was if the TV refused the movie (it may report playing for a moment
            // first). A cast lost later (TV turned off, another app) leaves the movie paused here.
            const failedToStart = last?.state === 'error' && Date.now() - castStartRef.current.at < FAILED_START_MS;
            const resume = resumeOnEndRef.current || (failedToStart && castStartRef.current.wasPlaying);
            resumeOnEndRef.current = false;
            // Out of the page (the player is closing), or another movie: nothing to pick up here
            if (!video.isConnected || optionsRef.current.src !== castSrc) return;

            if (last?.state !== 'ended' && Number.isFinite(lastTime)) NATIVE_TIME.set!.call(video, lastTime);
            video.dispatchEvent(new Event('volumechange'));
            video.dispatchEvent(new Event('timeupdate'));
            if (resume) nativePlay.call(video).catch(() => {});
            // Show Play: the TV may have been playing, the movie here is paused
            else video.dispatchEvent(new Event('pause'));
        };
    }, [isCasting, videoRef, start]);

    // The TV's state, told to the player as the video's own events
    const previousRef = useRef<CastStatus | null>(null);
    useEffect(() => {
        const video = videoRef.current;
        const previous = previousRef.current;
        previousRef.current = isCasting ? status : null;
        if (!isCasting || !video || !status) return;

        const fire = (type: string) => video.dispatchEvent(new Event(type));
        // Until the TV says otherwise, the movie counts as paused (the element was paused for it)
        const wasPaused = previous ? !PLAYING_STATES.has(previous.state) : true;
        const isPaused = !PLAYING_STATES.has(status.state);

        if (previous?.state !== status.state) {
            if (wasPaused && !isPaused) fire('play');
            if (!wasPaused && isPaused && status.state !== 'ended') fire('pause');
            if (status.state === 'buffering') fire('waiting');
            if (status.state === 'playing') fire('playing');
            if (status.state === 'ended') fire('ended');
        }
        if (!previous || previous.volume !== status.volume || previous.muted !== status.muted) fire('volumechange');
        fire('timeupdate');
    }, [isCasting, status, videoRef]);

    // The device list, kept fresh while it may be looked at
    const [isListing, setIsListing] = useState(false);
    useEffect(() => {
        if (!isListing) return;
        searchDevices();
        const timer = window.setInterval(() => searchDevices(), DEVICES_REFRESH_MS);
        return () => window.clearInterval(timer);
    }, [isListing, searchDevices]);

    return {
        devices,
        status,
        isCasting,
        isStarting,
        error,
        listDevices: setIsListing,
        retrySearch,
        startCast,
        stopCast,
        dismissError: () => setError(null),
    };
};
