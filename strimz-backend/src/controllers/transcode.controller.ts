import { Request, Response } from 'express';
import { findStreamStart, isTranscodeAvailable, probeMedia, startTranscode } from '../utils/transcode.js';
import { channelLayoutOf, confirmsTiming, detectSpeech, DRIFT_CHECK_TRUST, findDelay, findTiming, rateFromTwoStretches, speedsFor, SyncResult } from '../utils/subsync.js';
import { videoOnDisk } from './stream.controller.js';

/**
 * The video to read must be one this server streams (a torrent or a downloaded file), never
 * another address or a file path: ffmpeg would read whatever it is given.
 * Returns the address for ffmpeg, and a key that stays the same between sessions.
 */
const ownStreamUrl = (value: unknown) => {
    if (typeof value !== 'string' || !value) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const port = String(process.env.PORT || 3003);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== port) return null;
    if (!url.pathname.startsWith('/api/stream/')) return null;
    if (/^\/api\/stream\/(transcode|probe)\b/.test(url.pathname)) return null;

    url.hostname = '127.0.0.1';
    const key = new URL(url);
    key.searchParams.delete('sid');
    return { src: url.toString(), key: key.toString() };
};

/** GET /api/stream/probe?src=<stream url>: the video's length and audio, and whether it needs converting */
export const probeStream = async (req: Request, res: Response) => {
    const stream = ownStreamUrl(req.query.src);
    if (!stream) return res.status(400).json({ error: 'Invalid source' });
    if (!isTranscodeAvailable()) return res.status(200).json({ needsTranscode: false, available: false });

    try {
        const probe = await probeMedia(stream.src, stream.key);
        return res.status(200).json({ ...probe, available: true });
    } catch (error) {
        console.error('[probe] Failed to read the video:', error);
        return res.status(502).json({ error: 'The video could not be read' });
    }
};

/**
 * GET /api/stream/transcode/start?src=<stream url>&at=<seconds>: { offset }, the movie time of
 * the converted stream's time 0 when it is asked to start at `at`. The player adds it to its
 * clock. The stream starts on the keyframe before `at`: its time 0 is that frame, unless the
 * frame is exactly at `at` (then nothing is shifted, and time 0 is `at`).
 */
export const transcodeStart = async (req: Request, res: Response) => {
    const stream = ownStreamUrl(req.query.src);
    if (!stream) return res.status(400).json({ error: 'Invalid source' });
    if (!isTranscodeAvailable()) return res.status(501).json({ error: 'Audio conversion is not available' });

    const at = Math.max(0, Number(req.query.at) || 0);
    if (at === 0) return res.status(200).json({ offset: 0 });

    try {
        const probe = await probeMedia(stream.src, stream.key);
        const keyframe = await findStreamStart(stream.src, at);
        return res.status(200).json({ offset: Math.max(0, Math.min(at, keyframe - probe.startTime)) });
    } catch (error) {
        console.error('[transcode] Failed to find where the video starts:', error);
        return res.status(502).json({ error: 'The video could not be read' });
    }
};

/**
 * GET /api/stream/transcode?src=<stream url>&start=<seconds>&audio=<index>
 * The video with its audio converted to AAC, from the given time. Not seekable: the player asks
 * again with a new start to jump elsewhere.
 */
