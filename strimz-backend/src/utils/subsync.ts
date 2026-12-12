import { spawn } from 'child_process';
import { createRequire } from 'module';

/**
 * Subtitles that are right but out of sync: finds the timing that lines them up with the movie.
 *
 * The movie's audio is turned into a "someone is talking" signal, the subtitles into a "a line is
 * shown" signal, and the delay is the shift that makes the two agree best. Subtitles timed for
 * another frame rate also run at another speed (they drift): see findTiming and the controller,
 * which compares two stretches of the movie.
 */

const ffmpegPath: string | null = createRequire(import.meta.url)('ffmpeg-static');

/** Samples per second of the audio analysed: enough for speech and the hiss above it */
const SAMPLE_RATE = 16000;
/** One step of the signals: 10ms */
const FRAME_SECONDS = 0.01;
const SAMPLES_PER_FRAME = SAMPLE_RATE * FRAME_SECONDS;
/** The coarse search compares 100ms steps, then the best one is refined to 10ms */
const COARSE_FACTOR = 10;
const EXTRACT_TIMEOUT_MS = 120000;

export type SyncCue = { start: number; end: number };

export type SyncResult = {
    /** The subtitle time shown at movie time t is t * rate + delay */
    delay: number;
    /** 1 for subtitles timed for this release's speed */
    rate: number;
    /** How well the subtitles fit the speech with that timing (a correlation, -1 to 1) */
    confidence: number;
    /** The delays found by each half of the stretch on its own */
    halves: [number, number];
    /** Whether that is enough to trust it */
    isConfident: boolean;
    /**
     * The best timing at each speed tried, trusted or not (findTiming): two stretches finding the
     * same one on their own trust it, where each alone couldn't (a stretch with music in one half,
     * or subtitles timed loosely, half a second either way)
     */
    candidates?: SyncCandidate[];
};

export type SyncCandidate = { rate: number; delay: number; confidence: number };

/** Each half of the stretch must find a delay this close to the whole one */
const MAX_HALF_DISAGREEMENT_SECONDS = 0.5;
/** The fit of right matches is well above this; of subtitles for another movie, below */
const MIN_FIT = 0.18;

/** How the audio's channels are laid out, as far as finding the dialogue goes */
export type ChannelLayout = 'surround' | 'stereo' | 'mono';

/**
 * Where the dialogue is mixed, and the rest. Surround puts it in the centre speaker; stereo in the
 * middle (the same in both speakers), where music and effects are mostly spread wide. Mono has no
 * rest: the hiss above the voice (see speechFrames) stands in for it.
 */
const DIALOGUE_PAN: Record<ChannelLayout, string> = {
    surround: 'pan=stereo|c0=FC|c1=0.5*FL+0.5*FR',
    stereo: 'pan=stereo|c0=0.5*FL+0.5*FR|c1=0.5*FL-0.5*FR',
    mono: 'pan=stereo|c0=c0|c1=0*c0',
};

/** ffmpeg's name for a layout ("5.1(side)", "stereo"...) to how the dialogue is found in it */
export const channelLayoutOf = (name: string | null | undefined): ChannelLayout => {
    if (!name) return 'stereo';
    if (/^(mono|1 channels?)$/i.test(name)) return 'mono';
    if (/^(stereo|2 channels?|downmix)$/i.test(name)) return 'stereo';
    return 'surround';
};

/**
 * The audio from `start` for `duration` seconds as 10ms frames, each 1 where someone seems to be
 * talking. `src` is this server's own stream (a torrent's waits for its pieces) or the file on disk.
 */
export const detectSpeech = (src: string, start: number, duration: number, audio: number, layout: ChannelLayout): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
        if (!ffmpegPath) return reject(new Error('ffmpeg is not available'));

        // Three channels: the dialogue and the rest in the voice band, and the dialogue's hiss
        const graph = `[0:a:${audio}]${DIALOGUE_PAN[layout]},asplit[voice][hiss];`
            + '[voice]highpass=f=250,lowpass=f=3000[v];'
            + '[hiss]pan=mono|c0=c0,highpass=f=4000[h];'
            + '[v][h]amerge=inputs=2[out]';

        const ffmpeg = spawn(ffmpegPath, [
            '-hide_banner', '-nostdin', '-loglevel', 'error',
            // Only what the source needs: the server's address, or a file
            '-protocol_whitelist', /^https?:/i.test(src) ? 'http,tcp' : 'file',
            ...(start > 0 ? ['-ss', start.toFixed(3)] : []),
            '-i', src,
            '-t', duration.toFixed(3),
            '-filter_complex', graph,
            '-map', '[out]',
            '-ar', String(SAMPLE_RATE),
            '-f', 's16le', 'pipe:1',
        ], { windowsHide: true });

        const chunks: Buffer[] = [];
        let errors = '';
        ffmpeg.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
        ffmpeg.stderr.on('data', (chunk) => { errors += chunk.toString(); });

        const timer = setTimeout(() => {
            ffmpeg.kill('SIGKILL');
            reject(new Error('Timed out reading the audio'));
        }, EXTRACT_TIMEOUT_MS);

        ffmpeg.on('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        ffmpeg.on('close', (code) => {
            clearTimeout(timer);
            const pcm = Buffer.concat(chunks);
            if (code !== 0 && pcm.length === 0) {
                return reject(new Error(errors.trim().slice(-500) || `ffmpeg exited with ${code}`));
            }
            resolve(speechFrames(pcm));
        });
    });

