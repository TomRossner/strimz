import { Request, Response } from 'express';
import { listDevices, onDevicesChange, restartSearch, searchDevices } from '../cast/discovery.js';
import { CastCommand, CastError, getCastStatus, onCastStatus, sendCastCommand, setCastSubtitles, startCast, stopCast } from '../cast/session.js';
import { readSubtitles } from '../cast/subtitles.js';
import { ioServer } from '../index.js';

// Every window of the app hears about devices and the cast: the player may reopen mid-cast
onDevicesChange((devices) => ioServer.emit('castDevices', devices.map(({ id, name, model }) => ({ id, name, model }))));
onCastStatus((status) => ioServer.emit('castStatus', status));

const sendError = (res: Response, error: unknown) => {
    if (error instanceof CastError) return res.status(error.status).json({ error: error.message });
    console.error('[cast]', error);
    return res.status(500).json({ error: 'Casting failed.' });
};

/** GET /api/cast/devices: the devices found so far. Starts (or extends) the search for a minute; ?restart=true starts it over. */
export const getDevices = (req: Request, res: Response) => {
    if (req.query.restart === 'true') restartSearch();
    else searchDevices();
    res.status(200).json({ devices: listDevices().map(({ id, name, model }) => ({ id, name, model })) });
};

/** GET /api/cast/status */
export const getStatus = (req: Request, res: Response) => {
    res.status(200).json(getCastStatus());
};

/** POST /api/cast/start { deviceId, src, title?, poster?, startAt?, subtitles? } */
export const start = async (req: Request, res: Response) => {
    const { deviceId, src, title, poster, startAt } = req.body ?? {};
    if (typeof deviceId !== 'string' || typeof src !== 'string') {
        return res.status(400).json({ error: 'A device and a video are needed.' });
    }
    try {
        const status = await startCast({
            deviceId,
            src,
            title: typeof title === 'string' ? title : undefined,
            poster: typeof poster === 'string' ? poster : undefined,
            startAt: Number(startAt) || 0,
            subtitles: readSubtitles(req.body?.subtitles),
        });
        return res.status(200).json(status);
    } catch (error) {
        return sendError(res, error);
    }
};

const ACTIONS = new Set(['play', 'pause', 'seek', 'volume', 'mute']);

/** POST /api/cast/command { action: play|pause|seek|volume|mute, value? } */
export const command = (req: Request, res: Response) => {
    const { action, value } = req.body ?? {};
    if (!ACTIONS.has(action)) return res.status(400).json({ error: 'Unknown command.' });
    try {
        sendCastCommand({ action, value } as CastCommand);
        return res.status(200).json(getCastStatus());
    } catch (error) {
        return sendError(res, error);
    }
};

/** POST /api/cast/subtitles { src, subtitles }: what the TV shows as subtitles (null: none) */
export const subtitles = (req: Request, res: Response) => {
    const { src } = req.body ?? {};
    if (typeof src !== 'string') return res.status(400).json({ error: 'A video is needed.' });
    setCastSubtitles(src, readSubtitles(req.body?.subtitles));
    return res.status(200).json(getCastStatus());
};

/** POST /api/cast/stop */
export const stop = async (req: Request, res: Response) => {
    await stopCast();
    res.status(200).json(getCastStatus());
};
