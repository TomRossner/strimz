import { useSyncExternalStore } from 'react';

/**
 * Between the game and its dialog: the game's phase as it changes (for the pause button), and a
 * way for the dialog to pause the game or go on.
 */

export type PopcornPhase = 'intro' | 'playing' | 'paused' | 'over';

let shownPhase: PopcornPhase = 'intro';
const phaseListeners = new Set<() => void>();

/** Called by the game each frame; listeners hear only of changes */
export const publishPopcornPhase = (phase: PopcornPhase) => {
    if (phase === shownPhase) return;
    shownPhase = phase;
    phaseListeners.forEach((listener) => listener());
};

export const usePopcornPhase = () => useSyncExternalStore(
    (listener) => {
        phaseListeners.add(listener);
        return () => {
            phaseListeners.delete(listener);
        };
    },
    () => shownPhase,
);

let togglePause: (() => void) | null = null;

/** Set by the game while it's shown */
export const setPopcornPauseHandler = (handler: (() => void) | null) => {
    togglePause = handler;
};

/** Pauses a game being played; otherwise starts, goes on or plays again (like Space) */
export const togglePopcornPause = () => togglePause?.();
