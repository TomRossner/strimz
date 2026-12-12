import { Request, Response } from "express";
import WebTorrent from "webtorrent";
import { VideoExtensions } from "../utils/constants.js";
import { addTrackersToMagnet, encodeMovieNameToMagnet } from "../utils/magnet.js";
import path from "path";
import fs from "fs";
import { ioServer } from "../index.js";
import createDir from "../utils/createDirectory.js";
import deleteDirectory from "../utils/deleteDirectory.js";
import { extractImdbCodeFromText } from "../utils/extractImdbCode.js";
import { yts } from "../yts/yts.js";
import { EventEmitter } from "events";
import { pipeline, Readable } from "stream";
import {
    METADATA_TIMEOUT_MS,
    TORRENT_NOT_FOUND_MESSAGE,
    TORRENT_TIMEOUT_MESSAGE,
    TorrentFailureReason,
    TorrentStatus,
    watchTorrentStatus,
} from "../utils/torrentStatus.js";

export let client: WebTorrent.Instance | null = null;
export const activeTorrents: Map<string, WebTorrent.Torrent> = new Map();
export const addingTorrents: Map<string, Promise<WebTorrent.Torrent>> = new Map();
export const stoppedTorrents = new Set<string>();

/**
 * Torrents added to the client that are still waiting for their details (looking for peers).
 * They aren't downloading yet, so they aren't in activeTorrents: kept here so the app can
 * list them and cancel them. A dead torrent can stay here until it is cancelled.
 */
type PendingTorrent = {
    hash: string;
    title: string;
    slug: string;
    status: TorrentStatus;
    startedAt: number;
    cancel: () => void;
};
export const pendingTorrents: Map<string, PendingTorrent> = new Map();

/** Tracks a torrent that is waiting for its details. Returns updaters for its status and its removal. */
const trackPending = (hash: string, title: string, slug: string, cancel: () => void) => {
    const entry: PendingTorrent = { hash, title, slug, status: { stage: 'starting' }, startedAt: Date.now(), cancel };
    pendingTorrents.set(hash, entry);
    return {
        update: (status: TorrentStatus) => { entry.status = status; },
        // Only removes this entry, not a newer attempt at the same torrent
        remove: () => { if (pendingTorrents.get(hash) === entry) pendingTorrents.delete(hash); },
    };
};

let maxConcurrentDownloads = 2;
let maxDownloadBps = -1;
let maxUploadBps = -1;
let maxConnections = 55;

const isUserPaused = (torrent: WebTorrent.Torrent) => Boolean((torrent as WebTorrent.Torrent & { __userPaused?: boolean }).__userPaused);
const isSeedStopped = (torrent: WebTorrent.Torrent) => Boolean((torrent as WebTorrent.Torrent & { __seedStopped?: boolean }).__seedStopped);

const applyClientLimits = () => {
    if (!client) return;
    const webtorrent = client as WebTorrent.Instance & {
        throttleDownload?: (rate: number) => void;
        throttleUpload?: (rate: number) => void;
        maxConns?: number;
    };
    webtorrent.throttleDownload?.(maxDownloadBps);
    webtorrent.throttleUpload?.(maxUploadBps);
    if (maxConnections > 0) webtorrent.maxConns = maxConnections;
};

/**
 * Sends a torrent's state to the app now. Progress goes out as data arrives, and a paused or
 * queued torrent gets none: without this the app would never hear that it paused.
 */
const emitTorrentState = (torrent: WebTorrent.Torrent) => {
    (torrent as WebTorrent.Torrent & { __emitProgress?: () => void }).__emitProgress?.();
};

const pauseOtherTorrents = (currentHash: string) => {
    activeTorrents.forEach((torrent) => {
        const marked = torrent as WebTorrent.Torrent & { __addedAt?: number };
        if (!marked.__addedAt) marked.__addedAt = Date.now();
    });

    const ranked: string[] = [];
    const seen = new Set<string>();
    const current = currentHash ? activeTorrents.get(currentHash) : undefined;

    if (current && !current.done && !isSeedStopped(current)) {
        ranked.push(currentHash);
        seen.add(currentHash);
    }

    const canAutoManage = (hash: string, torrent: WebTorrent.Torrent) => {
        if (torrent.done || isSeedStopped(torrent) || isUserPaused(torrent)) return false;
        const queued = Boolean((torrent as WebTorrent.Torrent & { __queued?: boolean }).__queued);
        if (stoppedTorrents.has(hash) && torrent.paused && !queued) return false;
        return true;
    };

    const rest = [...activeTorrents.entries()]
        .filter(([hash, torrent]) => hash !== currentHash && canAutoManage(hash, torrent))
        .sort((a, b) => {
            const aQueued = (a[1] as WebTorrent.Torrent & { __queued?: boolean }).__queued ? 1 : 0;
            const bQueued = (b[1] as WebTorrent.Torrent & { __queued?: boolean }).__queued ? 1 : 0;
            if (aQueued !== bQueued) return aQueued - bQueued;
            const aAdded = (a[1] as WebTorrent.Torrent & { __addedAt?: number }).__addedAt || 0;
            const bAdded = (b[1] as WebTorrent.Torrent & { __addedAt?: number }).__addedAt || 0;
            return bAdded - aAdded;
        });

    for (const [hash] of rest) {
        if (!seen.has(hash)) {
            ranked.push(hash);
            seen.add(hash);
        }
    }

    const keep = new Set(ranked.slice(0, Math.max(1, maxConcurrentDownloads)));

    activeTorrents.forEach((torrent, hash) => {
        if (torrent.done || isSeedStopped(torrent)) return;
        if (hash !== currentHash && !canAutoManage(hash, torrent) && !keep.has(hash)) return;

        const marked = torrent as WebTorrent.Torrent & { __queued?: boolean };
        if (keep.has(hash)) {
            const wasQueued = marked.__queued;
            stoppedTorrents.delete(hash);
            marked.__queued = false;
            if (torrent.paused) torrent.resume();
            if (wasQueued) emitTorrentState(torrent);
            return;
        }

        const wasQueued = marked.__queued;
        marked.__queued = true;
        stoppedTorrents.add(hash);
        if (!torrent.paused) torrent.pause();
        if (!wasQueued) emitTorrentState(torrent);
    });
};

const resumeQueuedTorrents = () => {
    const activeCount = [...activeTorrents.values()].filter((torrent) => (
        !torrent.done && !torrent.paused && !isUserPaused(torrent) && !isSeedStopped(torrent)
    )).length;
    let room = maxConcurrentDownloads - activeCount;
    if (room <= 0) return;

    const queued = [...activeTorrents.entries()]
        .filter(([, torrent]) => (
            Boolean((torrent as WebTorrent.Torrent & { __queued?: boolean }).__queued)
            && !torrent.done
            && !isUserPaused(torrent)
            && !isSeedStopped(torrent)
        ))
        .sort((a, b) => ((a[1] as WebTorrent.Torrent & { __addedAt?: number }).__addedAt || 0) - ((b[1] as WebTorrent.Torrent & { __addedAt?: number }).__addedAt || 0));

    for (const [hash, torrent] of queued) {
        if (room <= 0) break;
        stoppedTorrents.delete(hash);
        (torrent as WebTorrent.Torrent & { __queued?: boolean }).__queued = false;
        torrent.resume();
        emitTorrentState(torrent);
        room -= 1;
    }
};

// New flow

