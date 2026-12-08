import { Torrent } from './types';

/**
 * The store's selected torrent, only if it is the one being played: it can be left over from
 * another quality of the same movie (its 1080p while a 2160p release plays).
 */
export const playingTorrent = (selected: Torrent | null, hash: string | null | undefined) =>
    selected && hash && selected.hash?.toLowerCase() === hash.toLowerCase() ? selected : null;

/** The quality in a release's name ("... [2160p] [4K] ...": '2160p'), if it says */
export const qualityFromName = (name: string | null | undefined) =>
    name?.match(/\b(2160p|1080p|720p|480p|3D)\b/i)?.[1] ?? null;
