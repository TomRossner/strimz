import { spawn } from 'child_process';
import { createRequire } from 'module';

/**
 * Subtitles that are right but out of sync: finds the delay that lines them up with the movie.
 *
 * The movie's audio is turned into a "someone is talking" signal (louder than the background in
 * the voice band), the subtitles into a "a line is shown" signal, and the delay is the shift that
 * makes the two agree best. Works for a constant shift (the usual case: a release with a different
 * intro); subtitles made for another frame rate drift instead, and no single delay fits them.
 */

const ffmpegPath: string | null = createRequire(import.meta.url)('ffmpeg-static');

/** Samples per second of the audio analysed: enough for speech */
const SAMPLE_RATE = 8000;
/** One step of the signals: 10ms */
const FRAME_SECONDS = 0.01;
const SAMPLES_PER_FRAME = SAMPLE_RATE * FRAME_SECONDS;
/** The coarse search compares 100ms steps, then the best one is refined to 10ms */
const COARSE_FACTOR = 10;
const EXTRACT_TIMEOUT_MS = 120000;

export type SyncCue = { start: number; end: number };

export type SyncResult = {
    /** What to set the player's delay to: the subtitle time shown at movie time t is t + delay */
    delay: number;
    /** How well the subtitles fit the speech with that delay (a correlation, -1 to 1) */
    confidence: number;
    /** The delays found by each half of the stretch on its own */
    halves: [number, number];
    /** Whether that is enough to trust it */
    isConfident: boolean;
};

/** Each half of the stretch must find a delay this close to the whole one */
const MAX_HALF_DISAGREEMENT_SECONDS = 0.5;
/** The fit of right matches is well above this; of subtitles for another movie, below */
const MIN_FIT = 0.18;

/** How the audio's channels are laid out, as far as finding the dialogue goes */
export type ChannelLayout = 'surround' | 'stereo' | 'mono';

/**
 * Two signals in which dialogue stands out: where it is mixed, and the rest. Surround puts it in
 * the centre speaker; stereo puts it in the middle (the same in both speakers), where music and
 * effects are mostly spread wide. Mono can't tell them apart: the rest is silence.
 */
const DIALOGUE_FILTERS: Record<ChannelLayout, string> = {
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
 * talking. Reads the movie through this server's own stream (a torrent waits for its pieces).
 */
export const detectSpeech = (src: string, start: number, duration: number, audio: number, layout: ChannelLayout): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
        if (!ffmpegPath) return reject(new Error('ffmpeg is not available'));

        const ffmpeg = spawn(ffmpegPath, [
            '-hide_banner', '-nostdin', '-loglevel', 'error',
            '-protocol_whitelist', 'http,tcp',
            ...(start > 0 ? ['-ss', start.toFixed(3)] : []),
            '-i', src,
            '-t', duration.toFixed(3),
            '-map', `0:a:${audio}`,
            '-vn', '-sn', '-dn',
            // The dialogue and the rest, in the voice band (less music bass, hiss and effects)
            '-af', `${DIALOGUE_FILTERS[layout]},highpass=f=250,lowpass=f=3000`,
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

/**
 * 16-bit samples, two channels (the dialogue, the rest) to talking (1) or not (0) per 10ms frame:
 * where the dialogue channel is clearly louder than the rest. Tried on movies with known
 * subtitles, that finds the right delay every time where plain loudness often doesn't (music
 * and effects are loud too).
 */
export const speechFrames = (pcm: Buffer): Uint8Array => {
    const frameCount = Math.floor(pcm.length / 4 / SAMPLES_PER_FRAME);
    const levels = new Float64Array(frameCount);

    for (let frame = 0; frame < frameCount; frame++) {
        let dialogue = 0;
        let rest = 0;
        for (let i = 0; i < SAMPLES_PER_FRAME; i++) {
            const at = (frame * SAMPLES_PER_FRAME + i) * 4;
            const d = pcm.readInt16LE(at);
            const r = pcm.readInt16LE(at + 2);
            dialogue += d * d;
            rest += r * r;
        }
        // How much louder the dialogue is, in dB (the +1 keeps digital silence finite)
        levels[frame] = 10 * Math.log10(dialogue / SAMPLES_PER_FRAME + 1) - 10 * Math.log10(rest / SAMPLES_PER_FRAME + 1);
    }

    // Against this movie's own range, whatever its volume and mix
    const sorted = Float64Array.from(levels).sort();
    const low = sorted[Math.floor(frameCount * 0.15)] ?? 0;
    const high = sorted[Math.floor(frameCount * 0.95)] ?? 0;
    const threshold = low + (high - low) * 0.5;

    const speech = new Uint8Array(frameCount);
    for (let frame = 0; frame < frameCount; frame++) speech[frame] = levels[frame] > threshold ? 1 : 0;
    return speech;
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
 * Pearson correlation of `a` with `b` shifted by each lag in [0, lagCount): a[i] against
 * b[i + lag]. `b` is longer than `a` by lagCount - 1.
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
 * `windowStart` on (in 10ms frames). Trusted when each half of the stretch, matched on its own,
 * finds the same delay: subtitles for another movie (or none of the right lines) find a
 * different best each time.
 */
export const findDelay = (speech: ArrayLike<number>, windowStart: number, cues: SyncCue[], maxShift: number): SyncResult => {
    const whole = bestDelay(speech, windowStart, cues, maxShift);
    const half = Math.floor(speech.length / 2);
    const toArray = (from: number, to: number) => Float64Array.from({ length: to - from }, (_, i) => speech[from + i]);
    const first = bestDelay(toArray(0, half), windowStart, cues, maxShift);
    const second = bestDelay(toArray(half, speech.length), windowStart + half * FRAME_SECONDS, cues, maxShift);

    const halvesAgree = Math.abs(first.delay - whole.delay) <= MAX_HALF_DISAGREEMENT_SECONDS
        && Math.abs(second.delay - whole.delay) <= MAX_HALF_DISAGREEMENT_SECONDS;
    return {
        delay: whole.delay,
        confidence: Math.round(whole.fit * 1000) / 1000,
        halves: [first.delay, second.delay],
        isConfident: halvesAgree && whole.fit >= MIN_FIT,
    };
};