export const handleNewTorrent = async (req: Request, res: Response) => {
    try {
        req.on('error', (err) => {
            console.error(err);
        });

        if (!req.query.hash || !req.query.dir || !req.query.title || !req.query.sid || !req.params.slug) {
            res.sendStatus(400);
            return;
        }

        // Keys are lowercase: an uppercase hash in the URL must still find the torrent being added
        const torrentExists: boolean = addingTorrents.has(req.query.hash.toString().toLowerCase());
        if (torrentExists) {
            res.sendStatus(200);
            return;
        }

        const hash: string = req.query.hash.toString().toLowerCase();
        const dir: string = path.resolve(req.query.dir.toString());
        const magnetLink: string | null = addTrackersToMagnet(encodeMovieNameToMagnet(hash, req.query.title.toString()));

        await createDir(dir);

        let existingTorrent = activeTorrents.get(hash);
        if (!existingTorrent && client) {
            // Already in the WebTorrent client without being tracked (restored, or left there by
            // an earlier attempt): adding it again would wait on a torrent that never announces
            // itself, so the app stayed on the loading screen until another call tracked it.
            const inClient = client.torrents.find(tor => tor.infoHash.toLowerCase() === hash);
            if (inClient?.ready) {
                activeTorrents.set(hash, inClient);
                existingTorrent = inClient;
            } else if (inClient) {
                // Half-added (its details never arrived): start it over
                const stale = pendingTorrents.get(hash);
                await new Promise<void>((resolve) => inClient.destroy({}, () => resolve()));
                // Its torrent is gone: this only stops watching it
                stale?.cancel();
            }
        }
        if (existingTorrent) {
            const videoFile = existingTorrent.files.find(file =>
                file.name.endsWith('.mp4') || file.name.endsWith('.mkv')
            );

            if (videoFile) {
                videoFile.select();
            }

            attachProgressEvents(existingTorrent,req.params.slug.toString(), hash, req.query.sid.toString(), dir);

            const targetSocket = ioServer.sockets.sockets.get(req.query.sid.toString());
            if (targetSocket) {
                targetSocket.emit('newDownload', {
                    hash,
                    name: existingTorrent.name,
                    title: req.query.title.toString(),
                    slug: req.params.slug,
                });
            }

            res.sendStatus(200);
            return;
        }

        const torrent = addToClient(
            hash, 
            req.query.title.toString(),
            magnetLink,
            dir,
            req.query.sid.toString(),
            req.params.slug.toString(),
            client as WebTorrent.Instance,
            req,
            res
        );

        addingTorrents.set(hash, torrent);
        torrent
            .catch((error) => console.error(error instanceof Error ? error.message : error))
            .finally(() => addingTorrents.delete(hash));
        
        res.sendStatus(200);
    } catch (error) {
        console.error(error);
        res.sendStatus(500);
    }
}

const addToClient = async (
    hash: string,
    title: string,
    magnetLink: string,
    dir: string,
    sid: string,
    slug: string,
    client: WebTorrent.Instance,
    req: Request,
    res: Response
) => {
    if (!client) createClient();

    const torrent = client.torrents.find(tor => tor.infoHash.toLowerCase() === hash);
    if (torrent) {
        console.log('Torrent already in client');
        return new Promise<WebTorrent.Torrent>((resolve, reject) => resolve(torrent));
    }

    return new Promise<WebTorrent.Torrent>((resolve, reject) => {
        // Ready, failed or timed out: whichever comes first wins
        let settled = false;
        let added: WebTorrent.Torrent | undefined;
        let status: ReturnType<typeof watchTorrentStatus> | null = null;

        const fail = (reason: TorrentFailureReason, message: string, error: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(metadataTimer);
            status?.stop();
            pending.remove();
            added?.destroy();
            activeTorrents.delete(hash);
            // The app asked for the cancel itself: nothing to tell it
            if (reason !== 'cancelled') {
                ioServer.sockets.sockets.get(sid)?.emit('torrentError', { hash, reason, message });
            }
            reject(error);
        };

        const pending = trackPending(hash, title, slug, () => (
            fail('cancelled', 'The download was cancelled.', new Error('Torrent cancelled'))
        ));

        const reportStatus = (update: TorrentStatus) => {
            pending.update(update);
            ioServer.sockets.sockets.get(sid)?.emit('torrentStatus', { hash, ...update });
        };

        reportStatus({ stage: 'starting' });

        // Only until the torrent's details arrive: checking the files of a resumed download
        // afterwards can take a while and doesn't mean the torrent is dead
        const metadataTimer = setTimeout(() => {
            const notFound = !status?.peersSeen();
            fail(
                notFound ? 'not-found' : 'timeout',
                notFound ? TORRENT_NOT_FOUND_MESSAGE : TORRENT_TIMEOUT_MESSAGE,
                new Error('Torrent metadata timed out')
            );
        }, METADATA_TIMEOUT_MS);

        added = client.add(magnetLink, { path: dir }, (torrent) => {
            if (settled) {
                torrent.destroy();
                return;
            }
            settled = true;
            clearTimeout(metadataTimer);
            status?.stop();
            pending.remove();

            torrent.on("error", (torrentErr) => {
                console.error("Torrent Error:", torrentErr);
                torrent.destroy();
                activeTorrents.delete(hash);
                reject(torrentErr);
            });
            const videoFile = getVideoFile(torrent);

            if (!videoFile) {
                torrent.destroy();
                const targetSocket = ioServer.sockets.sockets.get(sid);
                targetSocket?.emit('torrentError', {
                    hash,
                    reason: 'no-video' satisfies TorrentFailureReason,
                    message: 'This torrent has no playable video file. Go back and try another source.',
                });
                reject(new Error('Video file not found'));
                return;
            }

            activeTorrents.set(hash, torrent);
            attachProgressEvents(torrent, slug, hash, sid, dir);
            console.table(activeTorrents);

            const PRELOAD_BYTES = 5 * 1024 * 1024; // First 5MB
            videoFile!.select();

            const checkInterval = setInterval(() => {
                if (videoFile!.downloaded >= PRELOAD_BYTES) {
                    clearInterval(checkInterval);
                    resolve(torrent);
                    return;
                }
            }, 500);

            const targetSocket = ioServer.sockets.sockets.get(sid as string);

            reportStatus({ stage: 'ready', name: torrent.name, peers: torrent.numPeers });

            if (targetSocket && activeTorrents.has(hash)) {
                targetSocket.emit('newDownload', {
                    hash,
                    name: torrent.name,
                    title,
                    slug,
                });
            }

            resolve(activeTorrents.get(hash) as WebTorrent.Torrent);
        });

        status = watchTorrentStatus(added, reportStatus);
        (added as unknown as EventEmitter).once('metadata', () => clearTimeout(metadataTimer));
        // Errors before the torrent is ready (afterwards, the handler set up above takes them)
        (added as unknown as EventEmitter).once('error', (err: Error | string) => {
            const message = typeof err === 'string' ? err : err.message;
            fail('error', `This torrent couldn't be loaded (${message}). Go back and try another source.`, err instanceof Error ? err : new Error(message));
        });
    });
}

export const handleNewStream = async (req: Request, res: Response) => {
    try {
        if (!req.query.hash || !req.query.sid || !req.params.slug || req.params.slug === 'undefined' || !req.query.dir) {
            res.sendStatus(400);
            return;
        }

        const hash = req.query.hash.toString().toLowerCase();
        const slug = req.params.slug.toString().toLowerCase();
        const sid = req.query.sid.toString().toLowerCase();
        const torrentInClient = await waitForTorrent(hash);

        if (!torrentInClient) {
            return res.status(404).json({ error: "Stream not ready" });
        }
        
        if (stoppedTorrents.has(hash)) {
            return res.status(410).json({ error: "Stream stopped" });
        }
        
        pauseOtherTorrents(hash);

        const dir = req.query.dir.toString();

        if (torrentInClient.done) {
            const targetSocket = ioServer.sockets.sockets.get(sid);

            if (targetSocket && activeTorrents.has(hash)) {
                targetSocket.emit("downloadProgress", {
                    hash: torrentInClient.infoHash.toLowerCase(),
                    slug,
                    progress: torrentInClient.progress,
                    speed: torrentInClient.downloadSpeed,
                    peers: torrentInClient.numPeers,
                    downloaded: torrentInClient.downloaded,
                    length: torrentInClient.length,
                    done: torrentInClient.done,
                    fileName: torrentInClient.name,
                    timeRemaining: torrentInClient.timeRemaining,
                    paused: torrentInClient.paused,
                    url: createStreamUrl(slug, hash, sid, dir),
                });
            }

            return streamFromDisk(req, res, dir as string, torrentInClient);
        } else {
            return startStream(req, res, torrentInClient);   
        }
    } catch (error) {
        console.error("General error:", error);
        if (!res.headersSent) {
            res.status(500).send({ error: "Internal server error. Please restart the app and try again." });
        }
    }
}

