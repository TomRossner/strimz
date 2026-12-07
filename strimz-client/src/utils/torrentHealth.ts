/** How likely a torrent is to download well, judged by its seeds (people with the whole movie) */
export type TorrentHealth = {
    level: 'dead' | 'poor' | 'fair' | 'good';
    label: string;
    /** Tailwind background class for the health dot */
    dotClass: string;
};

/** Seeds matter most: without any, nobody may have every piece and the download can stall for good */
export const torrentHealth = (seeds: number | undefined): TorrentHealth => {
    const count = seeds || 0;
    if (count === 0) return { level: 'dead', label: 'No seeds: may never download', dotClass: 'bg-red-500' };
    if (count < 5) return { level: 'poor', label: 'Few seeds: may be slow or stall', dotClass: 'bg-orange-400' };
    if (count < 20) return { level: 'fair', label: 'Some seeds: should download', dotClass: 'bg-yellow-300' };
    return { level: 'good', label: 'Many seeds: fast and reliable', dotClass: 'bg-green-400' };
};

/** Every level, best first, for a legend */
export const TORRENT_HEALTH_LEGEND: TorrentHealth[] = [20, 5, 1, 0].map(torrentHealth);

/**
 * Sorts torrents healthiest first: most seeds, then (as YTS caps seeds at 100, so many tie)
 * most people downloading, a busier swarm that also shares pieces.
 */
export const byHealth = (a: { seeds?: number; peers?: number }, b: { seeds?: number; peers?: number }) => (
    (b.seeds || 0) - (a.seeds || 0) || (b.peers || 0) - (a.peers || 0)
);
