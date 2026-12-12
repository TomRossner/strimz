import { Client, DefaultMediaReceiver, MediaStatus, ReceiverStatus } from 'castv2-client';
import { CastDevice, getDevice } from './discovery.js';
import { addSource, ensureCastServer, removeSource } from './castServer.js';
import { localAddressFor } from './network.js';
import { checkCastable } from './compat.js';
import { ownStreamUrl } from '../utils/ownStream.js';
import { isTranscodeAvailable, probeMedia } from '../utils/transcode.js';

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

type Session = {
    id: number;
    device: CastDevice;
    client: Client;
    player: DefaultMediaReceiver | null;
    token: string;
    poll: NodeJS.Timeout | null;
    /** Above 1080p: what many TVs' built-in Chromecast can't play */
    ultraHd: boolean;
    /** 5.1 (or more) AAC sound: refused by some TVs (Dolby's AC3/E-AC3 5.1 play) */
    surroundAac: boolean;
    /** The user stopped it: the TV's player closing is expected, not news */
    stopping: boolean;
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
    error: null,
    updatedAt: 0,
};

let session: Session | null = null;
let lastStatus: CastStatus = IDLE;
let nextId = 1;
const listeners = new Set<(status: CastStatus) => void>();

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
    removeSource(current.token);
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

/** Why the TV refused the movie, as far as can be told */
const cantPlay = (current: Session) => {
    const name = current.device.name;
    if (current.ultraHd) return `${name} can't play 4K video. Pick the 1080p version of the movie to cast it.`;
    if (current.surroundAac) return `${name} can't play this movie's 5.1 sound (AAC). A version without 5.1 sound can be cast.`;
    return `${name} can't play this file.`;
};

const fromMediaStatus = (current: Session, media: MediaStatus) => {
    // Idle just after loading, the TV says 0 until it has gone to the requested time
    const starting = media.playerState === 'IDLE' && !media.idleReason;
    const changes: Partial<CastStatus> = {
        currentTime: starting ? current.status.currentTime : media.currentTime ?? current.status.currentTime,
    };
    if (media.media?.duration && media.media.duration > 0) changes.duration = media.media.duration;

    switch (media.playerState) {
        case 'PLAYING': changes.state = 'playing'; break;
        case 'PAUSED': changes.state = 'paused'; break;
        case 'BUFFERING': changes.state = 'buffering'; break;
        case 'IDLE':
            if (media.idleReason === 'FINISHED') {
                changes.state = 'ended';
                changes.currentTime = current.status.duration || changes.currentTime;
            } else if (media.idleReason === 'ERROR') {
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

export type StartCastOptions = {
    deviceId: string;
    src: string;
    title?: string;
    poster?: string;
    startAt?: number;
};

/**
 * Plays the player's movie on a device, from `startAt`. Ends any cast already on. Resolves once
 * the TV accepted the movie; fails with a CastError the player can show.
 */
export const startCast = async ({ deviceId, src, title, poster, startAt = 0 }: StartCastOptions) => {
    const device = getDevice(deviceId);
    if (!device) throw new CastError(404, 'This device is no longer on the network.');
    const stream = ownStreamUrl(src);
    if (!stream) throw new CastError(400, 'This video can\'t be cast.');

    let duration = 0;
    let ultraHd = false;
    let surroundAac = false;
    let contentType = 'video/mp4';
    if (isTranscodeAvailable()) {
        let probe;
        try {
            probe = await probeMedia(stream.src, stream.key);
        } catch {
            throw new CastError(503, 'The movie isn\'t ready yet. Try again in a few seconds.');
        }
        const check = checkCastable(probe);
        if (!check.castable) throw new CastError(422, check.reason);
        contentType = check.contentType;
        duration = probe.duration;
        ultraHd = (probe.width ?? 0) > 1920 || (probe.height ?? 0) > 1080;
        const audio = probe.defaultAudio !== null ? probe.audio[probe.defaultAudio] : null;
        surroundAac = audio?.codec === 'aac' && !!audio.channels && !/^(mono|stereo|1 channels|2 channels)$/.test(audio.channels);
    }

    const address = localAddressFor(device.host);
    if (!address) throw new CastError(503, 'This computer isn\'t connected to a network.');
    const port = await ensureCastServer();

    if (session) await stopCast();

    const token = addSource(stream.src);
    const client = new Client();
    const current: Session = {
        id: nextId++,
        device,
        client,
        player: null,
        token,
        poll: null,
        ultraHd,
        surroundAac,
        stopping: false,
        status: {
            ...IDLE,
            active: true,
            deviceId: device.id,
            deviceName: device.name,
            src,
            state: 'connecting',
            currentTime: startAt,
            duration,
        },
    };
    session = current;
    update(current, {});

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
        update(current, { state: 'loading' });

        const image = publicImage(poster);
        const media = {
            contentId: `http://${address}:${port}/cast/${token}/media`,
            contentType,
            streamType: 'BUFFERED',
            ...(duration > 0 ? { duration } : {}),
            metadata: {
                type: 0,
                metadataType: 1,
                title: title || 'Strimz',
                images: image ? [{ url: image }] : [],
            },
        };
        const loaded = await withTimeout(new Promise<MediaStatus>((resolve, reject) => {
            player.load(media, { autoplay: true, currentTime: Math.max(0, startAt) }, (error, status) => (error || !status ? reject(error) : resolve(status)));
        }), LOAD_TIMEOUT_MS, `${device.name} took too long to start the movie.`);
        if (session !== current) return getCastStatus();
        fromMediaStatus(current, loaded);

        current.poll = setInterval(() => {
            if (session !== current || !current.player) return;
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
            : (error as Error)?.message === 'Load failed'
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
            update(current, { state: 'buffering' });
            return player.play(onMedia);
        case 'pause':
            return player.pause(onMedia);
        case 'seek': {
            const time = Math.max(0, Number(command.value) || 0);
            update(current, { currentTime: time, state: current.status.state === 'paused' ? 'paused' : 'buffering' });
            return player.seek(time, onMedia);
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
