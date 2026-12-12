import { Client, DefaultMediaReceiver, MediaStatus, ReceiverStatus } from 'castv2-client';
import { CastDevice, getDevice } from './discovery.js';
import { addSource, ensureCastServer, removeSource, setSubtitleSource } from './castServer.js';
import { CastSubtitles, subtitlesContentKey, toTextTrackStyle, toVtt } from './subtitles.js';
import { localAddressFor } from './network.js';
import { checkCastable } from './compat.js';
import {
    CastAttempt, CastLevel, CONVERTED_TYPE, describeAttempt, movieKind, pickEncoder, planAttempts, startConversion,
} from './convert.js';
import { ownStreamUrl } from '../utils/ownStream.js';
import { findStreamStart, isTranscodeAvailable, MediaProbe, probeMedia } from '../utils/transcode.js';

export type CastState = 'connecting' | 'loading' | 'buffering' | 'playing' | 'paused' | 'ended' | 'stopped' | 'error';

/** What the player shows and controls while casting */
export type CastStatus = {
    /** A cast is on (its movie may have ended: the TV still shows it until stopped) */
    active: boolean;
    deviceId: string | null;
    deviceName: string | null;
    /** The player's address of the movie being cast */
    src: string | null;
    state: CastState;
    /** Where the TV is in the movie, at updatedAt */
    currentTime: number;
    duration: number;
    /** The TV's volume, 0 to 1 */
    volume: number;
    muted: boolean;
    /** The movie is converted for the TV as it plays (jumping elsewhere restarts it there) */
    converted: boolean;
    error: string | null;
    updatedAt: number;
};

export class CastError extends Error {
    constructor(public status: number, message: string) {
        super(message);
    }
}

const CONNECT_TIMEOUT_MS = 10000;
const LOAD_TIMEOUT_MS = 30000;
const LAUNCH_ATTEMPTS = 4;
const LAUNCH_RETRY_MS = 1500;
/** The TV only says where it is when something changes: it is asked this often while playing */
const POLL_EVERY_MS = 1000;
/**
 * A TV that can't play a movie may first take it, even say it plays, then give up: an error
 * before it got this far into the movie is a refusal, and the next way of sending it is tried.
 */
const REFUSAL_WITHIN_SECONDS = 15;
/** Jumps this close together (presses of +15s...) restart a converted movie once, at the last */
const SEEK_GATHER_MS = 500;
/** A converted movie that ends this long before its end was cut short (the conversion failed) */
const EARLY_END_SECONDS = 60;
const MAX_EARLY_END_RESUMES = 3;
/** The TV's subtitle track */
const SUBTITLES_TRACK = 1;

type Session = {
    id: number;
    device: CastDevice;
    client: Client;
    player: DefaultMediaReceiver | null;
    /** The app's own stream of the movie, on this computer */
    stream: { src: string; key: string };
    probe: MediaProbe | null;
    /** The ways of sending the movie, in order, and the one in use */
    attempts: CastAttempt[];
    attempt: number;
    /** The TV's address of the movie (a token of the cast server) */
    token: string | null;
    /** The movie's time at the TV's time 0 (a converted movie starts where it was asked to) */
    offset: number;
    /** Where in the movie the TV was last asked to start */
    loadedFrom: number;
    /** The TV played the movie as last sent, well past where it started: an error now isn't a refusal */
    confirmed: boolean;
    /** The TV is being given the movie (again): its news about the movie it had is old */
    loading: boolean;
    mediaSessionId: number | null;
    /** A jump in a converted movie, waiting for others to gather: where to, and whether to play */
    seek: { to: number; play: boolean; timer: NodeJS.Timeout } | null;
    /** Restarts of a converted movie, one after the other */
    restarts: Promise<void>;
    earlyEnds: number;
    poll: NodeJS.Timeout | null;
    /** The user stopped it: the TV's player closing is expected, not news */
    stopping: boolean;
    media: { address: string; port: number; title: string; image: string | null };
    /** The player's subtitles, shown on the TV (null: none) */
    subtitles: CastSubtitles | null;
    /**
     * The subtitles the TV has: it reads their file only when it is given the movie. Which ones
     * (their cues and timing), whether they show, and their look. Null: the movie came without.
     */
    tvSubtitles: { content: string; active: boolean; style: string } | null;
    status: CastStatus;
};

