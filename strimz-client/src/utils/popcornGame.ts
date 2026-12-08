import { useEffect, useSyncExternalStore } from 'react';

/**
 * Popcorn Catch, the game played while a movie loads: whether it's open, and whether what it was
 * opened to wait for is done. Kept outside React so the game stays open from the loading screen
 * to the player, which are different components.
 */

/** Where the game was opened from: the player pauses the movie only for its own waits */
export type PopcornOrigin = 'player' | 'downloads' | 'menu';

export type PopcornNotice = { kind: 'ready' | 'failed'; message: string };

type PopcornState = {
    open: boolean;
    origin: PopcornOrigin | null;
    /** Set once the wait is over: the game pauses and says so */
    notice: PopcornNotice | null;
};

let state: PopcornState = { open: false, origin: null, notice: null };
const listeners = new Set<() => void>();

const setState = (next: Partial<PopcornState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

const getSnapshot = () => state;

export const usePopcornGame = () => useSyncExternalStore(subscribe, getSnapshot);

export const getPopcornGame = getSnapshot;

export const openPopcornGame = (origin: PopcornOrigin) => {
    setState({ open: true, origin, notice: null });
};

export const closePopcornGame = () => {
    setState({ open: false, origin: null, notice: null });
};

/** "Keep playing": the notice goes, the game stays */
export const dismissPopcornNotice = () => {
    setState({ notice: null });
};

// The player's waits, counted: the loading screen of the watch page hands over to the player's own
// when the torrent starts, and the count drops to zero in between. Done only once it stays at zero.
let waiting = 0;
let readyTimer: ReturnType<typeof setTimeout> | null = null;
const READY_AFTER_MS = 1200;
// A wait that failed: nothing says "ready" while it lasts
let failures = 0;

const cancelReady = () => {
    if (readyTimer) {
        clearTimeout(readyTimer);
        readyTimer = null;
    }
};

const startWaiting = () => {
    waiting += 1;
    cancelReady();
};

const stopWaiting = (message: string) => {
    waiting = Math.max(0, waiting - 1);
    if (waiting > 0 || readyTimer) return;
    readyTimer = setTimeout(() => {
        readyTimer = null;
        if (waiting === 0 && failures === 0 && state.notice?.kind !== 'failed' && state.open && state.origin === 'player') {
            setState({ notice: { kind: 'ready', message } });
        }
    }, READY_AFTER_MS);
};

/**
 * Counts the caller as a wait while `active`: when no wait is left, an open game says the movie is
 * ready. `failed` says right away that the wait ended badly instead.
 */
export const usePopcornWait = (active: boolean, { failed = false, readyMessage = 'Your movie is ready' } = {}) => {
    useEffect(() => {
        if (!active) return;
        startWaiting();
        return () => stopWaiting(readyMessage);
    }, [active, readyMessage]);

    useEffect(() => {
        if (!failed) return;
        failures += 1;
        cancelReady();
        if (state.open && state.origin === 'player') {
            setState({ notice: { kind: 'failed', message: "Your movie couldn't be loaded" } });
        }
        return () => {
            failures = Math.max(0, failures - 1);
        };
    }, [failed]);
};
