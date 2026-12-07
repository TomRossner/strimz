import { useEffect, useState } from 'react';
import { WatchHistoryItem } from '@/services/library';
import { findPosterForRelease } from '@/utils/downloadPoster';
import { posterForWatch, saveDownloadPoster } from '@/utils/downloadsCache';

// Once per item and app session: a movie TMDB doesn't know isn't asked about on every render
const attempted = new Set<string>();

/** The name to look a watched item up by: its title, with its year when it isn't in it already */
const releaseNameOf = (item: WatchHistoryItem) => (
    item.year && !item.title.includes(String(item.year)) ? `${item.title} (${item.year})` : item.title
);

/**
 * Finds posters for watched movies that have none (typically ones started from a magnet link or
 * a file) and saves them where posterForWatch reads them: by hash and by title. Returns a number
 * that changes when one is found, so the caller renders again and shows it.
 */
export const useMissingPosters = (items: WatchHistoryItem[]) => {
    const [found, setFound] = useState(0);

    useEffect(() => {
        const pending = items.filter((item) => (
            item.kind !== 'episode' && !posterForWatch(item) && !attempted.has(item.key)
        ));
        if (!pending.length) return;
        pending.forEach((item) => attempted.add(item.key));
        let cancelled = false;

        (async () => {
            for (const item of pending) {
                if (cancelled) {
                    // Not looked up after all: the next render tries again
                    attempted.delete(item.key);
                    continue;
                }
                const poster = await findPosterForRelease(releaseNameOf(item), item.movie?.imdb_code);
                if (!poster) continue;
                if (item.hash) saveDownloadPoster(item.hash, poster);
                saveDownloadPoster(item.title, poster);
                // Even if a newer render took over: it skips this item, so this one shows it
                setFound((count) => count + 1);
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [items]);

    return found;
};