const IDLE: CastStatus = {
    active: false,
    deviceId: null,
    deviceName: null,
    src: null,
    state: 'stopped',
    currentTime: 0,
    duration: 0,
    volume: 1,
    muted: false,
    converted: false,
    error: null,
    updatedAt: 0,
};

let session: Session | null = null;
let lastStatus: CastStatus = IDLE;
let nextId = 1;
const listeners = new Set<(status: CastStatus) => void>();

/**
 * What each TV needed for each kind of movie (device id | movieKind -> level): the next movie of
 * that kind goes straight there instead of first trying what the TV refused.
 */
const learned = new Map<string, CastLevel>();

export const getCastStatus = () => lastStatus;

export const onCastStatus = (listener: (status: CastStatus) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const publish = (status: CastStatus) => {
    lastStatus = status;
    for (const listener of listeners) listener(status);
};

const update = (current: Session, changes: Partial<CastStatus>) => {
    if (session !== current) return;
    current.status = { ...current.status, ...changes, updatedAt: Date.now() };
    publish(current.status);
};

/**
 * Ends the session here (the TV is left as it is) and says why. The session is let go first:
 * closing the connection fires its own close events, which must not replace the reason.
 */
const end = (current: Session, changes: Partial<CastStatus>) => {
    const wasCurrent = session === current;
    if (wasCurrent) session = null;
    if (current.poll) clearInterval(current.poll);
    current.poll = null;
    if (current.seek) clearTimeout(current.seek.timer);
    current.seek = null;
    if (current.token) removeSource(current.token);
    current.token = null;
    try {
        current.client.close();
    } catch {
        // Already closed
    }
    if (wasCurrent) publish({ ...current.status, ...changes, active: false, updatedAt: Date.now() });
};

/** The TV closed the movie's player: news, unless the movie had ended (it closes by itself then) */
const stoppedOnTv = (current: Session): Partial<CastStatus> => ({
    state: 'stopped',
    error: current.status.state === 'ended' ? null : 'Casting was stopped on the TV.',
});

const cantPlay = (current: Session) => (current.attempts.length > 1
    ? `${current.device.name} couldn't play this movie, even converted.`
    : `${current.device.name} can't play this file.`);

const isConverted = (current: Session) => current.attempts[current.attempt]?.level !== 'direct';

const learnedKey = (current: Session) => (current.probe ? `${current.device.id}|${movieKind(current.probe)}` : null);

/** The TV refused the movie as it was sent: the next way of sending it, from the same place */
const tryNextAttempt = (current: Session) => {
    if (current.attempt + 1 >= current.attempts.length) return false;
    current.attempt++;
    console.log(`[cast] ${current.device.name} refused it; now trying ${describeAttempt(current.attempts[current.attempt])}`);
    return true;
};

const fromMediaStatus = (current: Session, media: MediaStatus) => {
    if (session !== current || current.loading) return;
    // News about a movie the TV had before this one (statuses can arrive late)
    if (current.mediaSessionId !== null && media.mediaSessionId !== undefined && media.mediaSessionId !== current.mediaSessionId) return;

    // Idle just after loading, the TV says 0 until it has gone to the requested time
    const starting = media.playerState === 'IDLE' && !media.idleReason;
    const currentTime = starting || typeof media.currentTime !== 'number'
        ? current.status.currentTime
        : media.currentTime + current.offset;
    const changes: Partial<CastStatus> = { currentTime };
    // A converted movie's length is the movie's, not that of what the TV was sent
    if (!isConverted(current) && media.media?.duration && media.media.duration > 0) changes.duration = media.media.duration;
    const played = currentTime - current.loadedFrom;

    switch (media.playerState) {
        case 'PLAYING':
            changes.state = 'playing';
            if (!current.confirmed && played > REFUSAL_WITHIN_SECONDS) {
                current.confirmed = true;
                current.earlyEnds = 0;
                // It plays: the next movie of this kind goes straight to what worked
                const key = learnedKey(current);
                const level = current.attempts[current.attempt].level;
                if (key && current.attempt > 0 && learned.get(key) !== level) {
                    learned.set(key, level);
                    console.log(`[cast] ${current.device.name} plays this kind of movie when sent as "${level}"`);
                }
            }
            break;
        case 'PAUSED': changes.state = 'paused'; break;
        case 'BUFFERING': changes.state = 'buffering'; break;
        case 'IDLE':
            if (media.idleReason === 'FINISHED') {
                const duration = current.status.duration;
                // A conversion that stopped before the end (the file couldn't be read further...): on from there
                if (isConverted(current) && duration > 0 && currentTime < duration - EARLY_END_SECONDS
                    && current.earlyEnds < MAX_EARLY_END_RESUMES) {
                    current.earlyEnds++;
                    console.warn(`[cast] The converted movie stopped at ${currentTime.toFixed(0)}s; going on from there`);
                    return restartFrom(current, currentTime, true);
                }
                changes.state = 'ended';
                changes.currentTime = duration || currentTime;
            } else if (media.idleReason === 'ERROR') {
                if (!current.confirmed && tryNextAttempt(current)) {
                    return restartFrom(current, current.loadedFrom, true);
                }
                return end(current, { state: 'error', error: cantPlay(current) });
            } else if (media.idleReason === 'CANCELLED' || media.idleReason === 'INTERRUPTED') {
                return end(current, stoppedOnTv(current));
            }
            break;
    }
    update(current, changes);
};

const fromReceiverStatus = (current: Session, receiver: ReceiverStatus) => {
    const changes: Partial<CastStatus> = {};
    if (typeof receiver.volume?.level === 'number') changes.volume = receiver.volume.level;
    if (typeof receiver.volume?.muted === 'boolean') changes.muted = receiver.volume.muted;
    // The movie's app closed on the TV (the user opened another app, or casting from another phone)
    const apps = receiver.applications;
    if (current.player && !current.stopping && apps && !apps.some((app) => app.appId === DefaultMediaReceiver.APP_ID)) {
        return end(current, stoppedOnTv(current));
    }
    update(current, changes);
};

const withTimeout = <T>(promise: Promise<T>, ms: number, message: string) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new CastError(504, message)), ms);
    promise.then(
        (value) => { clearTimeout(timer); resolve(value); },
        (error) => { clearTimeout(timer); reject(error); },
    );
});

