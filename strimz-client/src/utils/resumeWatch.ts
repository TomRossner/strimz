import { useNavigate } from 'react-router-dom';
import { WatchHistoryItem } from '@/services/library';
import { useAppDispatch } from '@/store/hooks';
import { openModal } from '@/store/modals/modals.slice';
import { setSelectedMovie } from '@/store/movies/movies.slice';
import { API_URL } from '@/utils/constants';

/** Plays a history entry where it was left, or from the beginning with fromStart ("Watch again") */
export const resumeItem = (
    item: WatchHistoryItem,
    dispatch: ReturnType<typeof useAppDispatch>,
    navigate: ReturnType<typeof useNavigate>,
    { fromStart = false }: { fromStart?: boolean } = {},
) => {
    if (item.movie) dispatch(setSelectedMovie(item.movie));
    if (item.slug && item.hash) {
        const params = new URLSearchParams({
            hash: item.hash,
            title: item.title,
        });
        if (item.poster) params.set('poster', item.poster);
        // The player restores the subtitles that were on last time
        params.set('resume', '1');
        if (fromStart) params.set('fromStart', '1');
        if (item.kind === 'episode') {
            params.set('kind', 'episode');
            params.set('watchKey', item.key);
        }
        navigate(`/stream/${item.slug}?${params.toString()}`, {
            state: item.kind === 'episode' ? { from: '/tv' } : undefined,
        });
        return;
    }
    if (item.fileName) {
        const streamUrl = `${API_URL}/stream/file/stream?path=${encodeURIComponent(item.fileName)}`;
        const params = new URLSearchParams({
            src: streamUrl,
            title: item.title,
        });
        if (item.poster) params.set('poster', item.poster);
        // Movies keep their torrent hash so resuming from disk updates the same history entry
        if (item.hash && item.kind !== 'episode') params.set('downloadHash', item.hash.toLowerCase());
        params.set('resume', '1');
        if (fromStart) params.set('fromStart', '1');
        navigate(`/watch-file?${params.toString()}`);
        return;
    }
    // Nothing to play from here: the movie's dialog lets it be started again
    if (item.movie) dispatch(openModal('movie'));
};
