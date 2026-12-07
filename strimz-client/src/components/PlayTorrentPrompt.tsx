import React, { useEffect, useState } from 'react';
import Dialog from './Dialog';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectPlayTorrentPrompt } from '@/store/modals/modals.selectors';
import { selectExternalTorrent } from '@/store/movies/movies.selectors';
import Button from './Button';
import { useNavigate } from 'react-router-dom';
import { closeModal } from '@/store/modals/modals.slice';
import { getDownloadInfo, lookupSavedPoster, saveDownloadInfo, saveDownloadPoster } from '@/utils/downloadsCache';
import { findPosterForRelease, releaseTitle } from '@/utils/downloadPoster';
import PosterPlaceholder from './PosterPlaceholder';
import { setExternalTorrent, setAvailableSubtitlesLanguages, setLanguageFiles, setSubtitleLang, setSubtitleFilePath, setSelectedSubtitleFileId, setIsSubtitlesEnabled, setSubtitleDelay, setVttSubtitlesContent } from '@/store/movies/movies.slice';

const PlayTorrentPrompt = () => {
    const isOpen = useAppSelector(selectPlayTorrentPrompt);
    const torrent = useAppSelector(selectExternalTorrent);

    const dispatch = useAppDispatch();
    const navigate = useNavigate();

    // The movie's poster: a torrent from a magnet link brings none, so it is looked up (by IMDb
    // code when the torrent's name has one). undefined while looking.
    const [found, setFound] = useState<{ hash: string; poster: string } | null>(null);
    const savedPoster = torrent ? lookupSavedPoster(torrent.hash, torrent.title) : '';
    const poster = savedPoster || (found && found.hash === torrent?.hash ? found.poster : undefined);

    useEffect(() => {
        if (!isOpen || !torrent || savedPoster) return;
        let cancelled = false;
        findPosterForRelease(torrent.title, torrent.imdbCode)
            .then((result) => {
                if (cancelled) return;
                if (result) saveDownloadPoster(torrent.hash, result);
                setFound({ hash: torrent.hash, poster: result });
            })
            .catch(() => {
                if (!cancelled) setFound({ hash: torrent.hash, poster: '' });
            });
        return () => {
            cancelled = true;
        };
    }, [isOpen, torrent, savedPoster]);

    const parsed = torrent ? releaseTitle(torrent.title) : null;
    const displayTitle = parsed?.title || torrent?.title || '';

    const handleClose = () => {
        dispatch(closeModal('playTorrentPrompt'));
        dispatch(setExternalTorrent(null));
    }

    const handlePlay = () => {
        if (!torrent) return;

        // Clear all subtitle states when playing external torrent
        // We'll fetch subtitles in Controls.tsx if imdbCode is available
        dispatch(setAvailableSubtitlesLanguages([]));
        dispatch(setLanguageFiles({}));
        dispatch(setSubtitleLang(null));
        dispatch(setSelectedSubtitleFileId(null));
        dispatch(setSubtitleFilePath(null));
        dispatch(setIsSubtitlesEnabled(false));
        dispatch(setSubtitleDelay(0));
        dispatch(setVttSubtitlesContent(null));

        // Remember the download, as the movie dialog does: without this, after a restart it isn't
        // restored, and its partial folder looks like a finished file. No catalogue slug: the hash
        // stands in for it (the stream page below uses it too).
        if (!getDownloadInfo(torrent.hash)) {
            saveDownloadInfo(torrent.hash, {
                slug: torrent.hash.toLowerCase(),
                title: torrent.title,
                quality: '',
                size: 0,
                sizeBytes: 0,
                subtitleFilePath: null,
                subtitleLang: null,
                imdbCode: torrent.imdbCode,
                poster: poster || undefined,
                isCompleted: false,
            });
        }

        dispatch(closeModal('playTorrentPrompt'));
        dispatch(closeModal('error'));
        // With its poster, the player, the history and the downloads show it too
        const params = new URLSearchParams({ hash: torrent.hash, title: torrent.title });
        if (poster) {
            params.set('poster', poster);
            params.set('cover', poster);
        }
        navigate(`/stream/${torrent.hash}?${params.toString()}`, {
            state: {
                from: 'external'
            }
        });
    }

  return (
    <Dialog
        isOpen={isOpen && !!torrent}
        size='small'
        title={`Play external torrent?`}
        className='z-40'
    >
        <div className='w-full flex flex-col gap-4 p-2'>
            <p className='text-stone-400 italic'>Do you want to play the following torrent:</p>
            <div className='flex items-start gap-3'>
                {poster ? (
                    <img src={poster} alt='' className='aspect-[2/3] w-20 shrink-0 rounded-sm object-cover bg-stone-800' />
                ) : (
                    <PosterPlaceholder loading={poster === undefined} className='w-20 shrink-0 text-2xl' />
                )}
                <div className='flex min-w-0 flex-col gap-1'>
                    <span className='text-lg font-semibold leading-tight text-white'>
                        {displayTitle}
                        {parsed?.year ? <span className='font-normal text-stone-400'> ({parsed.year})</span> : null}
                    </span>
                    {displayTitle !== torrent?.title && (
                        <span className='break-words text-xs text-stone-400' title={torrent?.title}>{torrent?.title}</span>
                    )}
                </div>
            </div>

            <div className='flex gap-1 items-center justify-end w-full'>
                <Button onClick={handlePlay} className='bg-green-600 hover:bg-green-500'>Yes, continue</Button>
                <Button onClick={handleClose} className='hover:bg-stone-600'>No</Button>
            </div>
        </div>
    </Dialog>
  )
}

export default PlayTorrentPrompt;