import { getDownloadInfo } from './downloadsCache';

export const QUALITIES = {
    '3D': '3D',
    '720p': '720p',
    '1080p': '1080p',
    '2160p': '2160p',
}

export enum Qualities {
    '3D' = '3D',
    '720p' = '720p',
    '1080p' = '1080p',
    '4K' = '4K',
}

/** A quality tier, best first; each torrent quality YTS uses falls in one */
export type QualityTier = '4K' | '1080p' | '720p' | '480p' | '3D';

const TIER_RANK: QualityTier[] = ['4K', '1080p', '720p', '480p', '3D'];

export const qualityTier = (quality: string): QualityTier | null => {
    const q = quality.toLowerCase();
    if (q.startsWith('2160p') || q === '4k') return '4K';
    if (q.startsWith('1080p')) return '1080p'; // 1080p and 1080p.x265
    if (q.startsWith('720p')) return '720p';
    if (q.startsWith('480p')) return '480p';
    if (q === '3d') return '3D';
    return null;
};

/** Every tier among a movie's torrents, once each, best first (3D last) */
export const qualityTiers = (qualities: string[]): QualityTier[] => {
    const tiers = new Set(qualities.map(qualityTier).filter((t): t is QualityTier => !!t));
    return TIER_RANK.filter((tier) => tiers.has(tier));
};


/** The quality written in a file, folder or release name ("Movie (2024) [2160p]", "Movie.2024.1080p.WEBRip") */
export const qualityFromName = (name: string): QualityTier | null => {
    const match = name.match(/(?:^|[^a-z0-9])(2160p|4k|1080p|720p|480p|3d)(?=[^a-z0-9]|$)/i);
    return match ? qualityTier(match[1]) : null;
};

/** What a watch history entry needs to work out its quality */
type WatchedEntry = {
    hash?: string;
    fileName?: string;
    title?: string;
    movie?: { torrents?: object[] } | null;
};

/**
 * The quality being watched (resuming plays the same torrent or file): the movie's torrent with
 * this hash, else the download saved for it, else the quality in the file or release name
 */
export const watchedQuality = (item: WatchedEntry): string | null => {
    const hash = item.hash?.toLowerCase();
    if (hash) {
        const torrents = (item.movie?.torrents ?? []) as Array<{ hash?: string; quality?: string }>;
        const torrent = torrents.find((t) => t?.hash?.toLowerCase() === hash);
        if (torrent?.quality && qualityTier(torrent.quality)) return torrent.quality;
        const download = getDownloadInfo(hash);
        if (download?.quality && qualityTier(download.quality)) return download.quality;
    }
    return qualityFromName(`${item.fileName || ''} ${item.title || ''}`);
};