const startStream = (req: Request, res: Response, torrent: WebTorrent.Torrent) => {
    try {
        const hash = torrent.infoHash.toLowerCase();

        if (torrent.paused || stoppedTorrents.has(hash)) {
            console.log('Stream blocked - torrent paused:', hash);
            return res.status(409).end();
        }

        const videoFile = getVideoFile(torrent, typeof req.query.file === "string" ? req.query.file : undefined);
        
        if (!videoFile) {
            console.error("No suitable video file found in torrent. Please try again using a different torrent.");
            return res.status(404).json({ error: "File not found. Please try again using with a different torrent." });
        }
        
        // The file stays selected when a request closes: the player opens and drops several (the
        // preload's, then its own range requests), and a movie paused under Popcorn Catch makes
        // none, so the download would stop while it waits. Pausing or stopping deselects it.
        req.on('close', () => {
            res.end();
        });

        if (stoppedTorrents.has(hash) || torrent.paused) {
            return res.status(409).json({ error: "Torrent is paused" });
        }

        videoFile.select();

        if (!torrent.paused) {
            torrent.resume();
        }

        const range = req.headers.range;
        const fileSize = videoFile.length;

        if (range) {
            // Stream range
            streamWithRange(videoFile, fileSize, range, res);
        } else {
            // Init stream
            initStream(videoFile, fileSize, res);
        }
    } catch (err) {
        console.error(err);
        if (!res.headersSent) {
            res.status(500).json({ error: "Stream failed. Please try again with a different torrent." });
        }
    }
}

// Utils

export const createNewClient = async (req: Request, res: Response) => {
    try {
        
        const checkInterval = setInterval(() => {
            if (client) {
                clearInterval(checkInterval);
                res.sendStatus(200);
                return;
            }

            createClient();
        }, 500);
    } catch (error) {
        console.error(error);
        res.sendStatus(500);
    }
}

export const createClient = () => {
    if (!client) {
        client = new WebTorrent();
        client.on('error', (err) => {
            console.error(err);
            client!.destroy();
            client = null;
        });
        applyClientLimits();

        console.log('Client created')
    }
}

export const updateClientLimits = (req: Request, res: Response) => {
    const body = req.body ?? {};
    const concurrent = Number(body.maxConcurrentDownloads);
    const downloadKbps = Number(body.maxDownloadKbps);
    const uploadKbps = Number(body.maxUploadKbps);
    const connections = Number(body.maxConnections);

    if (Number.isFinite(concurrent) && concurrent > 0) maxConcurrentDownloads = Math.min(concurrent, 10);
    maxDownloadBps = Number.isFinite(downloadKbps) && downloadKbps > 0 ? downloadKbps * 1024 : -1;
    maxUploadBps = Number.isFinite(uploadKbps) && uploadKbps > 0 ? uploadKbps * 1024 : -1;
    if (Number.isFinite(connections) && connections > 0) maxConnections = connections;

    applyClientLimits();
    pauseOtherTorrents('');
    return res.sendStatus(200);
};

/**
 * Sends a stream as the response, and stops it when the response ends early: the player drops its
 * request on every seek, and on leaving. Piped, the stream stayed open, and with it the file: on
 * Windows a file still open can't be deleted (it stays, "delete pending", and can't be opened again).
 */
const sendStream = (stream: Readable, res: Response) => {
    pipeline(stream, res, () => {});
};

const streamWithRange = (videoFile: WebTorrent.TorrentFile, fileSize: number, range: string, res: Response) => {
    const parts = range.replace(/bytes=/, "").split("-");
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : fileSize - 1;
    const chunkSize = (end - start) + 1;

    const mime = videoFile.name.endsWith(VideoExtensions.MKV) ? 'video/x-matroska' : 'video/mp4';

    res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${fileSize}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": mime,
        "Access-Control-Allow-Origin": "*",
    });

    const stream = videoFile.createReadStream({ start, end });
    
    stream.on("error", (err) => {
        if (stream.readable) {
            stream.resume();
            return;
        }
        console.error("Stream error:", err);
    });

    if (!stream) {
        console.error("Failed to create stream");
        return res.status(500).json({ error: "Stream failed. Please try again with a different torrent." });
    }

    // Errors it can recover from are handled above: piped, and stopped when the response ends early
    stream.pipe(res);
    res.on("close", () => (stream as unknown as Readable).destroy());
}

const initStream = (videoFile: WebTorrent.TorrentFile, fileSize: number, res: Response) => {
    res.writeHead(206, {
        "Content-Length": fileSize,
        "Content-Type": "video/mp4",
        "Access-Control-Allow-Origin": "*",
    });

    const stream = videoFile.createReadStream();
    
    stream.on("error", (err) => {
        if (stream.readable) {
            console.log("Got stream error but stream is still readable, resuming...");
            stream.resume();
            return;
        }
        console.error("Stream error:", err);
    });

    if (!stream) {
        console.error("Failed to create stream");
        return res.status(500).json({ error: "Stream failed. Please try again with a different torrent." });
    }

    // Errors it can recover from are handled above: piped, and stopped when the response ends early
    stream.pipe(res);
    res.on("close", () => (stream as unknown as Readable).destroy());
}

const waitForTorrent = async (hash: string, timeout = 5000) => {
    const start = Date.now();

    while (!activeTorrents.has(hash)) {
        if (Date.now() - start > timeout) return null;
        await new Promise(r => setTimeout(r, 100));
    }

    return activeTorrents.get(hash)!;
}

const attachProgressEvents = (
    torrent: WebTorrent.Torrent,
    slug: string,
    hash: string,
    sid: string,
    dir: string
) => {
    const socket = ioServer.sockets.sockets.get(sid);
    if (!socket) return console.log('No socket id found');

    if ((torrent as any).__progressAttached) return console.log('Torrent has progress attached');
    (torrent as any).__progressAttached = true;
    // Store socket ID and other metadata on the torrent object for later use
    (torrent as any).__socketId = sid;
    (torrent as any).__slug = slug;
    (torrent as any).__dir = dir;

    const emitProgress = () => {
        const isPaused = torrent.paused || stoppedTorrents.has(hash);
        socket.emit("downloadProgress", {
            hash: torrent.infoHash.toLowerCase(),
            slug,
            progress: torrent.progress,
            speed: torrent.downloadSpeed,
            uploadSpeed: torrent.uploadSpeed,
            uploaded: torrent.uploaded,
            peers: torrent.numPeers,
            downloaded: torrent.downloaded,
            length: torrent.length,
            done: torrent.done,
            fileName: torrent.name,
            timeRemaining: torrent.timeRemaining,
            paused: isPaused,
            queued: Boolean((torrent as WebTorrent.Torrent & { __queued?: boolean }).__queued),
            url: createStreamUrl(slug, hash, sid, dir),
        });
    };
    (torrent as WebTorrent.Torrent & { __emitProgress?: () => void }).__emitProgress = emitProgress;

    torrent.on("download", () => {
        // If torrent is in stoppedTorrents, ensure it stays paused
        // This prevents auto-resume that might happen in some WebTorrent scenarios
        if (stoppedTorrents.has(hash) && !torrent.paused) {
            console.log(`[attachProgressEvents] Re-pausing torrent ${hash} that was auto-resumed`);
            torrent.pause();
        }
        
        // Check stoppedTorrents to ensure paused state is accurate
        // If torrent is in stoppedTorrents, it should be paused
        emitProgress();
    });

    torrent.on("upload", () => {
        if (torrent.done) emitProgress();
    });

    torrent.on("done", () => {
        socket.emit("downloadDone", {
            hash: torrent.infoHash.toLowerCase(),
            fileName: torrent.name,
            done: true,
            progress: 1,
        });
        resumeQueuedTorrents();
    });
}