const percentile = (values: Float64Array, fraction: number) => {
    const sorted = Float64Array.from(values).sort();
    return sorted[Math.floor((sorted.length - 1) * fraction)] ?? 0;
};

/** 1 where the value is above `share` of the way from this stretch's quiet (15%) to loud (95%) */
const aboveShare = (values: Float64Array, share: number) => {
    const low = percentile(values, 0.15);
    const high = percentile(values, 0.95);
    const threshold = low + (high - low) * share;
    return Uint8Array.from(values, (value) => (value > threshold ? 1 : 0));
};

/** Moving average over `width` frames (the window ending at each frame) */
const movingAverage = (values: Float64Array, width: number) => {
    const out = new Float64Array(values.length);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
        sum += values[i];
        if (i >= width) sum -= values[i - width];
        out[i] = sum / Math.min(i + 1, width);
    }
    return out;
};

/**
 * How much the loudness wobbles at the pace of syllables (2-8 times a second), around each frame.
 * Talking does; music, ambience and most effects are steadier.
 */
const syllableRhythm = (levels: Float64Array) => {
    const fast = movingAverage(levels, 5);
    const slow = movingAverage(levels, 25);
    const wobble = movingAverage(fast.map((value, i) => (value - slow[i]) ** 2), 30);
    // Centred on the frame (the averages trail it by about 150ms)
    return wobble.map((_, i) => wobble[Math.min(wobble.length - 1, i + 15)]);
};

/**
 * 16-bit samples, three channels (the dialogue and the rest in the voice band, the dialogue's
 * hiss) to talking (1) or not (0) per 10ms frame: where the dialogue is clearly louder than the
 * rest, at the rhythm of syllables. Tried on movies with known subtitles (as they are and mixed
 * down to mono), that finds the right delay every time where loudness alone is often fooled.
 */
export const speechFrames = (pcm: Buffer): Uint8Array => {
    const frameCount = Math.floor(pcm.length / 6 / SAMPLES_PER_FRAME);
    const dialogue = new Float64Array(frameCount);
    const rest = new Float64Array(frameCount);
    const hiss = new Float64Array(frameCount);
    const dB = (sum: number) => 10 * Math.log10(sum / SAMPLES_PER_FRAME + 1);

    for (let frame = 0; frame < frameCount; frame++) {
        let d = 0;
        let r = 0;
        let h = 0;
        for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
            const at = (frame * SAMPLES_PER_FRAME + i) * 6;
            d += pcm.readInt16LE(at) ** 2;
            r += pcm.readInt16LE(at + 2) ** 2;
            h += pcm.readInt16LE(at + 4) ** 2;
        }
        dialogue[frame] = dB(d);
        rest[frame] = dB(r);
        hiss[frame] = dB(h);
    }

    // Mono, even when it says stereo (old films: the same sound in both speakers): the rest is
    // silent, and the hiss stands in for it (speech is loud in the voice band, not above it)
    const isMono = percentile(rest, 0.95) < percentile(dialogue, 0.5) - 30;
    const against = isMono ? hiss : rest;

    const standsOut = aboveShare(dialogue.map((value, i) => value - against[i]), 0.4);
    const rhythmic = aboveShare(syllableRhythm(dialogue), 0.2);
    return standsOut.map((value, i) => value & rhythmic[i]);
};

/** Averages each `factor` frames into one */
const downsample = (signal: ArrayLike<number>, factor: number) => {
    const out = new Float64Array(Math.floor(signal.length / factor));
    for (let i = 0; i < out.length; i++) {
        let sum = 0;
        for (let j = 0; j < factor; j++) sum += signal[i * factor + j];
        out[i] = sum / factor;
    }
    return out;
};

