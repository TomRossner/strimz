import http from 'http';
import { randomBytes } from 'crypto';
import { pipeline } from 'stream';

/**
 * The only server other devices on the network can reach (the app's API listens on this computer
 * only). It serves the movie being cast, and nothing else: each cast gets a random address
 * (a token) standing for its movie, which stops working when the cast ends.
 */

/** Token -> the app's own stream address of the movie, on this computer */
const sources = new Map<string, string>();

let server: http.Server | null = null;
let listening: Promise<number> | null = null;

export const addSource = (source: string) => {
    const token = randomBytes(16).toString('hex');
    sources.set(token, source);
    return token;
};

export const removeSource = (token: string) => {
    sources.delete(token);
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

    const match = req.url?.match(/^\/cast\/([0-9a-f]{32})\/media(?:\?.*)?$/);
    const source = match ? sources.get(match[1]) : undefined;
    if (!source || (req.method !== 'GET' && req.method !== 'HEAD')) {
        res.writeHead(404, CORS_HEADERS);
        return res.end();
    }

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
