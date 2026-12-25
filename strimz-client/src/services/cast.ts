import axios from 'axios';
import { API_URL } from '@/utils/constants';

/** A Chromecast, or a TV with Chromecast built in, found on the network */
export type CastDevice = {
    id: string;
    name: string;
    model: string;
};

export type CastState = 'connecting' | 'loading' | 'buffering' | 'playing' | 'paused' | 'ended' | 'stopped' | 'error';

/** The cast as the backend last heard from the TV */
export type CastStatus = {
    active: boolean;
    deviceId: string | null;
    deviceName: string | null;
    /** The player's address of the movie being cast */
    src: string | null;
    state: CastState;
    /** Where the TV was in the movie at updatedAt */
    currentTime: number;
    duration: number;
    /** The TV's volume, 0 to 1 */
    volume: number;
    muted: boolean;
    /** The movie is converted for the TV as it plays: jumping elsewhere takes a few seconds */
    converted: boolean;
    error: string | null;
    /** When this was true (Date.now() of the backend: the same computer) */
    updatedAt: number;
};

/** The player's subtitles, for the TV: its cues as they are, with the timing and look it shows them with */
export type CastSubtitles = {
    cues: { start: number; end: number; text: string }[];
    /** A cue shows while (movie time × rate + delay) is within it */
    delay: number;
    rate: number;
    language: string | null;
    style: { color: string; background: string; font: string; size: number };
};

export type CastCommand =
    | { action: 'play' }
    | { action: 'pause' }
    | { action: 'seek'; value: number }
    | { action: 'volume'; value: number }
    | { action: 'mute'; value: boolean };

const CAST_URL = `${API_URL}/cast`;

/** The backend's message for a failed request, else a general one */
export const castErrorMessage = (error: unknown, fallback = 'Casting failed.') => {
    if (axios.isAxiosError(error)) return (error.response?.data as { error?: string } | undefined)?.error || fallback;
    return fallback;
};

/** The devices found so far. Asking also keeps the search going for another minute (`restart`: starts it over). */
export const getCastDevices = async (restart = false) => (
    await axios.get<{ devices: CastDevice[] }>(`${CAST_URL}/devices`, { params: restart ? { restart } : undefined })
).data.devices;

export const getCastStatus = async () => (await axios.get<CastStatus>(`${CAST_URL}/status`)).data;

export const startCasting = async (options: {
    deviceId: string;
    src: string;
    title?: string;
    poster?: string;
    startAt: number;
    subtitles: CastSubtitles | null;
}) => (
    await axios.post<CastStatus>(`${CAST_URL}/start`, options)
).data;

export const sendCastCommand = async (command: CastCommand) => (await axios.post<CastStatus>(`${CAST_URL}/command`, command)).data;

/** The subtitles changed (another file, turned off, a new delay or look): the TV follows */
export const setCastSubtitles = async (src: string, subtitles: CastSubtitles | null) => {
    await axios.post(`${CAST_URL}/subtitles`, { src, subtitles });
};

export const stopCasting = async () => (await axios.post<CastStatus>(`${CAST_URL}/stop`)).data;