/**
 * Pearson correlation of `a` with `b` shifted by each lag: a[i] against b[i + lag]. `b` is longer
 * than `a` by the largest lag.
 */
const correlate = (a: Float64Array, b: Float64Array, lags: number[]) => {
    const n = a.length;
    let sumA = 0;
    let sumA2 = 0;
    for (let i = 0; i < n; i++) {
        sumA += a[i];
        sumA2 += a[i] * a[i];
    }
    const varA = sumA2 - (sumA * sumA) / n;

    // Running sums of b and b² for the window each lag sees
    const prefix = new Float64Array(b.length + 1);
    const prefix2 = new Float64Array(b.length + 1);
    for (let i = 0; i < b.length; i++) {
        prefix[i + 1] = prefix[i] + b[i];
        prefix2[i + 1] = prefix2[i] + b[i] * b[i];
    }

    return lags.map((lag) => {
        let sumAB = 0;
        for (let i = 0; i < n; i++) sumAB += a[i] * b[i + lag];
        const sumB = prefix[lag + n] - prefix[lag];
        const sumB2 = prefix2[lag + n] - prefix2[lag];
        const varB = sumB2 - (sumB * sumB) / n;
        const covariance = sumAB - (sumA * sumB) / n;
        return varA > 0 && varB > 0 ? covariance / Math.sqrt(varA * varB) : 0;
    });
};

/** The best delay for one stretch of speech, and how well it fits (a correlation, -1 to 1) */
const bestDelay = (speech: ArrayLike<number>, windowStart: number, cues: SyncCue[], maxShift: number) => {
    const frames = speech.length;
    const shiftFrames = Math.round(maxShift / FRAME_SECONDS);

    // A line is shown, from windowStart - maxShift to the window's end + maxShift
    const shown = new Float64Array(frames + 2 * shiftFrames);
    const origin = windowStart - maxShift;
    for (const cue of cues) {
        const from = Math.max(0, Math.round((cue.start - origin) / FRAME_SECONDS));
        const to = Math.min(shown.length, Math.round((cue.end - origin) / FRAME_SECONDS));
        if (to > from) shown.fill(1, from, to);
    }

    // shown[i + lag] is the subtitle time windowStart - maxShift + (i + lag) * frame: with the
    // delay d = lag * frame - maxShift, speech at movie time t meets the line at t + d
    const coarseSpeech = downsample(speech, COARSE_FACTOR);
    const coarseShown = downsample(shown, COARSE_FACTOR);
    const coarseLags = Array.from({ length: coarseShown.length - coarseSpeech.length + 1 }, (_, lag) => lag);
    const scores = correlate(coarseSpeech, coarseShown, coarseLags);
    let best = 0;
    for (let lag = 1; lag < scores.length; lag++) if (scores[lag] > scores[best]) best = lag;

    // Refined to 10ms around the coarse best
    const fineLags: number[] = [];
    for (let lag = (best - 1) * COARSE_FACTOR; lag <= (best + 1) * COARSE_FACTOR; lag++) {
        if (lag >= 0 && lag + frames <= shown.length) fineLags.push(lag);
    }
    const fineScores = correlate(Float64Array.from(speech), shown, fineLags);
    let fineBest = 0;
    for (let i = 1; i < fineScores.length; i++) if (fineScores[i] > fineScores[fineBest]) fineBest = i;
    const lag = fineLags[fineBest] ?? best * COARSE_FACTOR;

    return { delay: Math.round((lag * FRAME_SECONDS - maxShift) * 1000) / 1000, fit: fineScores[fineBest] ?? scores[best] };
};

/**
 * The delay (within ±maxShift seconds) that best lines the cues up with the speech heard from
 * `windowStart` on (in 10ms frames), for subtitles at this release's speed. Trusted when each
 * half of the stretch, matched on its own, finds the same delay: subtitles for another movie (or
 * none of the right lines) find a different best each time.
 */
