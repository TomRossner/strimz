import http from 'http';
import { randomBytes } from 'crypto';
import { pipeline } from 'stream';
import type { ChildProcess } from 'child_process';

/**
 * The only server other devices on the network can reach (the app's API listens on this computer
 * only). It serves the movie being cast, and nothing else: each cast gets a random address
 * (a token) standing for its movie, which stops working when the cast ends.
 */

/** A movie converted as it plays: a program (ffmpeg) writing it, started for each request */
export type ConvertedSource = {
    contentType: string;
    start: () => ChildProcess;
};

/** Token -> the app's own stream address of the movie on this computer, or its conversion */
const sources = new Map<string, string | ConvertedSource>();
/** The conversion running for each token: a new request for it replaces it (only one is watched) */
const running = new Map<string, ChildProcess>();
/** Token -> the movie's subtitles as WebVTT, made when the TV asks (for one of its tracks) */
const subtitleSources = new Map<string, (track: number) => string | null>();

let server: http.Server | null = null;
let listening: Promise<number> | null = null;

export const addSource = (source: string | ConvertedSource) => {
    const token = randomBytes(16).toString('hex');
    sources.set(token, source);
    return token;
};

export const setSubtitleSource = (token: string, source: (track: number) => string | null) => {
    subtitleSources.set(token, source);
};

export const removeSource = (token: string) => {
    sources.delete(token);
    subtitleSources.delete(token);
    running.get(token)?.kill('SIGKILL');
    running.delete(token);
};

const CORS_HEADERS = {
    // The TV's player is a web page: it needs these to read what it is sent (subtitles above all)
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

const handle = (req: http.IncomingMessage, res: http.ServerResponse) => {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, { ...CORS_HEADERS, 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS' });
        return res.end();
    }

    const subtitles = req.url?.match(/^\/cast\/([0-9a-f]{32})\/subtitles\/(\d{1,3})\.vtt(?:\?.*)?$/);
    if (subtitles) {
        const vtt = subtitleSources.get(subtitles[1])?.(Number(subtitles[2]));
        if (vtt === undefined || vtt === null || (req.method !== 'GET' && req.method !== 'HEAD')) {
            res.writeHead(404, CORS_HEADERS);
            return res.end();
        }
        res.writeHead(200, { ...CORS_HEADERS, 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : vtt);
    }

    const match = req.url?.match(/^\/cast\/([0-9a-f]{32})\/media(?:\?.*)?$/);
    const source = match ? sources.get(match[1]) : undefined;
    if (!source || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404, CORS_HEADERS);
        return res.end();
    }

    if (typeof source !== 'string') return serveConverted(match![1], source, req, res);

    // The TV's request is passed on to the app's own stream, as the player's would be: the torrent
    // fetches the pieces it asks for, and the file is closed when the TV lets go of it
    const headers: http.OutgoingHttpHeaders = {};
    if (req.headers.range) headers.range = req.headers.range;
    const upstream = http.request(source, { method: req.method, headers }, (answer) => {
        // The API's own CORS headers are for the app's pages: the TV gets these instead
        const passed = Object.fromEntries(Object.entries(answer.headers)
            .filter(([name]) => !name.startsWith('access-control-')));
        res.writeHead(answer.statusCode || 502, { ...passed, ...CORS_HEADERS });
        pipeline(answer, res, () => {});
    });
    upstream.on('error', (error) => {
        console.warn('[cast] The movie could not be read for the TV:', error.message);
        if (!res.headersSent) res.writeHead(502, CORS_HEADERS);
        res.end();
    });
    res.on('close', () => upstream.destroy());
    upstream.end();
};

/**
 * A converted movie has no known length and can't be read from the middle: every request gets it
 * from its start (the TV asks again to start elsewhere, under a new token). Asking for part of it
 * gets the whole of it, which the TV's player understands (it then doesn't try to seek in it).
 */
const serveConverted = (token: string, source: ConvertedSource, req: http.IncomingMessage, res: http.ServerResponse) => {
    const headers = { ...CORS_HEADERS, 'Content-Type': source.contentType, 'Cache-Control': 'no-store' };
    if (req.method === 'HEAD') {
        res.writeHead(200, headers);
        return res.end();
    }

    running.get(token)?.kill('SIGKILL');
    let ffmpeg: ChildProcess;
    try {
        ffmpeg = source.start();
    } catch (error) {
        console.warn('[cast] The movie could not be converted:', (error as Error).message);
        res.writeHead(500, CORS_HEADERS);
        return res.end();
    }
    running.set(token, ffmpeg);

    let errors = '';
    ffmpeg.stderr?.on('data', (chunk) => { errors += chunk.toString(); });
    ffmpeg.on('error', (error) => console.warn('[cast] ffmpeg failed to start:', error.message));
    ffmpeg.on('close', (code, signal) => {
        if (running.get(token) === ffmpeg) running.delete(token);
        if (signal !== 'SIGKILL' && code !== 0 && errors) {
            console.warn(`[cast] ffmpeg exited with ${code}:`, errors.trim().slice(-2000));
        }
    });

    res.writeHead(200, headers);
    if (ffmpeg.stdout) pipeline(ffmpeg.stdout, res, () => {});
    else res.end();
    // The TV let go (it stopped, or asks again from elsewhere): nothing more to convert
    res.on('close', () => {
        if (ffmpeg.exitCode === null) ffmpeg.kill('SIGKILL');
    });
};

/** Starts the server the first time a movie is cast. Resolves with its port. */
export const ensureCastServer = (): Promise<number> => {
    if (listening) return listening;

    const preferred = (parseInt(process.env.PORT as string) || 3003) + 100;
    listening = new Promise<number>((resolve, reject) => {
        const start = (port: number) => {
            server = http.createServer(handle);
            server.once('error', (error: NodeJS.ErrnoException) => {
                // Taken (another copy of the app?): any free port will do, the TV is told which
                if (error.code === 'EADDRINUSE' && port !== 0) return start(0);
                listening = null;
                reject(error);
            });
            // Every network of this computer: the TV is on one of them
            server.listen(port, '0.0.0.0', () => {
                const address = server?.address();
                resolve(typeof address === 'object' && address ? address.port : port);
            });
        };
        start(preferred);
    });
    return listening;
};
