import { Request, Response } from 'express';
import { findStreamStart, isTranscodeAvailable, probeMedia, startTranscode } from '../utils/transcode.js';
import { channelLayoutOf, detectSpeech, speedsFor, syncTiming } from '../utils/subsync.js';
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
const MAX_SYNC_CUES = 20000;
/**
 * Where a time is in the file is estimated from the average bitrate; busy scenes take more bytes
 * than quiet ones, so a stretch counts as downloaded only with this much more around it (a share
 * of the movie, and at least a minute).
 */
const SYNC_BYTE_MARGIN_SHARE = 0.03;
const SYNC_BYTE_MARGIN_MIN_SECONDS = 60;
/** How far back the stretch moves, at most, to stay in what the torrent has */
const SYNC_SLIDE_STEP_SECONDS = 30;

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

    console.log(`[subsync] ${layout} audio, ${probe.fps ?? 'unknown'} fps`);
    try {
        const outcome = await syncTiming(
            { starts, length, latestStart, cues, speeds, canRead: (start) => isDownloaded(start) },
            (start) => detectSpeech(source, start, length, audio, layout),
            () => isGone,
        );
        if (outcome.status === 'gone') return;
        if (outcome.status === 'failed') return res.status(422).json({ error: outcome.error, ...outcome.result });
        return res.status(200).json(outcome.timing);
    } catch (error) {
        console.error('[subsync] Failed:', error);
        return res.status(502).json({ error: 'The audio could not be read' });
    }
};