export const findDelay = (
    speech: ArrayLike<number>,
    windowStart: number,
    cues: SyncCue[],
    maxShift: number,
    { maxHalfDisagreement = MAX_HALF_DISAGREEMENT_SECONDS, minFit = MIN_FIT } = {},
): SyncResult => {
    const whole = bestDelay(speech, windowStart, cues, maxShift);
    const half = Math.floor(speech.length / 2);
    const toArray = (from: number, to: number) => Float64Array.from({ length: to - from }, (_, i) => speech[from + i]);
    const first = bestDelay(toArray(0, half), windowStart, cues, maxShift);
    const second = bestDelay(toArray(half, speech.length), windowStart + half * FRAME_SECONDS, cues, maxShift);

    const halvesAgree = Math.abs(first.delay - whole.delay) <= maxHalfDisagreement
        && Math.abs(second.delay - whole.delay) <= maxHalfDisagreement;
    return {
        delay: whole.delay,
        rate: 1,
        confidence: Math.round(whole.fit * 1000) / 1000,
        halves: [first.delay, second.delay],
        isConfident: halvesAgree && whole.fit >= minFit,
    };
};

/**
 * Speeds subtitles are commonly off by, as subtitle time per movie second: timed for a PAL
 * release (25 fps, played 4% fast) on a film release (24 or 23.976), or the other way round.
 * These drift too fast for one delay to fit even a single stretch, so each is tried there. The
 * small ones (23.976 against 24: 0.1%) only show over a longer span: see rateFromTwoStretches.
 */
const FAST_RATES = [25 / 24, 24 / 25, 25 / 23.976, 23.976 / 25];

/** Frame rates subtitles are timed for */
const SUBTITLE_FPS = [23.976, 24, 25];

/**
 * The speeds subtitles can run at against a movie of this frame rate (ffmpeg rounds 23.976 to
 * 23.98): subtitle seconds per movie second for subtitles timed for each common frame rate. Knowing
 * the movie's own rate settles the ambiguous pairs (25 against 24 or 23.976 differ by only 0.1%).
 * Without it, every combination.
 */
export const speedsFor = (fps: number | null) => {
    const movie = fps === null ? null : SUBTITLE_FPS.find((rate) => Math.abs(rate - fps) < 0.02) ?? fps;
    const all = movie === null
        ? KNOWN_RATES
        : SUBTITLE_FPS.map((subtitles) => movie / subtitles).filter((rate) => Math.abs(rate - 1) > 0.0001);
    return { all, fast: all.filter((rate) => Math.abs(rate - 1) > 0.02) };
};

/**
 * Common speed differences, to snap a measured one to. Two stretches half an hour apart measure
 * it to within ~0.03% (each delay to within ~0.3s): closer to no difference than 0.04% is none,
 * and the film/NTSC difference (24 against 23.976 fps, 0.1%) is caught from 0.04% to 0.19%.
 */
const KNOWN_RATES = [24 / 23.976, 23.976 / 24, 25 / 24, 24 / 25, 25 / 23.976, 23.976 / 25];
const NO_DRIFT_WITHIN = 0.0004;
const RATE_SNAP = 0.0009;

/**
 * How the second stretch, searched only near the first one's delay, is trusted: a looser check
 * of its halves (a chance match can't be far off there, and an old mono soundtrack is noisy)
 */
export const DRIFT_CHECK_TRUST = { maxHalfDisagreement: 1, minFit: 0.1 };

/**
 * How much better than the plain timing (no speed change) another speed must fit to be taken. A
 * speed change is the bolder answer: over a 10 minute stretch, stretching the cues by 4% and
 * sliding them can line up a few lines by chance. Where the plain timing fits as well, it is the
 * right one and the stretch just isn't conclusive (a song or titles with no speech in one half).
 */
const MIN_SPEED_GAIN = 0.05;

/**
 * How far apart the halves of a stretch may be for another speed: looser than for the plain
 * timing, since the caller always confirms a speed change on a stretch half an hour away.
 * Subtitles retimed for a PAL release are often looser too: the right timing for a French film's
 * 25 fps subtitles fit 0.28 (the plain timing 0.18) with halves 0.6s apart.
 */
const SPEED_HALF_DISAGREEMENT_SECONDS = 1;

/**
 * Like findDelay, also trying subtitles timed for a PAL release: the best trusted timing. For a
 * speed r, the cues' times divided by r are at this release's speed, off by delay / r. Another
 * speed is only taken when it fits clearly better than the plain timing (see MIN_SPEED_GAIN);
 * the caller confirms it on another stretch.
 */