export const resumeTorrent = (req: Request, res: Response) => {
    const hash = req.params.hash.toLowerCase();
    let torrent = activeTorrents.get(hash);

    // If not in activeTorrents, check if it's in the client
    if (!torrent && client) {
        const torrentInClient = client.torrents.find(tor => tor.infoHash.toLowerCase() === hash);
        if (torrentInClient) {
            // Add to activeTorrents for tracking
            activeTorrents.set(hash, torrentInClient);
            torrent = torrentInClient;
        }
    }

    // If torrent not found, return 200 anyway - it will be added when navigating to stream page
    // This handles the case where playTorrent is called before the torrent is added to the client
    if (!torrent) {
        console.log(`[resumeTorrent] Torrent ${hash} not found in client - will be added when streaming starts`);
        return res.sendStatus(200);
    }

    stoppedTorrents.delete(hash);
    (torrent as WebTorrent.Torrent & { __userPaused?: boolean; __queued?: boolean; __seedStopped?: boolean }).__userPaused = false;
    (torrent as WebTorrent.Torrent & { __queued?: boolean }).__queued = false;
    (torrent as WebTorrent.Torrent & { __seedStopped?: boolean }).__seedStopped = false;

    const videoFile = getVideoFile(torrent);
    if (!videoFile) {
        console.log(`[resumeTorrent] Video file not found for torrent ${hash}`);
        return res.status(404).json({ error: "Video file not found" });
    }

    videoFile.select();
    torrent.resume();

    // Emit progress update immediately to reflect resumed state
    // Get socket ID from torrent metadata stored during attachProgressEvents
    const socketId = (torrent as any).__socketId;
    const slug = (torrent as any).__slug || '';
    const dir = (torrent as any).__dir || '';
    
    if (socketId) {
        const targetSocket = ioServer.sockets.sockets.get(socketId);
        if (targetSocket) {
            targetSocket.emit('downloadProgress', {
                hash: torrent.infoHash.toLowerCase(),
                slug,
                progress: torrent.progress,
                speed: torrent.downloadSpeed,
                peers: torrent.numPeers,
                downloaded: torrent.downloaded,
                length: torrent.length,
                done: torrent.done,
                fileName: torrent.name,
                timeRemaining: torrent.timeRemaining,
                paused: false, // Explicitly set to false after resume
                url: createStreamUrl(slug, torrent.infoHash.toLowerCase(), socketId, dir),
            });
        }
    } else {
        // Fallback: emit to all sockets if socket ID not found
        const sockets = ioServer.sockets.sockets;
        sockets.forEach((socket) => {
            socket.emit('downloadProgress', {
                hash: torrent.infoHash.toLowerCase(),
                slug: '',
                progress: torrent.progress,
                speed: torrent.downloadSpeed,
                peers: torrent.numPeers,
                downloaded: torrent.downloaded,
                length: torrent.length,
                done: torrent.done,
                fileName: torrent.name,
                timeRemaining: torrent.timeRemaining,
                paused: false,
                url: '',
            });
        });
    }

    return res.sendStatus(200);
}

/** Stops a torrent and forgets it, wherever it is: loaded, being added or looking for peers */
const removeTorrent = (hash: string) => {
    const torrent = activeTorrents.get(hash);

    stoppedTorrents.delete(hash);
    addingTorrents.delete(hash);

    // Still looking for peers: stop looking
    pendingTorrents.get(hash)?.cancel();

    if (torrent) {
        getVideoFile(torrent)?.deselect();
        torrent.pause();
        torrent.destroy();
        activeTorrents.delete(hash);
    }

    // Left in the client without being tracked (e.g. a half-added restore): remove it too
    const untracked = client?.torrents.find(tor => tor.infoHash.toLowerCase() === hash);
    if (untracked) untracked.destroy();
};

/**
 * A finished or paused torrent whose files were deleted outside the app (its folder, or its file
 * for a single-file torrent, is gone). One still downloading writes its files again, so it stays,
 * and so does one with nothing downloaded: its files may not have been made yet.
 */
const isDeletedFromDisk = (torrent: WebTorrent.Torrent) => {
    if (!torrent.name || !torrent.path || !(torrent.done || torrent.paused) || !(torrent.progress > 0)) return false;
    return !fs.existsSync(path.join(torrent.path, torrent.name));
};

export const deleteTorrent = async (req: Request, res: Response) => {
    const hashParam = req.params.hash;
    const hash = hashParam ? hashParam.toLowerCase() : '';
    // Optional for a torrent: one still looking for peers has no folder yet
    const dir = req.query.dir ? req.query.dir.toString() : '';

    if (!dir && (!hash || hash === 'file')) return res.sendStatus(400);
    
    // If hash is empty or 'file' (file-only delete), just delete the directory
    if (!hash || hash === 'file') {
        try {
            await deleteDirectory(dir);
            return res.sendStatus(200);
        } catch (error) {
            console.error('Error deleting directory:', error);
            return res.status(500).json({ error: "Failed to delete directory" });
        }
    }
    
    removeTorrent(hash);

    if (!dir) return res.sendStatus(200);

    // Delete directory from disk
    try {
        await deleteDirectory(dir);
        return res.sendStatus(200);
    } catch (error) {
        console.error('Error deleting directory:', error);
        return res.status(500).json({ error: "Failed to delete directory" });
    }
}

export const pauseTorrent = async (req: Request, res: Response) => {
    try {
        const { hash } = req.params;
        
        if (!hash) {
            return res.status(400).json({ error: "Could not pause download. Missing torrent hash." });
        }

        const hashStr = String(hash).toLowerCase();

        // First check activeTorrents, then check client.torrents if not found
        let torrent = activeTorrents.get(hashStr);
        
        if (!torrent && client) {
            const torrentInClient = client.torrents.find(tor => tor.infoHash.toLowerCase() === hashStr);
            if (torrentInClient) {
                // Add to activeTorrents for tracking
                activeTorrents.set(hashStr, torrentInClient);
                torrent = torrentInClient;
            }
        }
        
        if (!torrent) {
            return res.status(404).json({ error: "Torrent not found" });
        }
        
        const videoFile = getVideoFile(torrent);

        if (!videoFile) return res.sendStatus(404);

        // Add to stoppedTorrents first to prevent auto-resume
        stoppedTorrents.add(hashStr);
        (torrent as WebTorrent.Torrent & { __userPaused?: boolean; __queued?: boolean }).__userPaused = true;
        (torrent as WebTorrent.Torrent & { __queued?: boolean }).__queued = false;
        
        if (!torrent.paused) {
            torrent.pause();
            videoFile.deselect();
        } else {
            // Even if already paused, ensure it's in stoppedTorrents
            // and deselect the video file
            videoFile.deselect();
        }
        
        // Double-check paused state
        if (!torrent.paused) {
            console.warn(`[pauseTorrent] Torrent ${hashStr} was not paused, retrying...`);
            torrent.pause();
        }

        emitTorrentState(torrent);
        return res.status(200).json({ message: "Torrent paused" });
    } catch (error) {
        console.error("Error pausing torrent:", error);
        return res.status(500).json({ error: "Internal server error" });
    }
}