export const transcodeStream = async (req: Request, res: Response) => {
    const stream = ownStreamUrl(req.query.src);
    if (!stream) return res.status(400).json({ error: 'Invalid source' });
    if (!isTranscodeAvailable()) return res.status(501).json({ error: 'Audio conversion is not available' });

    const start = Math.max(0, Number(req.query.start) || 0);

    let probe;
    try {
        probe = await probeMedia(stream.src, stream.key);
    } catch (error) {
        console.error('[transcode] Failed to read the video:', error);
        return res.status(502).json({ error: 'The video could not be read' });
    }

    const requested = Number(req.query.audio);
    const audio = Number.isInteger(requested) && requested >= 0 && requested < probe.audio.length
        ? requested
        : (probe.defaultAudio ?? 0);

    // The player may already have left while the video was being read
    if (req.destroyed) return;

    const ffmpeg = startTranscode({ src: stream.src, start, audio });
    let sentData = false;
    let errors = '';

    const stop = () => {
        if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
    };
    // Leaving, or jumping elsewhere (a new request), ends this one
    req.on('close', stop);
    res.on('close', stop);

    ffmpeg.stderr.on('data', (chunk) => { errors += chunk.toString(); });
    ffmpeg.on('error', (error) => {
        console.error('[transcode] ffmpeg failed to start:', error);
        if (!res.headersSent) res.status(500).json({ error: 'Audio conversion failed' });
    });

    ffmpeg.stdout.once('data', () => {
        sentData = true;
        res.writeHead(200, {
            'Content-Type': 'video/x-matroska',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*',
        });
    });
    ffmpeg.stdout.pipe(res);

    ffmpeg.on('close', (code, signal) => {
        if (signal !== 'SIGKILL' && code !== 0 && errors) {
            console.error(`[transcode] ffmpeg exited with ${code}:`, errors.trim().slice(-2000));
        }
        if (!sentData && !res.headersSent) res.status(500).json({ error: 'Audio conversion failed' });
    });
};

/** How much of the movie is listened to: enough dialogue for a clear match, read in seconds */
const SYNC_WINDOW_SECONDS = 600;
/** The delays tried: subtitles from a release with a longer or shorter intro can be minutes off */
const SYNC_MAX_SHIFT_SECONDS = 300;
const MAX_SYNC_CUES = 20000;
/** How far the second stretch, checking for drift, is from the first */
const SYNC_DRIFT_DISTANCE_SECONDS = 1800;
/** How far from the first stretch's delay the second one is searched (0.25% drift over that distance) */
const SYNC_DRIFT_SEARCH_SECONDS = 5;
/** Two stretches whose delays are this close (and that each fit this well) confirm each other */
const SYNC_AGREE_SECONDS = 1.5;
const SYNC_AGREE_MIN_FIT = 0.15;
/**
 * Where a time is in the file is estimated from the average bitrate; busy scenes take more bytes
 * than quiet ones, so a stretch counts as downloaded only with this much more around it (a share
 * of the movie, and at least a minute).
 */
const SYNC_BYTE_MARGIN_SHARE = 0.03;
const SYNC_BYTE_MARGIN_MIN_SECONDS = 60;
/** How far back the stretch moves, at most, to stay in what the torrent has */
const SYNC_SLIDE_STEP_SECONDS = 30;

/**
 * POST /api/stream/subsync { src, at, cues: [[start, end], ...] }: { delay, rate, confidence } to
 * line the subtitles up with the movie (subtitle time = movie time * rate + delay), from the speech heard around `at` (mostly before it: the part
 * a torrent already has). 422 when no delay clearly fits.
 */
