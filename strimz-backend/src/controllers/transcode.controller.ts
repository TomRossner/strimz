import { Request, Response } from 'express';
import { findStreamStart, isTranscodeAvailable, probeMedia, startTranscode } from '../utils/transcode.js';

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