/** A web address the TV can load (http or https, not on this computer), else nothing */
const publicImage = (value: unknown) => {
    if (typeof value !== 'string') return null;
    try {
        const url = new URL(value);
        if (!/^https?:$/.test(url.protocol) || ['localhost', '127.0.0.1'].includes(url.hostname)) return null;
        return url.toString();
    } catch {
        return null;
    }
};

/** The TV said no to what it was given (as opposed to not answering, or the connection failing) */
const isRefusal = (error: unknown) => /^Load (failed|cancelled)$/i.test((error as Error)?.message ?? '');

/** Gives the TV the movie from `at`, the current way of sending it. Resolves once the TV took it. */
const loadAttempt = async (current: Session, at: number, autoplay: boolean) => {
    const player = current.player;
    if (!player) throw new CastError(409, 'Nothing is being cast.');
    const attempt = current.attempts[current.attempt];
    const duration = current.probe?.duration ?? 0;

    let token: string;
    let offset = 0;
    let contentType: string;
    if (attempt.level === 'direct') {
        token = addSource(current.stream.src);
        contentType = attempt.contentType;
    } else {
        const { conversion } = attempt;
        offset = at;
        // Copied video starts on the keyframe before `at`: that frame is the TV's time 0 (the
        // sound starts there too, see startConversion)
        if (conversion.video.copy && at > 0) {
            try {
                const keyframe = await findStreamStart(current.stream.src, at);
                offset = Math.max(0, Math.min(at, keyframe - (current.probe?.startTime ?? 0)));
            } catch {
                offset = at;
            }
        }
        const encoder = conversion.video.copy ? null : await pickEncoder();
        const src = current.stream.src;
        token = addSource({ contentType: CONVERTED_TYPE, start: () => startConversion(conversion, src, at, encoder) });
        contentType = CONVERTED_TYPE;
    }
    if (session !== current) {
        removeSource(token);
        return;
    }

    // The previous address stops working: what the TV still reads from it is let go
    if (current.token) removeSource(current.token);
    current.token = token;
    current.offset = offset;
    current.loadedFrom = at;
    current.confirmed = false;
    current.loading = true;
    current.mediaSessionId = null;

    // The subtitles are made when the TV asks for them: on the TV's clock for this load (offset)
    setSubtitleSource(token, () => {
        if (!current.subtitles) return null;
        console.log(`[cast] The TV read its subtitles (from ${offset.toFixed(1)}s of the movie)`);
        return toVtt(current.subtitles, offset);
    });
    const subtitles = current.subtitles;
    const media = {
        contentId: `http://${current.media.address}:${current.media.port}/cast/${token}/media`,
        contentType,
        streamType: 'BUFFERED',
        ...(subtitles ? {
            tracks: [{
                trackId: SUBTITLES_TRACK,
                type: 'TEXT',
                subtype: 'SUBTITLES',
                trackContentId: `http://${current.media.address}:${current.media.port}/cast/${token}/subtitles/${SUBTITLES_TRACK}.vtt`,
                trackContentType: 'text/vtt',
                name: 'Subtitles',
                ...(subtitles.language ? { language: subtitles.language } : {}),
            }],
            textTrackStyle: toTextTrackStyle(subtitles.style),
        } : {}),
        ...(duration > offset ? { duration: duration - offset } : {}),
        metadata: {
            type: 0,
            metadataType: 1,
            title: current.media.title,
            images: current.media.image ? [{ url: current.media.image }] : [],
        },
    };
    // On a refusal `loading` stays on: the TV's news about what it refused is old once the next
    // way is tried (and when none is left, the session ends)
    const loaded = await withTimeout(new Promise<MediaStatus>((resolve, reject) => {
        player.load(media, {
            autoplay,
            currentTime: attempt.level === 'direct' ? Math.max(0, at) : 0,
            ...(subtitles ? { activeTrackIds: [SUBTITLES_TRACK] } : {}),
        },
            (error, status) => (error || !status ? reject(error ?? new Error('Load failed')) : resolve(status)));
    }), LOAD_TIMEOUT_MS, `${current.device.name} took too long to start the movie.`);
    if (session !== current) return;
    current.mediaSessionId = typeof loaded.mediaSessionId === 'number' ? loaded.mediaSessionId : null;
    current.tvSubtitles = subtitles
        ? { content: subtitlesContentKey(subtitles), active: true, style: JSON.stringify(subtitles.style) }
        : null;
    current.loading = false;
    fromMediaStatus(current, loaded);
    // The subtitles may have changed while the TV was being given the movie
    if (current.subtitles !== subtitles) applySubtitles(current);
};