export const syncSubtitles = async (req: Request, res: Response) => {
    const stream = ownStreamUrl(req.body?.src);
    if (!stream) return res.status(400).json({ error: 'Invalid source' });
    if (!isTranscodeAvailable()) return res.status(501).json({ error: 'Syncing is not available' });

    const rawCues: unknown = req.body?.cues;
    if (!Array.isArray(rawCues) || rawCues.length > MAX_SYNC_CUES) return res.status(400).json({ error: 'Invalid cues' });
    const cues = rawCues
        .filter((cue): cue is [number, number] => Array.isArray(cue) && Number.isFinite(cue[0]) && Number.isFinite(cue[1]) && cue[1] > cue[0])
        .map(([start, end]) => ({ start, end }));

    let probe;
    try {
        probe = await probeMedia(stream.src, stream.key);
    } catch (error) {
        console.error('[subsync] Failed to read the video:', error);
        return res.status(502).json({ error: 'The video could not be read' });
    }
    if (probe.defaultAudio === null) return res.status(422).json({ error: 'The video has no sound' });

    const audio = probe.defaultAudio;
    const layout = channelLayoutOf(probe.audio[audio]?.channels);
    const length = probe.duration > 0 ? Math.min(SYNC_WINDOW_SECONDS, probe.duration) : SYNC_WINDOW_SECONDS;
    const latestStart = probe.duration > 0 ? probe.duration - length : Infinity;
    const at = Math.max(0, Number(req.body?.at) || 0);

    // A torrent's movie is read from its file on disk: through the torrent's stream, ten minutes
    // of a 4K movie (half a gigabyte) took two minutes, and a part not downloaded yet made it
    // wait for those pieces until it timed out. Only stretches the torrent has are read.
    const disk = videoOnDisk(stream.src);
    const source = disk?.path ?? stream.src;
    const isDownloaded = (start: number, seconds = length) => {
        if (!disk) return true;
        if (!(probe.duration > 0)) return disk.has(0, disk.length - 1);
        const bytesPerSecond = disk.length / probe.duration;
        const margin = Math.max(SYNC_BYTE_MARGIN_MIN_SECONDS, probe.duration * SYNC_BYTE_MARGIN_SHARE);
        // The file's start too: its header says how to read the rest
        return disk.has(0, 1024 * 1024)
            && disk.has((start - margin) * bytesPerSecond, (start + seconds + margin) * bytesPerSecond);
    };

    // The stretch listened to ends a minute and a half after where the user is, or earlier if the
    // torrent doesn't have that yet. When it isn't conclusive, the one before it and the one after
    // it are tried.
    let firstStart = Math.max(0, Math.min(at + 90 - length, latestStart));
    for (let earlier = firstStart; earlier >= Math.max(0, firstStart - length); earlier -= SYNC_SLIDE_STEP_SECONDS) {
        if (isDownloaded(earlier)) {
            firstStart = earlier;
            break;
        }
    }
    const starts = [firstStart, firstStart - length, firstStart + length]
        .filter((start, i) => (i === 0 || (start >= 0 && start <= latestStart)) && isDownloaded(start));
    if (disk) console.log(`[subsync] reading from disk; stretches downloaded: ${starts.map((start) => start.toFixed(0)).join(', ') || 'none'}`);
    // The speeds subtitles can run at against this movie's frame rate
    const speeds = speedsFor(probe.fps);

    // The player gone (left, or another sync): no need to listen further. (Not req.destroyed:
    // that is already true once the body has been read.)
    let isGone = false;
    res.on('close', () => {
        if (!res.writableFinished) isGone = true;
    });

    // Lines that could meet a stretch with any of the timings tried (PAL speeds included)
    const cuesNear = (start: number) => cues.filter((cue) => cue.end > start * 0.95 - SYNC_MAX_SHIFT_SECONDS
        && cue.start < (start + length) * 1.05 + SYNC_MAX_SHIFT_SECONDS);

    /**
     * Whether a speed change found on the stretch at `start` also fits a stretch elsewhere (half
     * an hour away if the movie is long enough, else the next one): true or false, or null when
     * there is no other stretch with enough lines to tell.
     */
    const confirmSpeedChange = async (start: number, timing: SyncResult): Promise<boolean | null> => {
        const others = [start - SYNC_DRIFT_DISTANCE_SECONDS, start + SYNC_DRIFT_DISTANCE_SECONDS, start + length, start - length]
            .filter((other) => other >= 0 && other <= latestStart && cuesNear(other).length >= 15 && isDownloaded(other));
        const other = others[0];
        if (other === undefined) return null;
        try {
            const speech = await detectSpeech(source, other, length, audio, layout);
            if (speech.length < 60 * 100) return null;
            const check = confirmsTiming(speech, other, cuesNear(other), timing);
            console.log(`[subsync] speed check ${other.toFixed(0)}s: ${check.isConfirmed ? 'confirmed' : 'rejected'} (off by ${check.delay}s, fit ${check.confidence})`);
            return check.isConfirmed;
        } catch (error) {
            console.warn('[subsync] Speed check failed:', error);
            return null;
        }
    };

    let lastResult: SyncResult | null = null;
    // Nothing near the user downloaded yet: said right away, instead of waiting for it
    let lastError = starts.length ? 'Too few subtitle lines around here' : 'Not enough of the movie could be heard yet';
    try {
        let found: { start: number; result: SyncResult } | null = null;
        const tried: { start: number; result: SyncResult }[] = [];
        for (const start of starts) {
            const nearby = cuesNear(start);
            if (nearby.length < 15) continue;

            let speech: Uint8Array;
            try {
                speech = await detectSpeech(source, start, length, audio, layout);
            } catch (error) {
                // One stretch that can't be read (a hole the estimate missed) leaves the others
                console.warn(`[subsync] Couldn't read ${start.toFixed(0)}s+${length}s:`, error);
                lastError = 'Not enough of the movie could be heard yet';
                continue;
            }
            if (isGone) return;
            if (speech.length < 60 * 100) {
                lastError = 'Not enough of the movie could be heard yet';
                continue;
            }

            const result = findTiming(speech, start, nearby, SYNC_MAX_SHIFT_SECONDS, speeds.fast);
            console.log(`[subsync] ${layout} ${start.toFixed(0)}s+${length}s: delay ${result.delay}s, rate ${result.rate}, fit ${result.confidence}, halves ${result.halves.join(' / ')}`);
            if (result.isConfident && result.rate !== 1) {
                // Subtitles timed for another speed drift by seconds a minute: that timing must
                // fit another part of the movie too, or it was a chance match on this stretch
                const confirmed = await confirmSpeedChange(start, result);
                if (isGone) return;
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
            // agreeing (a stretch with little clear dialogue in one half fails that). The one
            // nearest to the user is kept.
            const agreeing = tried.find(({ result: other }) => other.rate === result.rate
                && Math.abs(other.delay - result.delay) <= SYNC_AGREE_SECONDS
                && other.confidence >= SYNC_AGREE_MIN_FIT
                && result.confidence >= SYNC_AGREE_MIN_FIT);
            if (agreeing) {
                console.log(`[subsync] stretches ${agreeing.start.toFixed(0)}s and ${start.toFixed(0)}s agree`);
                found = { start: agreeing.start, result: { ...agreeing.result, isConfident: true } };
                break;
            }
            tried.push({ start, result });
            lastResult = result;
            lastError = 'No delay clearly fits';
        }
        if (!found) return res.status(422).json({ error: lastError, ...lastResult });

        // Subtitles a little faster or slower than the movie (23.976 against 24 fps: a second
        // every 15 minutes) fit one stretch with a single delay and drift off elsewhere. A
        // stretch half an hour away (earlier: a torrent has it) tells: its delay differs.
        const { start, result } = found;
        if (result.rate === 1) {
            const candidates = [start - SYNC_DRIFT_DISTANCE_SECONDS, start + SYNC_DRIFT_DISTANCE_SECONDS]
                .filter((otherStart) => otherStart >= 0 && otherStart <= latestStart && isDownloaded(otherStart));
            for (const otherStart of candidates) {
                // Only near the delay found here: drift moves it by seconds at most, and a narrow
                // search leaves no room for a chance match minutes away
                const otherCues = cuesNear(otherStart).map((cue) => ({ start: cue.start - result.delay, end: cue.end - result.delay }));
                if (otherCues.length < 15) continue;
                try {
                    const speech = await detectSpeech(source, otherStart, length, audio, layout);
                    if (isGone) return;
                    const near = findDelay(speech, otherStart, otherCues, SYNC_DRIFT_SEARCH_SECONDS, DRIFT_CHECK_TRUST);
                    const otherDelay = near.delay + result.delay;
                    const timing = near.isConfident
                        ? rateFromTwoStretches(
                            { at: start + length / 2, delay: result.delay },
                            { at: otherStart + length / 2, delay: otherDelay },
                            speeds.all,
                        )
                        : null;
                    console.log(`[subsync] drift check ${otherStart.toFixed(0)}s: delay ${otherDelay.toFixed(2)}s (${near.isConfident ? 'trusted' : 'not trusted'}, fit ${near.confidence}, halves ${near.halves.map((h) => (h + result.delay).toFixed(2)).join(' / ')}) => rate ${timing?.rate ?? '-'}`);
                    if (!near.isConfident) continue;
                    if (timing && timing.rate !== 1) return res.status(200).json({ ...result, ...timing });
                    break;
                } catch (error) {
                    // Not knowing about drift still leaves the delay found here
                    console.warn('[subsync] Drift check failed:', error);
                }
            }
        }
        return res.status(200).json(result);
    } catch (error) {
        console.error('[subsync] Failed:', error);
        return res.status(502).json({ error: 'The audio could not be read' });
    }
};
