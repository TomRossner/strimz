import { useSyncExternalStore } from 'react';

/**
 * Popcorn Catch's sounds, made with the Web Audio API: no audio files. Every sound is a few
 * oscillators or a burst of filtered noise with a short envelope.
 */

const MUTED_KEY = 'popcornCatchMuted';
const VOLUME = 0.32;

let context: AudioContext | null = null;
let master: GainNode | null = null;
let noiseBuffer: AudioBuffer | null = null;
let muted = localStorage.getItem(MUTED_KEY) === '1';

const listeners = new Set<() => void>();

export const usePopcornMuted = () => useSyncExternalStore(
    (listener) => {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    },
    () => muted,
);

export const setPopcornMuted = (value: boolean) => {
    muted = value;
    localStorage.setItem(MUTED_KEY, value ? '1' : '0');
    if (master && context) master.gain.setTargetAtTime(value ? 0 : VOLUME, context.currentTime, 0.02);
    listeners.forEach((listener) => listener());
};

export const togglePopcornMuted = () => setPopcornMuted(!muted);

/** The audio, started on the first sound (after a key press or a click: the browser allows it then) */
const audio = () => {
    if (!context) {
        context = new AudioContext();
        master = context.createGain();
        master.gain.value = muted ? 0 : VOLUME;
        master.connect(context.destination);
        // One second of white noise, reused by every noisy sound
        noiseBuffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    if (context.state === 'suspended') context.resume().catch(() => {});
    return { ctx: context, out: master! };
};

/** Quiet while the game is closed: nothing is playing, and the audio device is let go */
export const suspendPopcornAudio = () => {
    context?.suspend().catch(() => {});
};

type ToneOptions = {
    type?: OscillatorType;
    /** Slides to this frequency over the tone */
    to?: number;
    gain?: number;
    /** Seconds from now */
    at?: number;
    attack?: number;
};

const tone = (frequency: number, duration: number, { type = 'sine', to, gain = 0.5, at = 0, attack = 0.005 }: ToneOptions = {}) => {
    if (muted) return;
    const { ctx, out } = audio();
    const start = ctx.currentTime + at;
    const oscillator = ctx.createOscillator();
    const envelope = ctx.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(frequency, start);
    if (to) oscillator.frequency.exponentialRampToValueAtTime(to, start + duration);
    envelope.gain.setValueAtTime(0.0001, start);
    envelope.gain.exponentialRampToValueAtTime(gain, start + attack);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(envelope).connect(out);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.02);
};

type NoiseOptions = {
    /** Band-pass center; with `highpass`, the cutoff instead */
    frequency: number;
    q?: number;
    gain?: number;
    at?: number;
    highpass?: boolean;
};

const noise = (duration: number, { frequency, q = 1, gain = 0.5, at = 0, highpass = false }: NoiseOptions) => {
    if (muted) return;
    const { ctx, out } = audio();
    if (!noiseBuffer) return;
    const start = ctx.currentTime + at;
    const source = ctx.createBufferSource();
    source.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = highpass ? 'highpass' : 'bandpass';
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const envelope = ctx.createGain();
    envelope.gain.setValueAtTime(gain, start);
    envelope.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    source.connect(filter).connect(envelope).connect(out);
    // A different stretch of the noise each time
    source.start(start, Math.random() * 0.8, duration + 0.02);
};

const semitones = (base: number, steps: number) => base * Math.pow(2, steps / 12);

export const sounds = {
    /** Starting, or going on after a pause */
    start() {
        [0, 4, 7].forEach((step, i) => tone(semitones(523, step), 0.12, { type: 'triangle', gain: 0.35, at: i * 0.07 }));
    },

    /** A kernel popping in the machine: a soft click, never twice the same */
    pop() {
        noise(0.035, { frequency: 1400 + Math.random() * 1800, q: 2.5, gain: 0.22 });
    },

    /** Caught: a plop, higher with each catch of the combo */
    catch(combo: number) {
        const pitch = semitones(440, Math.min(combo, 16) * 0.75);
        tone(pitch, 0.09, { type: 'sine', to: pitch * 1.6, gain: 0.45 });
        noise(0.025, { frequency: 3000, q: 1.5, gain: 0.12 });
    },

    /** Golden: a quick sparkle */
    golden() {
        [0, 4, 7, 12].forEach((step, i) => tone(semitones(1047, step), 0.16, { type: 'triangle', gain: 0.28, at: i * 0.045 }));
        tone(semitones(1047, 19), 0.3, { type: 'sine', gain: 0.12, at: 0.18 });
    },

    /** Burnt: a low buzz and a sizzle */
    burnt() {
        tone(180, 0.32, { type: 'sawtooth', to: 60, gain: 0.3 });
        noise(0.35, { frequency: 5000, highpass: true, gain: 0.18 });
    },

    /**
     * An unpopped kernel: a dull clunk now, and if a combo was lost, the crack when its badge
     * breaks (`breakAt` seconds later, in time with the picture)
     */
    kernel(lostCombo: boolean, breakAt: number) {
        tone(150, 0.08, { type: 'square', to: 90, gain: 0.25 });
        noise(0.05, { frequency: 600, q: 3, gain: 0.3 });
        if (!lostCombo) return;
        noise(0.12, { frequency: 3500, highpass: true, gain: 0.35, at: breakAt });
        tone(392, 0.16, { type: 'triangle', to: 370, gain: 0.25, at: breakAt + 0.02 });
        tone(294, 0.3, { type: 'triangle', to: 262, gain: 0.25, at: breakAt + 0.18 });
    },

    /** The multiplier went up: a rising run, longer for a higher one */
    comboUp(multiplier: number) {
        const steps = [0, 4, 7, 12, 16].slice(0, Math.min(5, multiplier + 1));
        steps.forEach((step, i) => tone(semitones(659, step), 0.11, { type: 'square', gain: 0.14, at: i * 0.06 }));
    },

    /** The movie is ready: a bright two-note chime, unlike anything in the game */
    ready() {
        tone(880, 0.5, { type: 'sine', gain: 0.4 });
        tone(1319, 0.7, { type: 'sine', gain: 0.35, at: 0.16 });
        tone(2637, 0.4, { type: 'sine', gain: 0.06, at: 0.16 });
    },

    /** The movie couldn't be loaded: two low notes */
    failed() {
        tone(330, 0.25, { type: 'triangle', gain: 0.3 });
        tone(247, 0.4, { type: 'triangle', gain: 0.3, at: 0.2 });
    },

    /** The end: down for a game over, up for a new best */
    gameOver(newBest: boolean) {
        const steps = newBest ? [0, 4, 7, 12, 7, 12] : [7, 4, 0, -5];
        const gap = newBest ? 0.1 : 0.16;
        steps.forEach((step, i) => tone(semitones(523, step), newBest ? 0.16 : 0.24, { type: 'triangle', gain: 0.35, at: i * gap }));
    },
};
