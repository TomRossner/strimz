import React, { RefObject } from 'react';
import BackButton from '../BackButton';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { closeModal, openModal } from '@/store/modals/modals.slice';
import Button from '../Button';
import { BsInfoCircle } from 'react-icons/bs';
import MovieInfoPanel from './InfoPanel';
import { selectSelectedTorrent } from '@/store/movies/movies.selectors';
import { setAvailableSubtitlesLanguages, setLanguageFiles, setSubtitleLang, setSelectedSubtitleFileId, setSubtitleFilePath, setIsSubtitlesEnabled, setSubtitleDelay, setVttSubtitlesContent, setSelectedMovie, setExternalTorrent } from '@/store/movies/movies.slice';
import { selectMovieDownloadInfoPanel } from '@/store/modals/modals.selectors';
import { DownloadProgressData } from '@/utils/types';
import { pauseDownload } from '@/services/movies';
import { playingTorrent, qualityFromName } from '@/utils/playingTorrent';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';

interface TopOverlayProps {
    isVisible: boolean;
    title: string;
    videoDimensions: { height: number, width: number };
    downloadInfo: DownloadProgressData | null;
    videoRef: RefObject<HTMLVideoElement>
}

const TopOverlay = ({isVisible, title, videoDimensions: { height }, downloadInfo, videoRef}: TopOverlayProps) => {
    const dispatch = useAppDispatch();
    const isInfoPanelOpen = useAppSelector(selectMovieDownloadInfoPanel);
    const selectedTorrent = useAppSelector(selectSelectedTorrent);
    const [searchParams] = useSearchParams();
    const hash = searchParams.get('hash'); // Get hash from URL params
    // The release being played, not one left over from another quality of the movie
    const quality = playingTorrent(selectedTorrent, hash)?.quality || qualityFromName(downloadInfo?.fileName || title);

    const navigate = useNavigate();
    const location = useLocation();
    const from = location.state?.from;
    
  return (
    <div
        className={`
            absolute
            top-0
            text-lg
            font-medium
            text-white
            transition-all
            duration-300
            py-4
            px-3
            w-full
            flex
            justify-between
            gap-2
            z-[9999]
        `}
        style={{
            background: 'linear-gradient(to bottom, black 0%, transparent 100%)',
            opacity: isVisible ? 1 : 0,
            pointerEvents: isVisible ? 'all' : 'none',
            willChange: 'opacity',
            height: `${height as number * 0.15}px`,
        }}
    >
        <p className='flex items-start gap-2'>
            <BackButton
                cb={async () => {
                    const video = videoRef.current;
                    const playingInPip = !!video && document.pictureInPictureElement === video;

                    if (video && !playingInPip) {
                        video.pause();
                        video.src = "";
                        video.load();
                    }

                    if (!playingInPip) {
                    // Reset all subtitle states when quitting player
                    dispatch(setAvailableSubtitlesLanguages([]));
                    dispatch(setLanguageFiles({}));
                    dispatch(setSubtitleLang(null));
                    dispatch(setSelectedSubtitleFileId(null));
                    dispatch(setSubtitleFilePath(null));
                    dispatch(setIsSubtitlesEnabled(false));
                    dispatch(setSubtitleDelay(0));
                    dispatch(setVttSubtitlesContent(null));
                    if (from === '/downloads') {
                        dispatch(setSelectedMovie(null));
                    }

                    const downloadHash = hash || downloadInfo?.hash;
                    if (downloadHash) {
                        try {
                            await pauseDownload(downloadHash);
                        } catch (error) {
                            console.error('Error pausing download:', error);
                        }
                    }
                    }

                    if (from === '/') {
                        navigate('/', {
                            state: {
                                from: '/stream/:slug'
                            }
                        });
                        dispatch(openModal('movie'));
                    } else if (from === 'external') {
                        if (!playingInPip) dispatch(setExternalTorrent(null));
                        navigate('/');
                    } else {
                        navigate(-1);
                    }
                }}
            />
            {title}
        </p>

        <div className='flex gap-4'>
            {quality && (
                <span>{quality === '2160p' ? '4K' : quality}</span>
            )}

            {/* Only show info button if we have download info (torrent-based download) */}
            {downloadInfo && (
                <Button
                    title='Info'
                    onClick={() => isInfoPanelOpen ? dispatch(closeModal('movieDownloadInfo')) : dispatch(openModal('movieDownloadInfo'))}
                    className='w-9 h-9 bg-transparent aspect-square justify-center p-0 text-white text-2xl hover:bg-stone-800 duration-200 cursor-pointer'
                >
                    <BsInfoCircle />
                </Button>
            )}
        </div>

        <MovieInfoPanel
            isOpen={isInfoPanelOpen}
            downloadInfo={downloadInfo}
        />
    </div>
  )
}

export default TopOverlay;