/** Gives the TV the movie from `at`, trying the next way of sending it each time it is refused */
const playFrom = async (current: Session, at: number, autoplay: boolean) => {
    for (;;) {
        update(current, { state: 'loading', currentTime: at, converted: isConverted(current) });
        try {
            await loadAttempt(current, at, autoplay);
            return;
        } catch (error) {
            if (session !== current) return;
            if (isRefusal(error) && tryNextAttempt(current)) continue;
            throw error;
        }
    }
};

/** Gives the TV the movie again from `at` (a jump in a converted movie, a refusal, a cut-short conversion) */
const restartFrom = (current: Session, at: number, play: boolean) => {
    current.loading = true;
    update(current, { currentTime: at, state: play ? 'buffering' : 'paused' });
    current.restarts = current.restarts.then(async () => {
        if (session !== current) return;
        try {
            await playFrom(current, at, play);
        } catch (error) {
            console.warn('[cast] Restarting failed:', error);
            end(current, {
                state: 'error',
                error: error instanceof CastError ? error.message : isRefusal(error) ? cantPlay(current) : `Lost the movie on ${current.device.name}.`,
            });
        }
    });
};

export type StartCastOptions = {
    deviceId: string;
    src: string;
    title?: string;
    poster?: string;
    startAt?: number;
    subtitles?: CastSubtitles | null;
};