export const findTiming = (
    speech: ArrayLike<number>,
    windowStart: number,
    cues: SyncCue[],
    maxShift: number,
    fastRates: number[] = FAST_RATES,
): SyncResult => {
    const atSpeed = findDelay(speech, windowStart, cues, maxShift);
    const candidates: SyncCandidate[] = [{ rate: 1, delay: atSpeed.delay, confidence: atSpeed.confidence }];
    if (atSpeed.isConfident) return { ...atSpeed, candidates };

    let best = atSpeed;
    for (const rate of fastRates) {
        const scaled = cues.map((cue) => ({ start: cue.start / rate, end: cue.end / rate }));
        const result = findDelay(speech, windowStart, scaled, maxShift, { maxHalfDisagreement: SPEED_HALF_DISAGREEMENT_SECONDS });
        const delay = Math.round(result.delay * rate * 1000) / 1000;
        candidates.push({ rate, delay, confidence: result.confidence });
        if (!result.isConfident || result.confidence < atSpeed.confidence + MIN_SPEED_GAIN) continue;
        if (best.isConfident && result.confidence <= best.confidence) continue;
        best = { ...result, rate, delay };
    }
    return { ...best, candidates };
};

/**
 * How a timing is confirmed on another stretch. By how well it fits there, not by its halves:
 * searched only a few seconds around, wrong timings that land near it fit poorly (at most 0.14,
 * tried on a movie with 21 wrong timings at 11 stretches), and two of them had agreeing halves;
 * the right one fit 0.15 to 0.3 everywhere, with halves that disagreed at a quarter of them
 * (subtitles timed half a second either way). A line or two off is allowed for the same reason.
 */
const CONFIRM_MIN_FIT = 0.15;
const CONFIRM_TOLERANCE_SECONDS = 1.5;
/** The slowest drift a timing with no speed change can still have (24 against 23.976 fps) */
const SLOW_DRIFT = 0.0011;

/**
 * Whether a timing found on one stretch also fits the speech heard on another: the cues, put at
 * this release's speed with that timing, should need (almost) no further shift there. Searched
 * only a few seconds around it, so a chance match far away can't pass for it.
 */
export const confirmsTiming = (
    speech: ArrayLike<number>,
    windowStart: number,
    cues: SyncCue[],
    timing: { delay: number; rate: number },
    { maxShift = 5, tolerance = CONFIRM_TOLERANCE_SECONDS, minFit = CONFIRM_MIN_FIT, distance = 0 } = {},
) => {
    // A timing found with no speed change may still drift slowly (film against NTSC speed, a
    // second every 15 minutes): the farther away, the more room for that
    tolerance += timing.rate === 1 ? distance * SLOW_DRIFT : 0;
    const atSpeed = cues.map((cue) => ({ start: (cue.start - timing.delay) / timing.rate, end: (cue.end - timing.delay) / timing.rate }));
    const near = findDelay(speech, windowStart, atSpeed, maxShift);
    if (near.confidence >= minFit && Math.abs(near.delay) <= tolerance) return { ...near, isConfirmed: true, how: 'fits there' };
    // Or this stretch, searched as widely as any (all ±5 minutes), finds that timing best on its
    // own: weak subtitles (a loose translation) fit poorly everywhere, yet their best delay is
    // the right one. A chance match lands within the tolerance of it once in 200 searches.
    const scaled = cues.map((cue) => ({ start: cue.start / timing.rate, end: cue.end / timing.rate }));
    const own = findDelay(speech, windowStart, scaled, SYNC_MAX_SHIFT_SECONDS);
    const ownDelay = own.delay * timing.rate;
    return { ...near, isConfirmed: Math.abs(ownDelay - timing.delay) <= tolerance, how: `its own best is ${Math.round(ownDelay * 100) / 100}s (fit ${own.confidence})` };
};

/**
 * The timing from two trusted stretches: the delay at each (measured at its middle) gives the
 * speed. Snapped to a common speed difference when it is one; none at all (1) when the two agree.
 */
export const rateFromTwoStretches = (
    first: { at: number; delay: number },
    second: { at: number; delay: number },
    knownRates: number[] = KNOWN_RATES,
): { rate: number; delay: number } | null => {
    const span = second.at - first.at;
    if (Math.abs(span) < 600) return null;
    const measured = 1 + (second.delay - first.delay) / span;
    // Further off than any release speed: not a speed difference (another cut, say)
    if (Math.abs(measured - 1) > 0.05) return null;
    if (Math.abs(measured - 1) < NO_DRIFT_WITHIN) return { rate: 1, delay: first.delay };
    const known = knownRates.find((rate) => Math.abs(rate - measured) <= RATE_SNAP);
    const rate = known ?? Math.round(measured * 100000) / 100000;
    // Through the first stretch's middle: t * rate + delay = t + first.delay there
    const delay = first.at + first.delay - first.at * rate;
    return { rate, delay: Math.round(delay * 1000) / 1000 };
};