const streamFromDisk = (req: Request, res: Response, downloadDir: string, torrent: WebTorrent.Torrent) => {
    const videoFile = getVideoFile(torrent, typeof req.query.file === "string" ? req.query.file : undefined);
    
    if (!videoFile) {
        res.sendStatus(404).end();
        return;
    }

    const filePath = path.join(downloadDir, videoFile.path.split('/')[0]);
    const stat = fs.statSync(filePath);

    const range = req.headers.range;
    if (!range) {
        res.status(416).send('Range required');
        return;
    }

    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : stat.size - 1;

    const mime = videoFile.name.endsWith(VideoExtensions.MKV) ? 'video/x-matroska' : 'video/mp4';

    res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': mime,
        'Access-Control-Allow-Origin': '*',
    });

    sendStream(fs.createReadStream(filePath, { start, end }), res);
}

export const streamFileByPath = async (req: Request, res: Response) => {
    try {
        const filePath = req.query.path as string;
        
        if (!filePath) {
            return res.status(400).json({ error: "File path is required" });
        }

        const resolvedPath = path.resolve(filePath);
        
        // Check if file exists
        if (!fs.existsSync(resolvedPath)) {
            return res.status(404).json({ error: "File not found" });
        }

        const stat = fs.statSync(resolvedPath);
        
        // Check if it's a file (not a directory)
        if (!stat.isFile()) {
            return res.status(400).json({ error: "Path is not a file" });
        }

        // Check if it's a video file
        const ext = path.extname(resolvedPath).toLowerCase();
        if (ext !== VideoExtensions.MP4 && ext !== VideoExtensions.MKV && 
            ext !== '.avi' && ext !== '.mov' && ext !== '.wmv' && 
            ext !== '.flv' && ext !== '.webm' && ext !== '.m4v') {
            return res.status(400).json({ error: "File is not a supported video format" });
        }

        const range = req.headers.range;
        if (!range) {
            // Return the whole file
            const mime = ext === VideoExtensions.MKV ? 'video/x-matroska' : 'video/mp4';
            res.writeHead(200, {
                'Content-Length': stat.size,
                'Content-Type': mime,
                'Access-Control-Allow-Origin': '*',
            });
            return sendStream(fs.createReadStream(resolvedPath), res);
        }

        // Handle range requests
        const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
        const start = parseInt(startStr, 10);
        const end = endStr ? parseInt(endStr, 10) : stat.size - 1;
        const chunkSize = end - start + 1;

        const mime = ext === VideoExtensions.MKV ? 'video/x-matroska' : 'video/mp4';

        res.writeHead(206, {
            'Content-Range': `bytes ${start}-${end}/${stat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunkSize,
            'Content-Type': mime,
            'Access-Control-Allow-Origin': '*',
        });

        sendStream(fs.createReadStream(resolvedPath, { start, end }), res);
    } catch (error) {
        console.error('Error streaming file:', error);
        if (!res.headersSent) {
            res.status(500).json({ error: "Internal server error" });
        }
    }
}

/**
 * Reads a magnet link's or .torrent file's details (hash, name, IMDb code) without downloading it.
 * Body: { torrentFilePath, dir, sid?, requestId? }. With sid and requestId, progress is sent to
 * that socket as 'magnetStatus' events. Errors answer { error, reason }.
 */
export const getTorrentData = async (req: Request, res: Response) => {
    try {
        const { torrentFilePath, dir, sid, requestId } = req.body;

        if (!dir) {
            return res.status(400).json({ error: "Stream failed. Please restart the app and try again." });
        }

        const requestedDir = path.resolve(dir as string);

        if (!torrentFilePath || !requestedDir) {
            return res.status(400).json({ error: "Stream failed. Please restart the app and try again." });
        }

        if (!client) {
            client = new WebTorrent();

            client.on("error", (err) => {
                if (!res.headersSent) {
                    console.error("Torrent from path - WebTorrent Client Error:", err);
                    client?.destroy();
                    client = null;
                }
            });
        }

        const reportStatus = (update: TorrentStatus) => {
            if (!sid || !requestId) return;
            ioServer.sockets.sockets.get(String(sid))?.emit('magnetStatus', { requestId, ...update });
        };

        const tempClient = new WebTorrent(); // Only to read the hash and name
        let finished = false;
        let status: ReturnType<typeof watchTorrentStatus> | null = null;

        // Marks the lookup as over; false if it already was (answered, failed or cancelled)
        const finish = () => {
            if (finished) return false;
            finished = true;
            clearTimeout(metadataTimer);
            status?.stop();
            return true;
        };
        const destroyTempClient = () => {
            try {
                tempClient.destroy();
            } catch (error) {
                console.error('Failed to destroy the temporary torrent client:', error);
            }
        };
        const sendError = (code: number, reason: TorrentFailureReason, error: string) => {
            if (!finish()) return;
            destroyTempClient();
            if (!res.headersSent) res.status(code).json({ error, reason });
        };

        // The app gave up on the request (dialog cancelled or closed): stop looking
        res.on('close', () => {
            if (!res.writableFinished && finish()) destroyTempClient();
        });

        const metadataTimer = setTimeout(() => {
            const notFound = !status?.peersSeen();
            sendError(408, notFound ? 'not-found' : 'timeout', notFound ? TORRENT_NOT_FOUND_MESSAGE : TORRENT_TIMEOUT_MESSAGE);
        }, METADATA_TIMEOUT_MS);

        // Without these, an unreadable link or file would be an unhandled 'error' event
        tempClient.on('error', (err) => {
            console.error('Torrent data - client error:', err);
            sendError(400, 'invalid', "This magnet link or torrent file couldn't be read. Check it and try again.");
        });

        reportStatus({ stage: 'starting' });

        const added = tempClient.add(String(torrentFilePath), { path: requestedDir });
        const events = added as unknown as EventEmitter;
        status = watchTorrentStatus(added, reportStatus);

        events.on('error', (err: Error | string) => {
            console.error('Torrent data - torrent error:', err);
            sendError(400, 'invalid', "This magnet link or torrent file couldn't be read. Check it and try again.");
        });

        // The details are all that's needed: answer as soon as they arrive, before any file is prepared
        events.once('metadata', async () => {
            if (finished) return;
            clearTimeout(metadataTimer);
            status?.stop();
            added.pause();
            added.files.forEach((file) => file.deselect());

            const hash = added.infoHash.toLowerCase();
            const title = added.name;
            reportStatus({ stage: 'identifying', name: title, peers: added.numPeers });

            // Extract IMDB code from title
            let imdbCode: string | null = extractImdbCodeFromText(title);

            // If not found in title, try to search for the movie using YTS API
            if (!imdbCode && title) {
                try {
                    // Extract clean title (remove common patterns like [1080p], etc.)
                    const cleanTitle = title.replace(/\[.*?\]/g, '').replace(/\(.*?\)/g, '').trim();
                    const titleParts = cleanTitle.split(/\s+/);
                    const searchQuery = titleParts.slice(0, 5).join(' '); // Use first 5 words as search query

                    const searchResult = await yts.getMovies({
                        limit: 1,
                        page: 1,
                        query_term: searchQuery
                    });

                    if (searchResult.status === 'ok' && searchResult.data?.movies?.length > 0) {
                        const movie = searchResult.data.movies[0];
                        if (movie.imdb_code) {
                            imdbCode = movie.imdb_code;
                        }
                    }
                } catch (error) {
                    // Silently fail - imdbCode will remain null
                    console.error('Error searching for IMDB code:', error);
                }
            }

            // Cancelled while the movie was looked up
            if (!finish()) return;
            res.status(200).json({ hash, title, imdbCode: imdbCode || undefined });
            destroyTempClient();
        });
    } catch (error) {
        console.error("General error:", error);
        if (!res.headersSent) {
            res.status(500).send({ error: "Internal server error. Please restart the app and try again." });
        }
    }
}

export const getAllDownloads = async (req: Request, res: Response) => {
    try {
        // Deleted from disk outside the app: no longer a download
        for (const [hash, torrent] of [...activeTorrents.entries()]) {
            if (isDeletedFromDisk(torrent)) removeTorrent(hash);
        }

        // Map torrents to plain objects to avoid circular reference issues
        const downloads = Array.from(activeTorrents.entries()).map(([hash, torrent]) => {
            const videoFile = getVideoFile(torrent);
            return {
                hash: hash.toLowerCase(),
                name: torrent.name || '',
                title: torrent.name || '', // Title will be updated from cache on frontend
                slug: '', // Slug will be updated from cache on frontend
                progress: torrent.progress || 0,
                speed: torrent.downloadSpeed || 0,
                peers: torrent.numPeers || 0,
                done: torrent.done || false,
                downloaded: torrent.downloaded || 0,
                length: torrent.length || 0,
                timeRemaining: torrent.timeRemaining || 0,
                fileName: videoFile?.name || torrent.name || '',
                paused: torrent.paused || false,
                url: '', // URL will be constructed on frontend if needed
            };
        });

        // Added, but still looking for peers: not downloading yet
        const pending = [...pendingTorrents.values()]
            .filter((entry) => !activeTorrents.has(entry.hash))
            .map((entry) => ({
                hash: entry.hash,
                title: entry.title,
                slug: entry.slug,
                startedAt: entry.startedAt,
                ...entry.status,
            }));

        res.status(200).json({ downloads, pending });
    } catch (error) {
        console.error('Error while fetching downloads: ', error);
        res.status(500).send({ error: "Internal server error. Please restart the app and try again." });
    }
}

export const restoreTorrent = async (req: Request, res: Response) => {
    try {
        const { hash, slug, title, dir, sid } = req.body;

        if (!hash || !slug || !title || !dir || !sid) {
            return res.status(400).json({ error: "Missing required parameters" });
        }

        const hashStr = hash.toLowerCase();
        const targetSocket = ioServer.sockets.sockets.get(sid);
        
        // Debug: Show all torrents in client
        if (client) {
            const clientTorrents = client.torrents.map(t => ({
                hash: t.infoHash.toLowerCase(),
                name: t.name,
                progress: (t.progress * 100).toFixed(2) + '%',
                done: t.done,
                paused: t.paused
            }));
            console.table(clientTorrents, ['hash', 'name', 'progress', 'done', 'paused']);
            
            const activeTorrentsList = Array.from(activeTorrents.entries()).map(([hash, torrent]) => ({
                hash: hash.toLowerCase(),
                name: torrent.name,
                progress: (torrent.progress * 100).toFixed(2) + '%',
                done: torrent.done,
                paused: torrent.paused
            }));
            console.log('\nActive Torrents (tracked):');
            console.table(activeTorrentsList, ['hash', 'name', 'progress', 'done', 'paused']);
        }
        
        // Check if torrent already exists in activeTorrents
        if (activeTorrents.has(hashStr)) {
            const existingTorrent = activeTorrents.get(hashStr)!;
            
            // If torrent is already completed, don't restore it - it can be played from disk
            if (existingTorrent.done) {
                console.log(`[restoreTorrent] Skipping completed torrent ${hashStr} - already done in activeTorrents`);
                return res.status(200).json({ message: "Torrent already completed - can be played from disk" });
            }
            
            attachProgressEvents(existingTorrent, slug, hashStr, sid, dir);
            
            if (targetSocket) {
                // Emit newDownload event
                targetSocket.emit('newDownload', {
                    hash: hashStr,
                    name: existingTorrent.name,
                    title,
                    slug,
                });
                
                // Emit current progress state immediately
                const videoFile = getVideoFile(existingTorrent);
                // Check stoppedTorrents to ensure paused state is accurate
                const isPaused = existingTorrent.paused || stoppedTorrents.has(hashStr);
                targetSocket.emit('downloadProgress', {
                    hash: hashStr,
                    slug,
                    progress: existingTorrent.progress,
                    speed: existingTorrent.downloadSpeed,
                    peers: existingTorrent.numPeers,
                    downloaded: existingTorrent.downloaded,
                    length: existingTorrent.length,
                    done: existingTorrent.done,
                    fileName: existingTorrent.name,
                    timeRemaining: existingTorrent.timeRemaining,
                    paused: isPaused,
                    url: createStreamUrl(slug, hashStr, sid, dir),
                });
            }
            
            return res.status(200).json({ message: "Torrent already active" });
        }

        // Check if torrent is already in the client but not in activeTorrents
        // This can happen if the torrent was added before but not tracked
        if (!client) {
            createClient();
        }

        const existingTorrentInClient = client!.torrents.find(tor => tor.infoHash.toLowerCase() === hashStr);
        if (existingTorrentInClient) {
            // If torrent is already completed, don't restore it - it can be played from disk
            if (existingTorrentInClient.done) {
                console.log(`[restoreTorrent] Skipping completed torrent ${hashStr} - already done`);
                return res.status(200).json({ message: "Torrent already completed - can be played from disk" });
            }
            
            // Torrent exists in client but not in activeTorrents - add it to tracking
            activeTorrents.set(hashStr, existingTorrentInClient);
            attachProgressEvents(existingTorrentInClient, slug, hashStr, sid, dir);
            
            const videoFile = getVideoFile(existingTorrentInClient);
            if (videoFile) {
                videoFile.select();
            }
            
            // Pause if not done - ensure it's actually paused
            if (!existingTorrentInClient.done) {
                // Add to stoppedTorrents first to prevent any auto-resume
                stoppedTorrents.add(hashStr);
                // Then pause the torrent
                if (!existingTorrentInClient.paused) {
                    existingTorrentInClient.pause();
                }
                // Force pause again to ensure it sticks
                if (!existingTorrentInClient.paused) {
                    existingTorrentInClient.pause();
                    console.warn(`[restoreTorrent] Torrent ${hashStr} required second pause() call`);
                }
            }
            
            if (targetSocket) {
                targetSocket.emit('newDownload', {
                    hash: hashStr,
                    name: existingTorrentInClient.name,
                    title,
                    slug,
                });
                
                // Check stoppedTorrents to ensure paused state is accurate
                const isPaused = existingTorrentInClient.paused || stoppedTorrents.has(hashStr);
                targetSocket.emit('downloadProgress', {
                    hash: hashStr,
                    slug,
                    progress: existingTorrentInClient.progress,
                    speed: existingTorrentInClient.downloadSpeed,
                    peers: existingTorrentInClient.numPeers,
                    downloaded: existingTorrentInClient.downloaded,
                    length: existingTorrentInClient.length,
                    done: existingTorrentInClient.done,
                    fileName: existingTorrentInClient.name,
                    timeRemaining: existingTorrentInClient.timeRemaining,
                    paused: isPaused,
                    url: createStreamUrl(slug, hashStr, sid, dir),
                });
            }
            
            return res.status(200).json({ message: "Torrent restored from existing client torrent" });
        }

        // Create magnet link and add to client
        const magnetLink = addTrackersToMagnet(encodeMovieNameToMagnet(hashStr, title));
        
        await createDir(dir);

        // Add torrent directly to client without waiting for preload
        return new Promise<void>((resolve, reject) => {
            let restoreStatus: ReturnType<typeof watchTorrentStatus> | null = null;
            let pending: ReturnType<typeof trackPending> | null = null;
            // Handle duplicate torrent error
            try {
                const added = client!.add(magnetLink, { path: dir }, (torrent) => {
                    restoreStatus?.stop();
                    pending?.remove();
                    torrent.on("error", (torrentErr) => {
                        // Check if it's a duplicate error
                        const errMsg = (typeof torrentErr === 'string' ? torrentErr : torrentErr?.message || torrentErr?.toString() || '');
                        if (errMsg.includes("duplicate") || errMsg.includes("already exists")) {
                            // Torrent was already added - find it in client
                            const duplicateTorrent = client!.torrents.find(tor => tor.infoHash.toLowerCase() === hashStr);
                            if (duplicateTorrent) {
                                activeTorrents.set(hashStr, duplicateTorrent);
                                attachProgressEvents(duplicateTorrent, slug, hashStr, sid, dir);
                                
                                const videoFile = getVideoFile(duplicateTorrent);
                                if (videoFile) {
                                    videoFile.select();
                                }
                                
                                if (!duplicateTorrent.done) {
                                    // Add to stoppedTorrents first to prevent any auto-resume
                                    stoppedTorrents.add(hashStr);
                                    // Then pause the torrent
                                    if (!duplicateTorrent.paused) {
                                        duplicateTorrent.pause();
                                    }
                                    // Force pause again to ensure it sticks
                                    if (!duplicateTorrent.paused) {
                                        duplicateTorrent.pause();
                                        console.warn(`[restoreTorrent] Duplicate torrent ${hashStr} required second pause() call`);
                                    }
                                }
                                
                                if (targetSocket) {
                                    targetSocket.emit('newDownload', {
                                        hash: hashStr,
                                        name: duplicateTorrent.name,
                                        title,
                                        slug,
                                    });
                                    
                                    // Check stoppedTorrents to ensure paused state is accurate
                                    const isPaused = duplicateTorrent.paused || stoppedTorrents.has(hashStr);
                                    targetSocket.emit('downloadProgress', {
                                        hash: hashStr,
                                        slug,
                                        progress: duplicateTorrent.progress,
                                        speed: duplicateTorrent.downloadSpeed,
                                        peers: duplicateTorrent.numPeers,
                                        downloaded: duplicateTorrent.downloaded,
                                        length: duplicateTorrent.length,
                                        done: duplicateTorrent.done,
                                        fileName: duplicateTorrent.name,
                                        timeRemaining: duplicateTorrent.timeRemaining,
                                        paused: isPaused,
                                        url: createStreamUrl(slug, hashStr, sid, dir),
                                    });
                                }
                                
                                addingTorrents.delete(hashStr);
                                if (!res.headersSent) {
                                    res.status(200).json({ message: "Torrent restored (was duplicate)" });
                                }
                                resolve();
                                return;
                            }
                        }
                        
                        console.error("Torrent Error:", torrentErr);
                        torrent.destroy();
                        activeTorrents.delete(hashStr);
                        addingTorrents.delete(hashStr);
                        if (!res.headersSent) {
                            res.status(500).json({ error: "Failed to restore torrent" });
                        }
                        reject(torrentErr);
                    });

                    const videoFile = getVideoFile(torrent);
                    if (!videoFile) {
                        addingTorrents.delete(hashStr);
                        if (!res.headersSent) {
                            res.status(500).json({ error: "Video file not found" });
                        }
                        return;
                    }

                    activeTorrents.set(hashStr, torrent);
                    attachProgressEvents(torrent, slug, hashStr, sid, dir);
                    
                    // Ensure video file is selected for streaming (both in-progress and completed)
                    videoFile.select();
                    
                    // Emit newDownload event
                    if (targetSocket) {
                        targetSocket.emit('newDownload', {
                            hash: hashStr,
                            name: torrent.name,
                            title,
                            slug,
                        });
                        
                        // Emit current progress state immediately (before pausing)
                        targetSocket.emit('downloadProgress', {
                            hash: hashStr,
                            slug,
                            progress: torrent.progress,
                            speed: torrent.downloadSpeed,
                            peers: torrent.numPeers,
                            downloaded: torrent.downloaded,
                            length: torrent.length,
                            done: torrent.done,
                            fileName: torrent.name,
                            timeRemaining: torrent.timeRemaining,
                            paused: torrent.paused, // Will be true after pause below
                            url: createStreamUrl(slug, hashStr, sid, dir),
                        });
                    }

                    addingTorrents.delete(hashStr);

                    // Pause the torrent if not done (video file is already selected for streaming)
                    if (!torrent.done) {
                        // Add to stoppedTorrents first to prevent any auto-resume
                        stoppedTorrents.add(hashStr);
                        // Then pause the torrent
                        if (!torrent.paused) {
                            torrent.pause();
                        }
                        // Force pause again to ensure it sticks
                        if (!torrent.paused) {
                            torrent.pause();
                            console.warn(`[restoreTorrent] Torrent ${hashStr} required second pause() call`);
                        }
                        
                        // Emit paused state after pausing (with a small delay to ensure pause is applied)
                        if (targetSocket) {
                            setTimeout(() => {
                                // Double-check paused state before emitting
                                const isActuallyPaused = torrent.paused || stoppedTorrents.has(hashStr);
                                targetSocket.emit('downloadProgress', {
                                    hash: hashStr,
                                    slug,
                                    progress: torrent.progress,
                                    speed: torrent.downloadSpeed,
                                    peers: torrent.numPeers,
                                    downloaded: torrent.downloaded,
                                    length: torrent.length,
                                    done: torrent.done,
                                    fileName: torrent.name,
                                    timeRemaining: torrent.timeRemaining,
                                    paused: isActuallyPaused,
                                    url: createStreamUrl(slug, hashStr, sid, dir),
                                });
                            }, 100);
                        }
                    }

                    if (!res.headersSent) {
                        res.status(200).json({ message: "Torrent restored" });
                    }
                    resolve();
                });

                // Until its details arrive the torrent may look for peers for a long time (or
                // forever, if nobody shares it): list it as pending so it can be cancelled, and
                // answer now so the app isn't left waiting on it
                if (!added.ready) {
                    pending = trackPending(hashStr, title, slug, () => {
                        restoreStatus?.stop();
                        pending?.remove();
                        added.destroy();
                        addingTorrents.delete(hashStr);
                        if (!res.headersSent) res.status(410).json({ message: "Restore cancelled" });
                        resolve();
                    });
                    restoreStatus = watchTorrentStatus(added, (update) => {
                        pending?.update(update);
                        targetSocket?.emit('torrentStatus', { hash: hashStr, ...update });
                    });
                    (added as unknown as EventEmitter).once('error', () => {
                        restoreStatus?.stop();
                        pending?.remove();
                    });
                    if (!res.headersSent) res.status(202).json({ message: "Looking for peers" });
                }
            } catch (addError: any) {
                // Handle synchronous duplicate errors
                const errorMsg = addError?.message || addError?.toString() || '';
                if (errorMsg.includes("duplicate") || errorMsg.includes("already exists")) {
                    const duplicateTorrent = client!.torrents.find(tor => tor.infoHash.toLowerCase() === hashStr);
                    if (duplicateTorrent) {
                        activeTorrents.set(hashStr, duplicateTorrent);
                        attachProgressEvents(duplicateTorrent, slug, hashStr, sid, dir);
                        
                        const videoFile = getVideoFile(duplicateTorrent);
                        if (videoFile) {
                            videoFile.select();
                        }
                        
                        if (!duplicateTorrent.done) {
                            duplicateTorrent.pause();
                            stoppedTorrents.add(hashStr);
                        }
                        
                        if (targetSocket) {
                            targetSocket.emit('newDownload', {
                                hash: hashStr,
                                name: duplicateTorrent.name,
                                title,
                                slug,
                                    });
                                    
                                    // Check stoppedTorrents to ensure paused state is accurate
                                    const isPaused = duplicateTorrent.paused || stoppedTorrents.has(hashStr);
                                    targetSocket.emit('downloadProgress', {
                                        hash: hashStr,
                                        slug,
                                        progress: duplicateTorrent.progress,
                                        speed: duplicateTorrent.downloadSpeed,
                                        peers: duplicateTorrent.numPeers,
                                        downloaded: duplicateTorrent.downloaded,
                                        length: duplicateTorrent.length,
                                        done: duplicateTorrent.done,
                                        fileName: duplicateTorrent.name,
                                        timeRemaining: duplicateTorrent.timeRemaining,
                                        paused: isPaused,
                                        url: createStreamUrl(slug, hashStr, sid, dir),
                                    });
                                }
                                
                                addingTorrents.delete(hashStr);
                        if (!res.headersSent) {
                            res.status(200).json({ message: "Torrent restored (was duplicate)" });
                        }
                        resolve();
                    } else {
                        reject(addError);
                    }
                } else {
                    reject(addError);
                }
            }
        });
    } catch (error) {
        console.error('Error restoring torrent:', error);
        if (!res.headersSent) {
            res.status(500).json({ error: "Internal server error" });
        }
    }
};

export const getDownloadedFiles = async (req: Request, res: Response) => {
    try {
        if (!req.query.dir) {
            return res.status(400).json({ error: "Directory path is required" });
        }

        const dir = path.resolve(req.query.dir.toString());
        
        // Check if directory exists
        if (!fs.existsSync(dir)) {
            return res.status(404).json({ error: "Directory not found" });
        }

        // Check if it's actually a directory
        const stats = fs.statSync(dir);
        if (!stats.isDirectory()) {
            return res.status(400).json({ error: "Path is not a directory" });
        }

        const files: Array<{
            name: string;
            path: string;
            size: number;
            modified: Date;
            extension: string;
        }> = [];

        // Read directory recursively
        const readDirectory = (dirPath: string, relativePath: string = '') => {
            const entries = fs.readdirSync(dirPath, { withFileTypes: true });

            for (const entry of entries) {
                const fullPath = path.join(dirPath, entry.name);
                const relPath = path.join(relativePath, entry.name);

                try {
                    const entryStats = fs.statSync(fullPath);

                    if (entry.isDirectory()) {
                        // Recursively read subdirectories
                        readDirectory(fullPath, relPath);
                    } else if (entry.isFile()) {
                        // Check if it's a video file
                        const ext = path.extname(entry.name).toLowerCase();
                        if (ext === VideoExtensions.MP4 || ext === VideoExtensions.MKV || 
                            ext === '.avi' || ext === '.mov' || ext === '.wmv' || 
                            ext === '.flv' || ext === '.webm' || ext === '.m4v') {
                            files.push({
                                name: entry.name,
                                path: relPath,
                                size: entryStats.size,
                                modified: entryStats.mtime,
                                extension: ext,
                            });
                        }
                    }
                } catch (err) {
                    // Skip files/directories we can't access
                    console.error(`Error reading ${fullPath}:`, err);
                }
            }
        };

        readDirectory(dir);

        res.status(200).json({ files });
    } catch (error) {
        console.error('Error while fetching downloaded files: ', error);
        res.status(500).send({ error: "Internal server error. Please restart the app and try again." });
    }
}

const isPlayableVideo = (name: string) => {
    const lower = name.toLowerCase();
    return lower.endsWith(VideoExtensions.MP4) || lower.endsWith(VideoExtensions.MKV);
};

const getVideoFile = (torrent: WebTorrent.Torrent, preferredName?: string) => {
    const videos = torrent.files.filter((file) => isPlayableVideo(file.name));
    if (preferredName) {
        const match = videos.find((file) => file.name === preferredName || file.path.endsWith(preferredName));
        if (match) return match;
    }
    return videos[0];
};

/** What WebTorrent has at runtime but its types leave out: which pieces are in, where a file starts */
type TorrentPieces = { bitfield?: { get: (index: number) => boolean } };
type FileOffset = { offset?: number };

export type VideoOnDisk = {
    /** The file, for ffmpeg to read directly */
    path: string;
    /** Its size in bytes */
    length: number;
    /** Whether the torrent has every byte from `start` to `end` (a partly downloaded file has holes) */
    has: (start: number, end: number) => boolean;
};

/**
 * The movie a torrent stream address plays, as the file on disk. Reading minutes of it goes many
 * times faster from disk than through the torrent's stream, and never waits for pieces that aren't
 * in yet: `has` says which parts can be read. Null for other addresses (a file played from disk
 * already reads straight from it) and when the torrent or its file isn't there.
 */
export const videoOnDisk = (src: string): VideoOnDisk | null => {
    let url: URL;
    try {
        url = new URL(src);
    } catch {
        return null;
    }
    const hash = url.searchParams.get('hash')?.toLowerCase();
    if (!hash || url.pathname.startsWith('/api/stream/file')) return null;

    const torrent = activeTorrents.get(hash);
    if (!torrent?.path) return null;
    const videoFile = getVideoFile(torrent, url.searchParams.get('file') ?? undefined);
    if (!videoFile) return null;

    const filePath = path.join(torrent.path, videoFile.path);
    if (!fs.existsSync(filePath)) return null;

    const pieces = (torrent as unknown as TorrentPieces).bitfield;
    const offset = (videoFile as unknown as FileOffset).offset;
    const pieceLength = torrent.pieceLength;

    return {
        path: filePath,
        length: videoFile.length,
        has: (start, end) => {
            if (torrent.done) return true;
            if (!pieces || typeof offset !== 'number' || !(pieceLength > 0)) return false;
            const from = Math.max(0, Math.floor(start));
            const to = Math.min(videoFile.length - 1, Math.ceil(end));
            if (to < from) return false;
            for (let piece = Math.floor((offset + from) / pieceLength); piece <= Math.floor((offset + to) / pieceLength); piece++) {
                if (!pieces.get(piece)) return false;
            }
            return true;
        },
    };
};

export const getTorrentMedia = (req: Request, res: Response) => {
    const hash = req.params.hash?.toString().toLowerCase();
    if (!hash) return res.status(400).json({ error: "hash is required" });

    const torrent = activeTorrents.get(hash)
        || client?.torrents.find((entry) => entry.infoHash.toLowerCase() === hash);

    if (!torrent) return res.status(404).json({ error: "Torrent is not active" });

    const files = torrent.files
        .filter((file) => isPlayableVideo(file.name))
        .map((file) => ({
            name: file.name,
            path: path.join(torrent.path, file.path),
            length: file.length,
        }));

    const current = getVideoFile(torrent, typeof req.query.file === "string" ? req.query.file : undefined);

    return res.status(200).json({
        path: current ? path.join(torrent.path, current.path) : null,
        files,
    });
};

export const stopSeeding = (req: Request, res: Response) => {
    const hash = req.params.hash?.toString().toLowerCase();
    if (!hash) return res.status(400).json({ error: "hash is required" });

    const torrent = activeTorrents.get(hash)
        || client?.torrents.find((entry) => entry.infoHash.toLowerCase() === hash);

    if (!torrent) return res.status(404).json({ error: "Torrent not found" });

    stoppedTorrents.add(hash);
    const marked = torrent as WebTorrent.Torrent & { __seedStopped?: boolean; __queued?: boolean };
    marked.__seedStopped = true;
    marked.__queued = false;
    torrent.pause();
    return res.sendStatus(200);
};

const createStreamUrl = (slug: string, hash: string, sid: string, dir: string) => {
    return `/stream/${slug}?hash=${hash}&sid=${sid}&dir=${dir}`;
}