/**
 * Plays the player's movie on a device, from `startAt`. Ends any cast already on. Resolves once
 * the TV accepted the movie; fails with a CastError the player can show.
 */
export const startCast = async ({ deviceId, src, title, poster, startAt = 0, subtitles = null }: StartCastOptions) => {
    const device = getDevice(deviceId);
    if (!device) throw new CastError(404, 'This device is no longer on the network.');
    const stream = ownStreamUrl(src);
    if (!stream) throw new CastError(400, 'This video can\'t be cast.');

    let probe: MediaProbe | null = null;
    let attempts: CastAttempt[] = [{ level: 'direct', contentType: 'video/mp4' }];
    if (isTranscodeAvailable()) {
        try {
            probe = await probeMedia(stream.src, stream.key);
        } catch {
            throw new CastError(503, 'The movie isn\'t ready yet. Try again in a few seconds.');
        }
        attempts = planAttempts(probe);
        if (!attempts.length) {
            const check = checkCastable(probe);
            throw new CastError(422, check.castable ? 'This video can\'t be cast.' : check.reason);
        }
    }
    // Straight to what this TV needed for a movie of this kind before
    const known = probe ? learned.get(`${device.id}|${movieKind(probe)}`) : undefined;
    const first = Math.max(0, attempts.findIndex((attempt) => attempt.level === known));

    const address = localAddressFor(device.host);
    if (!address) throw new CastError(503, 'This computer isn\'t connected to a network.');
    const port = await ensureCastServer();

    if (session) await stopCast();

    const client = new Client();
    const current: Session = {
        id: nextId++,
        device,
        client,
        player: null,
        stream,
        probe,
        attempts,
        attempt: first,
        token: null,
        offset: 0,
        loadedFrom: startAt,
        confirmed: false,
        loading: false,
        mediaSessionId: null,
        seek: null,
        restarts: Promise.resolve(),
        earlyEnds: 0,
        poll: null,
        stopping: false,
        media: { address, port, title: title || 'Strimz', image: publicImage(poster) },
        subtitles,
        tvSubtitles: null,
        status: {
            ...IDLE,
            active: true,
            deviceId: device.id,
            deviceName: device.name,
            src,
            state: 'connecting',
            currentTime: startAt,
            duration: probe?.duration ?? 0,
            converted: attempts[first].level !== 'direct',
        },
    };
    session = current;
    update(current, {});
    console.log(`[cast] ${device.name}: ${describeAttempt(attempts[first])}`);

    client.on('error', (error: Error) => {
        console.warn(`[cast] ${device.name}:`, error.message);
        if (current.stopping) return;
        end(current, { state: 'error', error: `Lost the connection to ${device.name}.` });
    });
    client.on('status', (receiver: ReceiverStatus) => fromReceiverStatus(current, receiver));

    try {
        await withTimeout(new Promise<void>((resolve) => client.connect({ host: device.host, port: device.port }, resolve)),
            CONNECT_TIMEOUT_MS, `${device.name} didn't answer. Is it on, and on the same network?`);
        if (session !== current) return getCastStatus();

        // Right after its player closed (the previous cast, or replaying a movie that ended), the TV
        // refuses to open it again for a moment ("Launch failed: SYSTEM_ERROR"): wait, try again
        const launch = () => new Promise<DefaultMediaReceiver>((resolve, reject) => {
            client.launch(DefaultMediaReceiver, (error, launched) => (error || !launched ? reject(error) : resolve(launched)));
        });
        const player = await withTimeout((async () => {
            for (let attempt = 1; ; attempt++) {
                try {
                    return await launch();
                } catch (error) {
                    if (attempt >= LAUNCH_ATTEMPTS || session !== current) throw error;
                    await new Promise((resolve) => setTimeout(resolve, LAUNCH_RETRY_MS));
                }
            }
        })(), CONNECT_TIMEOUT_MS + LAUNCH_ATTEMPTS * LAUNCH_RETRY_MS, `${device.name} didn't open its player.`);
        if (session !== current) return getCastStatus();
        current.player = player;
        player.on('status', (media: MediaStatus) => fromMediaStatus(current, media));
        player.on('close', () => {
            if (!current.stopping) end(current, stoppedOnTv(current));
        });

        await playFrom(current, Math.max(0, startAt), true);
        if (session !== current) return getCastStatus();

        current.poll = setInterval(() => {
            if (session !== current || !current.player || current.loading) return;
            if (!['playing', 'buffering', 'loading'].includes(current.status.state)) return;
            current.player.getStatus((error, media) => {
                if (!error && media) fromMediaStatus(current, media);
            });
        }, POLL_EVERY_MS);
        client.getStatus((error, receiver) => {
            if (!error && receiver) fromReceiverStatus(current, receiver);
        });
        return getCastStatus();
    } catch (error) {
        const message = error instanceof CastError
            ? error.message
            : isRefusal(error)
                ? cantPlay(current)
                : `Couldn't cast to ${device.name}.`;
        console.warn('[cast] Starting failed:', error);
        end(current, { state: 'error', error: message });
        throw error instanceof CastError ? error : new CastError(502, message);
    }
};