/** The delays tried: subtitles from a release with a longer or shorter intro can be minutes off */
export const SYNC_MAX_SHIFT_SECONDS = 300;
/** How far the second stretch, checking for drift, is from the first */
const SYNC_DRIFT_DISTANCE_SECONDS = 1800;
/** How far from the first stretch's delay the second one is searched (0.25% drift over that distance) */
const SYNC_DRIFT_SEARCH_SECONDS = 5;
/** Two stretches whose delays are this close (and that each fit this well) confirm each other */
const SYNC_AGREE_SECONDS = 1.5;
const SYNC_AGREE_MIN_FIT = 0.15;
/**
 * The least two agreeing stretches may each fit, when a third confirms them: with no speed change,
 * and with one (each speed tried is another chance for subtitles of another movie to agree)
 */
const minAgreeFit = (rate: number) => (rate === 1 ? 0.1 : SYNC_AGREE_MIN_FIT);
/**
 * A stretch fitting this well with both halves agreeing is trusted on its own; one fitting less
 * well (subtitles of another movie did, once, at 0.2) is confirmed on another stretch first
 */
const SYNC_ALONE_MIN_FIT = 0.3;
/** Other stretches asked to confirm a timing, at most */
const CONFIRM_TRIES = 2;
/** Fewer lines than this near a stretch can't tell a delay */
const MIN_LINES_PER_STRETCH = 15;
/** Less speech audio than this (a minute, in 10ms frames) can't either */
const MIN_SPEECH_FRAMES = 60 * 100;
/**
 * The least share of their own span the lines can be shown for. Subtitles of all the dialogue are
 * shown a quarter to a half of the time; ones for only some of it (the English lines of a French
 * film, 3%) leave most of the speech heard without a line, and no timing fits it.
 */
const MIN_CUE_COVERAGE = 0.1;

/** How much of the time from the first line to the last one a line is shown */
export const cueCoverage = (cues: SyncCue[]) => {
    if (!cues.length) return 0;
    const span = Math.max(...cues.map((cue) => cue.end)) - Math.min(...cues.map((cue) => cue.start));
    const shown = cues.reduce((sum, cue) => sum + cue.end - cue.start, 0);
    return span > 0 ? shown / span : 0;
};

type TriedStretch = { start: number; result: SyncResult };

/**
 * Two stretches (this one and one tried before it) whose timings at the same speed agree: the
 * same delay, each fitting well enough. The earlier one tried is the nearest to the user.
 */
const findAgreement = (tried: TriedStretch[], current: TriedStretch) => {
    const timingsOf = (result: SyncResult): SyncCandidate[] => result.candidates
        ?? [{ rate: result.rate, delay: result.delay, confidence: result.confidence }];
    for (const other of tried) {
        for (const earlier of timingsOf(other.result)) {
            if (earlier.confidence < minAgreeFit(earlier.rate)) continue;
            const later = timingsOf(current.result).find((timing) => timing.rate === earlier.rate
                && timing.confidence >= minAgreeFit(timing.rate)
                && Math.abs(timing.delay - earlier.delay) <= SYNC_AGREE_SECONDS);
            if (later) {
                return {
                    earlier: { start: other.start, timing: earlier },
                    later: { start: current.start, timing: later },
                };
            }
        }
    }
    return null;
};

/** A timing as the player gets it: without the candidates it was chosen from */
export const publicResult = ({ candidates: _candidates, ...result }: SyncResult) => result;

export type SyncPlan = {
    /** The stretches to try, nearest to the user first */
    starts: number[];
    /** Each stretch's length, in seconds */
    length: number;
    /** The latest a stretch can start (the movie's end) */
    latestStart: number;
    cues: SyncCue[];
    /** The speeds subtitles can run at against this movie (speedsFor) */
    speeds: { all: number[]; fast: number[] };
    /** Whether the stretch from `start` can be heard (a torrent has it) */
    canRead: (start: number) => boolean;
};

export type SyncOutcome =
    | { status: 'found'; timing: Omit<SyncResult, 'candidates'> }
    | { status: 'failed'; error: string; result: Omit<SyncResult, 'candidates'> | null }
    | { status: 'gone' };

/**
 * The timing that lines the subtitles up with the movie, from the speech of the stretches in
 * `plan` (see the subsync route): the first stretch that tells on its own, or two that agree,
 * a speed change confirmed on a stretch half an hour away, and for no speed change, a check for
 * slow drift there. `hearSpeech` hears a stretch (detectSpeech); `isGone` stops once the player
 * no longer waits.
 */