export type CastCommand =
    | { action: 'play' }
    | { action: 'pause' }
    | { action: 'seek'; value: number }
    | { action: 'volume'; value: number }
    | { action: 'mute'; value: boolean };

/** Play, pause, seek, volume: passed to the TV, which answers with its new status */
export const sendCastCommand = (command: CastCommand) => {
    const current = session;
    if (!current?.player) throw new CastError(409, 'Nothing is being cast.');
    const { player, client } = current;
    const onMedia = (error: Error | null, media?: MediaStatus) => {
        if (error) console.warn(`[cast] ${command.action} failed:`, error.message);
        else if (media) fromMediaStatus(current, media);
    };

    switch (command.action) {
        case 'play':
            // A jump waiting to happen: it plays once there
            if (current.seek) {
                current.seek.play = true;
                return update(current, { state: 'buffering' });
            }
            update(current, { state: 'buffering' });
            return player.play(onMedia);
        case 'pause':
            if (current.seek) {
                current.seek.play = false;
                return update(current, { state: 'paused' });
            }
            return player.pause(onMedia);
        case 'seek': {
            const duration = current.status.duration;
            const time = Math.min(duration > 1 ? duration - 1 : Infinity, Math.max(0, Number(command.value) || 0));
            const paused = current.seek ? !current.seek.play : current.status.state === 'paused';
            update(current, { currentTime: time, state: paused ? 'paused' : 'buffering' });
            if (!isConverted(current)) {
                // Where the TV is asked to go is where it starts from now
                if (!current.confirmed) current.loadedFrom = time;
                return player.seek(time, onMedia);
            }

            // A converted movie can't be jumped in: it starts again from there. Quick jumps one
            // after the other (pressing +15s three times) restart it once, at the last.
            current.loading = true;
            if (current.seek) clearTimeout(current.seek.timer);
            const seek = {
                to: time,
                play: !paused,
                timer: setTimeout(() => {
                    if (current.seek !== seek) return;
                    current.seek = null;
                    restartFrom(current, seek.to, seek.play);
                }, SEEK_GATHER_MS),
            };
            current.seek = seek;
            return;
        }
        case 'volume': {
            const level = Math.min(1, Math.max(0, Number(command.value)));
            update(current, { volume: level });
            return client.setVolume({ level }, () => {});
        }
        case 'mute':
            update(current, { muted: !!command.value });
            return client.setVolume({ muted: !!command.value }, () => {});
    }
};

/**
 * The player's subtitles changed (another file, turned off or on, a new delay or look): the TV
 * gets the movie again from where it is, with them. (Its player only takes subtitles with the movie.)
 */
export const setCastSubtitles = (src: string, subtitles: CastSubtitles | null) => {
    const current = session;
    if (!current || current.status.src !== src) return;
    if (JSON.stringify(current.subtitles) === JSON.stringify(subtitles)) return;
    current.subtitles = subtitles;
    applySubtitles(current);
};

/** Asks the TV to show or hide its subtitle track, or to draw it differently */
const editTracks = (current: Session, changes: { activeTrackIds?: number[]; textTrackStyle?: object }) => new Promise<boolean>((resolve) => {
    if (!current.player) return resolve(false);
    try {
        current.player.media.sessionRequest({ type: 'EDIT_TRACKS_INFO', ...changes }, (error) => {
            if (error) console.warn('[cast] The TV refused the subtitle change:', error.message);
            resolve(!error);
        });
    } catch {
        resolve(false);
    }
});

/**
 * Brings the TV's subtitles in line with the player's. Showing, hiding and their look change on
 * the TV as it plays; other subtitles, or a new delay, mean giving it the movie again from where it
 * is (it reads the subtitle file only then).
 */
const applySubtitles = (current: Session) => {
    // Not given the movie yet, or being given it: the subtitles go with it
    if (!current.player || current.loading || current.seek) return;
    if (current.status.state === 'ended') return;
    const subtitles = current.subtitles;
    const tv = current.tvSubtitles;

    const reload = () => restartFrom(current, current.status.currentTime, current.status.state !== 'paused');

    if (!subtitles) {
        if (!tv?.active) return;
        tv.active = false;
        void editTracks(current, { activeTrackIds: [] }).then((done) => {
            if (!done && session === current) reload();
        });
        return;
    }
    if (!tv || tv.content !== subtitlesContentKey(subtitles)) return reload();

    const style = JSON.stringify(subtitles.style);
    if (tv.active && tv.style === style) return;
    const changes = {
        ...(!tv.active ? { activeTrackIds: [SUBTITLES_TRACK] } : {}),
        ...(tv.style !== style ? { textTrackStyle: toTextTrackStyle(subtitles.style) } : {}),
    };
    tv.active = true;
    tv.style = style;
    void editTracks(current, changes).then((done) => {
        if (!done && session === current) reload();
    });
};

/** Stops the movie on the TV (it goes back to its home screen) and ends the session */
export const stopCast = () => new Promise<void>((resolve) => {
    const current = session;
    if (!current) return resolve();
    current.stopping = true;
    const done = () => {
        end(current, { state: 'stopped', error: null });
        resolve();
    };
    if (!current.player) return done();
    const timer = setTimeout(done, 3000);
    try {
        current.client.stop(current.player, () => {
            clearTimeout(timer);
            done();
        });
    } catch {
        clearTimeout(timer);
        done();
    }
});