export const syncTiming = async (
    plan: SyncPlan,
    hearSpeech: (start: number) => Promise<Uint8Array>,
    isGone: () => boolean = () => false,
    log: (message: string) => void = console.log,
): Promise<SyncOutcome> => {
    const { starts, length, latestStart, cues, speeds, canRead } = plan;
    // Said right away, instead of after listening to stretches none of which can tell
    const coverage = cueCoverage(cues);
    if (cues.length && coverage < MIN_CUE_COVERAGE) {
        log(`[subsync] the lines are shown ${Math.round(coverage * 1000) / 10}% of the time: too few to sync`);
        return { status: 'failed', error: 'Too few lines for the dialogue', result: null };
    }
    // A stretch is heard once per sync, even when the checks ask for it again
    const heard = new Map<number, Promise<Uint8Array>>();
    const readSpeech = (start: number) => {
        if (!heard.has(start)) heard.set(start, hearSpeech(start));
        return heard.get(start)!;
    };

    // Lines that could meet a stretch with any of the timings tried (PAL speeds included)
    const cuesNear = (start: number) => cues.filter((cue) => cue.end > start * 0.95 - SYNC_MAX_SHIFT_SECONDS
        && cue.start < (start + length) * 1.05 + SYNC_MAX_SHIFT_SECONDS);

    /**
     * Whether a timing found on the stretch at `start` also fits the movie elsewhere (half an
     * hour away if the movie is long enough, else nearer), on another stretch than `used` (those
     * that found it): true if one of up to two confirms it, false if they don't, null when there
     * is no other stretch with enough lines to tell.
     */
    const confirmElsewhere = async (start: number, timing: SyncResult, used: number[], what: 'speed' | 'delay' | 'agreement'): Promise<boolean | null> => {
        // A speed change shows best far away (it moves the delay by seconds a minute); a delay
        // is best confirmed near, where slow drift has moved it least
        const far = [start - SYNC_DRIFT_DISTANCE_SECONDS, start + SYNC_DRIFT_DISTANCE_SECONDS];
        const near = [start + length, start - length, start + 2 * length, start - 2 * length];
        const others = (what === 'speed' ? [...far, ...near] : [...near, ...far])
            .filter((other) => !used.includes(other) && other >= 0 && other <= latestStart && cuesNear(other).length >= MIN_LINES_PER_STRETCH && canRead(other));
        let confirmed: boolean | null = null;
        for (const other of others.slice(0, CONFIRM_TRIES)) {
            try {
                const speech = await readSpeech(other);
                if (speech.length < MIN_SPEECH_FRAMES) continue;
                const check = confirmsTiming(speech, other, cuesNear(other), timing, { distance: Math.abs(other - start) });
                log(`[subsync] ${what} check ${other.toFixed(0)}s: ${check.isConfirmed ? 'confirmed' : 'rejected'} (off by ${check.delay}s, fit ${check.confidence}; ${check.how})`);
                if (check.isConfirmed) return true;
                confirmed = false;
            } catch (error) {
                console.warn(`[subsync] ${what} check failed:`, error);
            }
        }
        return confirmed;
    };

    let lastResult: SyncResult | null = null;
    // Nothing near the user downloaded yet: said right away, instead of waiting for it
    let lastError = starts.length ? 'Too few subtitle lines around here' : 'Not enough of the movie could be heard yet';
    let found: { start: number; result: SyncResult } | null = null;
    const tried: TriedStretch[] = [];
    for (const start of starts) {
        const nearby = cuesNear(start);
        if (nearby.length < MIN_LINES_PER_STRETCH) continue;

        let speech: Uint8Array;
        try {
            speech = await readSpeech(start);
        } catch (error) {
            // One stretch that can't be read (a hole the estimate missed) leaves the others
            console.warn(`[subsync] Couldn't read ${start.toFixed(0)}s+${length}s:`, error);
            lastError = 'Not enough of the movie could be heard yet';
            continue;
        }
        if (isGone()) return { status: 'gone' };
        if (speech.length < MIN_SPEECH_FRAMES) {
            lastError = 'Not enough of the movie could be heard yet';
            continue;
        }

        const result = findTiming(speech, start, nearby, SYNC_MAX_SHIFT_SECONDS, speeds.fast);
        log(`[subsync] ${start.toFixed(0)}s+${length}s: delay ${result.delay}s, rate ${result.rate}, fit ${result.confidence}, halves ${result.halves.join(' / ')}`);
        if (result.isConfident && (result.rate !== 1 || result.confidence < SYNC_ALONE_MIN_FIT)) {
            // Subtitles timed for another speed drift by seconds a minute, and a weak fit can be
            // chance: that timing must fit another part of the movie too
            const confirmed = await confirmElsewhere(start, result, [start], result.rate !== 1 ? 'speed' : 'delay');
            if (isGone()) return { status: 'gone' };
            if (confirmed === false) {
                tried.push({ start, result: { ...result, isConfident: false } });
                lastResult = { ...result, isConfident: false };
                lastError = 'No delay clearly fits';
                continue;
            }
        }
        if (result.isConfident) {
            found = { start, result };
            break;
        }
        // Two stretches finding the same timing on their own: as telling as two halves of one
        // agreeing (a stretch with little clear dialogue in one half fails that, and so do
        // subtitles timed half a second either way). At any speed tried, not only each one's
        // best: a stretch whose speed change isn't trusted on its own leaves the plain timing
        // as its best. The one nearest to the user is kept.
        const agreement = findAgreement(tried, { start, result });
        if (agreement) {
            const { earlier, later } = agreement;
            log(`[subsync] stretches ${earlier.start.toFixed(0)}s and ${later.start.toFixed(0)}s agree: delay ${earlier.timing.delay}s / ${later.timing.delay}s, rate ${earlier.timing.rate}, fit ${earlier.timing.confidence} / ${later.timing.confidence}`);
            const agreed: SyncResult = {
                ...earlier.timing,
                halves: [earlier.timing.delay, later.timing.delay],
                isConfident: true,
            };
            // Two stretches can agree by chance (subtitles of another movie did, on weak fits): a
            // third must confirm it. With none to ask, only two that each fit well are trusted.
            const confirmed = await confirmElsewhere(earlier.start, agreed, [earlier.start, later.start], 'agreement');
            if (isGone()) return { status: 'gone' };
            const fitsWell = Math.min(earlier.timing.confidence, later.timing.confidence) >= SYNC_AGREE_MIN_FIT;
            if (confirmed === true || (confirmed === null && fitsWell)) {
                found = { start: earlier.start, result: agreed };
                break;
            }
        }
        tried.push({ start, result });
        lastResult = result;
        lastError = 'No delay clearly fits';
    }
    if (!found) return { status: 'failed', error: lastError, result: lastResult && publicResult(lastResult) };

    // Subtitles a little faster or slower than the movie (23.976 against 24 fps: a second
    // every 15 minutes) fit one stretch with a single delay and drift off elsewhere. A
    // stretch half an hour away (earlier: a torrent has it) tells: its delay differs.
    const { start, result } = found;
    if (result.rate === 1) {
        const others = [start - SYNC_DRIFT_DISTANCE_SECONDS, start + SYNC_DRIFT_DISTANCE_SECONDS]
            .filter((otherStart) => otherStart >= 0 && otherStart <= latestStart && canRead(otherStart));
        for (const otherStart of others) {
            // Only near the delay found here: drift moves it by seconds at most, and a narrow
            // search leaves no room for a chance match minutes away
            const otherCues = cuesNear(otherStart).map((cue) => ({ start: cue.start - result.delay, end: cue.end - result.delay }));
            if (otherCues.length < MIN_LINES_PER_STRETCH) continue;
            try {
                const speech = await readSpeech(otherStart);
                if (isGone()) return { status: 'gone' };
                const near = findDelay(speech, otherStart, otherCues, SYNC_DRIFT_SEARCH_SECONDS, DRIFT_CHECK_TRUST);
                const otherDelay = near.delay + result.delay;
                const timing = near.isConfident
                    ? rateFromTwoStretches(
                        { at: start + length / 2, delay: result.delay },
                        { at: otherStart + length / 2, delay: otherDelay },
                        speeds.all,
                    )
                    : null;
                log(`[subsync] drift check ${otherStart.toFixed(0)}s: delay ${otherDelay.toFixed(2)}s (${near.isConfident ? 'trusted' : 'not trusted'}, fit ${near.confidence}, halves ${near.halves.map((h) => (h + result.delay).toFixed(2)).join(' / ')}) => rate ${timing?.rate ?? '-'}`);
                if (!near.isConfident) continue;
                if (timing && timing.rate !== 1) return { status: 'found', timing: { ...publicResult(result), ...timing } };
                break;
            } catch (error) {
                // Not knowing about drift still leaves the delay found here
                console.warn('[subsync] Drift check failed:', error);
            }
        }
    }
    return { status: 'found', timing: publicResult(result) };
};
