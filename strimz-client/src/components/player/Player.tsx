import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectSocket } from '@/store/socket/socket.selectors';
import { Cue, DownloadProgressData, Torrent } from '@/utils/types';
import React, { RefObject, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { releaseVideo } from '@/utils/media';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import Page from '../Page';
import Container from '../Container';
import LoadingScreen from '../LoadingScreen';
import { twMerge } from 'tailwind-merge';
import '../../styles/playbackRangeInput.css';
import '../../styles/volumeRangeInput.css';
import Controls from './Controls';
import { selectMovie, selectSubtitleFilePath, selectSubtitleLang, selectIsSubtitlesEnabled, selectSubtitleDelay, selectSubtitleRate, selectSelectedSubtitleFileId } from '@/store/movies/movies.selectors';
import { selectMovieDownloadInfoPanel, selectSubtitleColorPicker, selectSubtitlesSelectorTab, selectSubtitlesSizeModal } from '@/store/modals/modals.selectors';
import { setIsSubtitlesEnabled, setVttSubtitlesContent, setAvailableSubtitlesLanguages, setSubtitleLang, setSubtitleFilePath, setSubtitleDelay, setSubtitleRate, setSelectedMovie, setSelectedSubtitleFileId, setSelectedTorrent, setLanguageFiles, setExternalTorrent, setSubtitlesSize } from '@/store/movies/movies.slice';
import { API_URL, PLAYER_CONTROLS_KEY_BINDS, SKIP_BACK_SECONDS, SKIP_FORWARD_SECONDS } from '@/utils/constants';
import TopOverlay from './TopOverlay';
import ShortcutActionDisplay from './ShortcutActionDisplay';
import throttle from 'lodash.throttle';
import { getSubtitleMetadata } from '@/utils/detectLanguage';
import Subtitles from './Subtitles';
import { pauseDownload } from '@/services/movies';
import { openModal } from '@/store/modals/modals.slice';
import { updatePlaybackPosition, getPlaybackPosition, lookupSavedPoster, getDownloadInfo, saveDownloadPoster } from '@/utils/downloadsCache';
import { byHealth } from '@/utils/torrentHealth';
import { getPlayerPrefs, savePlayerPrefs, subscribePlayerPrefs } from '@/services/playerPrefs';
import { leavePictureInPicture, setPipActive } from '@/services/pip';
import { findHistoryEntry, getLibrarySnapshot, isMostlyWatched, markWatched, recordWatchProgress, WatchedSubtitle } from '@/services/library';
import { selectSettings } from '@/store/settings/settings.selectors';
import { getDefaultSubtitlesPath } from '@/services/subtitles';
import { RxCross2 } from 'react-icons/rx';
import { parseVTTToCues } from '@/utils/subtitles';
import PlayNextOverlay from './PlayNextOverlay';
import { getMovieSuggestions } from '@/services/suggestions';
import { Movie } from '../MovieCard';
import { findPosterForRelease, releaseTitle } from '@/utils/downloadPoster';
import { selectSubtitlesSize } from '@/store/movies/movies.selectors';
import { useAudioTranscode } from './useAudioTranscode';
import { useCastSession } from './useCastSession';
import type { CastSubtitles } from '@/services/cast';
import CastingScreen from './CastingScreen';
import { useSubtitleAutoSync } from './useSubtitleAutoSync';
import { usePictureRect } from './usePictureRect';
import SubtitleSyncToast from './SubtitleSyncToast';
import { getPopcornGame, usePopcornGame, usePopcornWait } from '@/utils/popcornGame';
import PlayWhileWaitingButton from '../popcorn/PlayWhileWaitingButton';

const coverOf = (movie: { large_cover_image?: string; medium_cover_image?: string; small_cover_image?: string }) =>
    movie.large_cover_image || movie.medium_cover_image || movie.small_cover_image || '';

const sameTitle = (left: string, right: string) =>
    left.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === right.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const pickTorrent = (torrents: Torrent[]) => {
    const playable = torrents.filter((torrent) => torrent.hash);
    const order = ['1080p', '720p', '2160p', '1080p.x265', '480p'];
    for (const quality of order) {
        const match = playable.find((torrent) => torrent.quality === quality);
        if (match) return match;
    }
    return playable.sort(byHealth)[0];
};

const filePathFromSrc = (src: string | null) => {
    if (!src) return '';
    try {
        return new URL(src).searchParams.get('path') || '';
    } catch {
        const match = src.match(/[?&]path=([^&]+)/);
        return match ? decodeURIComponent(match[1]) : '';
    }
};

const moviesFromResponse = (data: { data?: { movies?: Movie[] }; movies?: Movie[] } | Movie[]) => {
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.data?.movies)) return data.data.movies;
    if (Array.isArray(data?.movies)) return data.movies;
    return [];
};

const {
    PLAY_PAUSE,
    MUTE_UNMUTE,
    SEEK_BACKWARD,
    SEEK_FORWARD,
    TOGGLE_FULLSCREEN,
    TOGGLE_SUBTITLES,
    VOLUME_DOWN,
    VOLUME_UP
} = PLAYER_CONTROLS_KEY_BINDS;

const Player = ({ src }: React.VideoHTMLAttributes<HTMLVideoElement>) => {
    const [searchParams] = useSearchParams();
    const hash = searchParams.get('hash');
    const poster = searchParams.get('poster');
    const cover = searchParams.get('cover');
    const title = searchParams.get('title');
    const watchKey = searchParams.get('watchKey');
    const isEpisode = searchParams.get('kind') === 'episode';
    const filePath = filePathFromSrc(searchParams.get('src'));
    // A completed download played from disk carries its torrent hash in `downloadHash` (not `hash`,
    // which turns on streaming: socket progress, pausing the torrent...). Keying the watch progress
    // by that hash keeps one history entry per movie, whether it is streamed or played from disk.
    const downloadHash = searchParams.get('downloadHash');
    // "Watch again": start at the beginning instead of where the movie was left
    const fromStart = searchParams.get('fromStart') === '1';
    const identityHash = (hash || downloadHash)?.toLowerCase() || null;
    const progressKey = (isEpisode && watchKey) ? watchKey : (identityHash || (filePath ? `file:${filePath}` : ''));
    const { slug } = useParams();
    const playerPrefs = useSyncExternalStore(subscribePlayerPrefs, getPlayerPrefs);
    const dispatch = useAppDispatch();

    const [isReadyToPlay, setIsReadyToPlay] = useState<boolean>(false);
    // The playing video's first frame is in: it fades in then
    const [isVideoShown, setIsVideoShown] = useState<boolean>(false);
    const [playbackError, setPlaybackError] = useState('');
    const [isPlaying, setIsPlaying] = useState<boolean>(false);
    // The movie stopped to buffer while playing (waiting, until it can play again)
    const [isStalled, setIsStalled] = useState(false);

    // Popcorn Catch, opened while waiting for this movie: the movie stays paused under it, and
    // goes on when the game closes. A stall counts as a wait, so the game says when it's over.
    const popcornGame = usePopcornGame();
    const isGameOverMovie = popcornGame.open && popcornGame.origin === 'player';
    // A wait until the player's own video can play: the preload being ready isn't enough, the
    // player's video loads the movie again, which takes a moment. The game says "ready" only then.
    const [isPlayerVideoReady, setIsPlayerVideoReady] = useState(false);
    usePopcornWait(!isPlayerVideoReady || isStalled);
    const resumeAfterGameRef = useRef(false);
    useEffect(() => {
        const video = videoRef.current;
        if (isGameOverMovie) {
            resumeAfterGameRef.current = true;
            video?.pause();
        } else if (resumeAfterGameRef.current) {
            resumeAfterGameRef.current = false;
            video?.play().catch(() => {});
        }
    }, [isGameOverMovie]);

    const [parsedSubtitles, setParsedSubtitles] = useState<Cue[]>([]);
    const [currentSubtitle, setCurrentSubtitle] = useState<string>('');

    const socket = useAppSelector(selectSocket);

    const videoRef = useRef<HTMLVideoElement | null>(null);
    
    const [isControlsShown, setControlsVisible] = useState<boolean>(false);
    // Hidden under Popcorn Catch: the top bar sits above everything (z 9999) and would take the
    // clicks meant for the game's own buttons
    const controlsVisible = isControlsShown && !isGameOverMovie;
    const [currentTime, setCurrentTime] = useState<number>(0);
    const [duration, setDuration] = useState<number>(0);
    const [playbackWidth, setPlaybackWidth] = useState<number>(0);
    const [isMuted, setIsMuted] = useState<boolean>(() => getPlayerPrefs().muted);
    const [playbackSrc, setPlaybackSrc] = useState(src || '');
    const [showPlayNext, setShowPlayNext] = useState(false);
    const [mediaFiles, setMediaFiles] = useState<{ name: string; path: string }[]>([]);
    const [activeFile, setActiveFile] = useState<string | null>(null);
    const [suggestionMovies, setSuggestionMovies] = useState<Movie[]>([]);
    const [finishedMovie, setFinishedMovie] = useState<{ title: string; year?: number; poster?: string } | null>(null);
    const [videoDimensions, setVideoDimensions] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

    const containerRef = useRef<HTMLDivElement>(null);

    const mouseMoveTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const isSubtitlesSizeModalOpen = useAppSelector(selectSubtitlesSizeModal);

    const isSubtitlesEnabled = useAppSelector(selectIsSubtitlesEnabled);
    const hasSubtitles = useAppSelector(selectSubtitleFilePath);
    const subtitleDelay = useAppSelector(selectSubtitleDelay);
    const subtitleRate = useAppSelector(selectSubtitleRate);
    const subtitlesSize = useAppSelector(selectSubtitlesSize);
    const subtitleLangForPrefs = useAppSelector(selectSubtitleLang);
    const movie = useAppSelector(selectMovie);

    const isInfoPanelOpen = useAppSelector(selectMovieDownloadInfoPanel);

    const [hasUsedKeyboardShortcut, setHasUsedKeyboardShortcut] = useState<boolean>(false);
    const keyboardShortcutTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const [keyboardShortcut, setKeyboardShortcut] = useState<string | null>(null);

    const subtitlesSelectorTabOpen = useAppSelector(selectSubtitlesSelectorTab);
    const isColorPickerOpen = useAppSelector(selectSubtitleColorPicker);

    const [downloadInfo, setDownloadInfo] = useState<DownloadProgressData | null>(null);
    const bufferWidth = downloadInfo ? Number((downloadInfo.progress * 100).toFixed(2)) : 0;

    const navigate = useNavigate();
    const location = useLocation();
    const from = location.state?.from;

    const toggleFullscreen = () => {
        const container = containerRef.current;

        if (!container) return;

        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            container.requestFullscreen();
        }
    }

    const renderSubtitles = useCallback(() => {
        if (!videoRef.current) return;

        const currentTime = videoRef.current.currentTime;
        const adjustedTime = currentTime * subtitleRate + subtitleDelay;
        // Several cues can be active at once (e.g. a sign and dialogue): show all of them.
        // The end is exclusive so back-to-back cues don't both show at the boundary.
        const activeTexts: string[] = [];

        for (const cue of parsedSubtitles) {
            if (adjustedTime >= cue.start && adjustedTime < cue.end) {
                activeTexts.push(cue.text);
            }
        }
        const currentSubtitleText = activeTexts.join('\n');

        setCurrentSubtitle(prev => {
            if (prev !== currentSubtitleText) {
                return currentSubtitleText;
            }
            return prev;
        });
    }, [parsedSubtitles, subtitleDelay, subtitleRate]);

    // Subtitles follow the video frame by frame instead of the throttled timeupdate event
    // (up to ~250ms late, and silent while paused). The loop also picks the cues up right
    // away after switching files or changing the delay, even when paused or after a seek.
    useEffect(() => {
        if (!parsedSubtitles.length) {
            setCurrentSubtitle('');
            return;
        }

        let frame = 0;
        const tick = () => {
            renderSubtitles();
            frame = requestAnimationFrame(tick);
        };
        tick();

        return () => cancelAnimationFrame(frame);
    }, [parsedSubtitles, renderSubtitles]);

    // Subtitles in use, saved with the watch progress so resuming the movie brings them back
    const isResume = searchParams.get('resume') === '1';
    const settings = useAppSelector(selectSettings);
    const activeSubtitlePath = useAppSelector(selectSubtitleFilePath);
    const activeSubtitleLang = useAppSelector(selectSubtitleLang);
    const activeSubtitleFileId = useAppSelector(selectSelectedSubtitleFileId);
    const subtitleRecord = useMemo<WatchedSubtitle | null>(() => activeSubtitlePath ? {
        path: activeSubtitlePath,
        fileName: activeSubtitlePath.split(/[\\/]/).pop() || '',
        lang: activeSubtitleLang,
        fileId: activeSubtitleFileId,
        delay: subtitleDelay,
        ...(subtitleRate !== 1 ? { rate: subtitleRate } : {}),
    } : null, [activeSubtitlePath, activeSubtitleLang, activeSubtitleFileId, subtitleDelay, subtitleRate]);
    // What progress saves write as the subtitles, following what the user does:
    // - undefined: nothing picked in this playback, the saved subtitles are kept
    // - a file: picked (or restored), with its delay
    // - null: removed with the X
    // The subtitle state being cleared for any other reason is not a choice and is not saved:
    // leaving the player clears it while the player is still mounted, and its last progress
    // save would otherwise erase the subtitles to restore next time.
    const savedSubtitleRef = useRef<WatchedSubtitle | null | undefined>(undefined);
    const [subtitleNotice, setSubtitleNotice] = useState<string | null>(null);

    const lastDurationRef = useRef(0);
    const throttledHandleTimeUpdate = useRef<((e: React.SyntheticEvent<HTMLVideoElement>) => void) | null>(null);
    const throttledSavePlaybackPosition = useRef<(((currentTime: number) => void) & { flush: () => void }) | null>(null);

    useEffect(() => {
        throttledHandleTimeUpdate.current = throttle((e: React.SyntheticEvent<HTMLVideoElement>) => {
            const video = e.currentTarget;

            if (!video) return;

            setCurrentTime(video.currentTime);
            setDuration(video.duration);
            setPlaybackWidth((video.currentTime / video.duration) * 100);
            
            // Save playback position periodically (throttled to avoid excessive writes)
            if (progressKey && video.currentTime > 0 && !video.paused) {
                throttledSavePlaybackPosition.current?.(video.currentTime);
            }
        }, 250);
        
        // Throttled function to save playback position (save every 5 seconds)
        const saveProgress = throttle((currentTime: number) => {
            if (!progressKey || currentTime <= 0) return;
            if (identityHash) updatePlaybackPosition(identityHash, currentTime);
            const video = videoRef.current;
            const liveDuration = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
            if (liveDuration > 0) lastDurationRef.current = liveDuration;
            const duration = liveDuration || lastDurationRef.current;
            const playingMovie = !isEpisode && movie && (
                (slug && movie.slug === slug) || (title && movie.title === title)
            ) ? movie : null;
            const folderName = filePath.split(/[\\/]/).filter(Boolean).slice(-2, -1)[0];
            recordWatchProgress({
                key: progressKey,
                title: title || playingMovie?.title || 'Untitled',
                poster: isEpisode
                    ? (poster || '')
                    : (playingMovie?.medium_cover_image || playingMovie?.large_cover_image || playingMovie?.small_cover_image || cover || poster || lookupSavedPoster(title, identityHash, folderName) || ''),
                year: isEpisode ? undefined : playingMovie?.year,
                slug,
                hash: identityHash || undefined,
                position: currentTime,
                duration,
                watched: isMostlyWatched({ position: currentTime, duration }),
                kind: isEpisode ? 'episode' : 'movie',
                movie: playingMovie,
                fileName: filePath || undefined,
                ...(savedSubtitleRef.current !== undefined ? { subtitle: savedSubtitleRef.current } : {}),
            });
        }, 5000);
        throttledSavePlaybackPosition.current = saveProgress;
        return () => {
            saveProgress.flush();
            saveProgress.cancel();
        };
    }, [identityHash, title, movie, poster, cover, slug, progressKey, isEpisode, filePath]);

    // Note: Playback position restoration is handled in onLoadedMetadata handler on the video element
    // This ensures it happens at the right time after the video metadata is loaded

    const handleSkipForward = () => {
        if (!videoRef.current || !videoRef.current.duration) return;
        const newTime = Math.min(videoRef.current.currentTime + SKIP_FORWARD_SECONDS, videoRef.current.duration);
        videoRef.current.currentTime = newTime;
    }

    const handleSkipBackward = () => {
        if (!videoRef.current) return;
        const newTime = Math.max(videoRef.current.currentTime - SKIP_BACK_SECONDS, 0);
        videoRef.current.currentTime = newTime;
    }

    // The controls stay while the cast list is open (waiting for TVs, the pointer still) and while
    // casting (the player is the TV's remote: there is no picture to uncover). Set below.
    const keepControlsRef = useRef(false);

    const handleMouseMove = useCallback(() => {
        setControlsVisible(true);
        
        if (isSubtitlesSizeModalOpen || isInfoPanelOpen || subtitlesSelectorTabOpen || keepControlsRef.current) return;

        if (mouseMoveTimeoutRef.current) clearTimeout(mouseMoveTimeoutRef.current);

        mouseMoveTimeoutRef.current = setTimeout(() => {
            if (isSubtitlesSizeModalOpen || isInfoPanelOpen || subtitlesSelectorTabOpen || keepControlsRef.current) return;
            setControlsVisible(false);
        }, 2000);
    }, [isSubtitlesSizeModalOpen, isInfoPanelOpen, subtitlesSelectorTabOpen]);

    useEffect(() => {
        if (videoRef.current) {
            if (isPlaying) {
                videoRef.current?.play().catch(console.error);
            } else videoRef.current?.pause();
        }
    }, [isPlaying, videoRef]);

    const throttledSetDownloadInfo = useRef(
        throttle((data: DownloadProgressData) => {
            setDownloadInfo(data);
        }, 500)
    ).current;

    useEffect(() => {
        // Only listen to socket events if we have a hash (torrent-based download)
        // File-only downloads don't have hash and don't emit socket events
        if (!socket?.id || !hash) {
            // For file-only downloads, set downloadInfo to null
            if (!hash) {
                setDownloadInfo(null);
            }
            return;
        }

        const handleProgress = (data: DownloadProgressData) => {
            if (data.hash.toLowerCase() === hash.toLowerCase()) {
                throttledSetDownloadInfo({
                    ...data,
                    downloaded: data.downloaded ?? downloadInfo?.downloaded ?? 0,
                    length: data.length ?? downloadInfo?.length,
                    peers: data.peers ?? downloadInfo?.peers ?? 0,
                    timeRemaining: data.timeRemaining ?? downloadInfo?.timeRemaining ?? 0,
                    fileName: data.fileName || downloadInfo?.fileName || '',
                    done: data.done ?? downloadInfo?.done ?? false,
                    paused: data.paused ?? downloadInfo?.paused ?? false,
                    progress: data.progress ?? downloadInfo?.progress ?? 0,
                    speed: data.speed ?? downloadInfo?.speed ?? 0,
                    slug: data.slug || downloadInfo?.slug || '',
                    url: data.url || downloadInfo?.url || '',
                } satisfies DownloadProgressData);
            }
        }

        socket.on('downloadProgress', handleProgress);
        socket.on('downloadDone', handleProgress);

        return () => {
            socket.off('downloadProgress', handleProgress);
            socket.off('downloadDone', handleProgress);
        }
    }, [
        socket,
        hash,
        throttledSetDownloadInfo,
        downloadInfo?.downloaded,
        downloadInfo?.peers,
        downloadInfo?.timeRemaining,
        downloadInfo?.done,
        downloadInfo?.fileName,
        downloadInfo?.paused,
        downloadInfo?.progress,
        downloadInfo?.speed,
        downloadInfo?.slug,
        downloadInfo?.url,
    ]);

    useEffect(() => {
        window.addEventListener('mousemove', handleMouseMove);
        // A click is activity too: clicking the skip buttons again and again with a still mouse
        // must not let the controls hide under the pointer
        window.addEventListener('pointerdown', handleMouseMove);

        return () => {
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('pointerdown', handleMouseMove);
            if (mouseMoveTimeoutRef.current) clearTimeout(mouseMoveTimeoutRef.current);
        }
    }, [handleMouseMove]);

    const adjustVolume = (video: HTMLVideoElement, delta: number) => {
        const newVolume = Math.min(Math.max(video.volume + delta, 0), 1);
        video.volume = Math.round(newVolume * 100) / 100;
    }

    const handleKeyDown = useCallback((e: KeyboardEvent) => {
        const video = videoRef.current;

        if (!video || isSubtitlesSizeModalOpen) return;
        // Typing in a field (e.g. the subtitle delay) must not seek, change volume or pause
        const target = e.target as HTMLElement | null;
        if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) {
            const inputType = target.tagName === 'INPUT' ? (target as HTMLInputElement).type : '';
            const isTextField = target.tagName !== 'INPUT' || !['checkbox', 'radio', 'range', 'button'].includes(inputType);
            if (isTextField) return;
            // A focused slider (e.g. the subtitle size) uses the arrow keys itself
            if (inputType === 'range' && e.key.startsWith('Arrow')) return;
        }
        if (
            document.pictureInPictureElement &&
            !location.pathname.startsWith('/stream/') &&
            !location.pathname.startsWith('/watch-file')
        ) {
            return;
        }

        switch (e.key) {
            case PLAY_PAUSE:
                e.preventDefault();
                setIsPlaying(prev => !prev);
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case TOGGLE_FULLSCREEN:
                e.preventDefault();
                toggleFullscreen();
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case SEEK_BACKWARD:
                e.preventDefault();
                handleSkipBackward();
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case SEEK_FORWARD:
                e.preventDefault();
                handleSkipForward();
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case VOLUME_UP:
                e.preventDefault();
                adjustVolume(video, 0.01);
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case VOLUME_DOWN:
                e.preventDefault();
                adjustVolume(video, -0.01);
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case MUTE_UNMUTE:
                e.preventDefault();
                setIsMuted(prev => !prev);
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            case TOGGLE_SUBTITLES:
                e.preventDefault();
                dispatch(setIsSubtitlesEnabled(hasSubtitles ? !isSubtitlesEnabled : isSubtitlesEnabled));
                setHasUsedKeyboardShortcut(true);
                setKeyboardShortcut(e.key);
                break;
            default:
                return;
        }
    }, [
        isSubtitlesSizeModalOpen,
        isSubtitlesEnabled,
        dispatch,
        hasSubtitles,
        location.pathname,
    ]);

    useEffect(() => {
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [handleKeyDown]);

    useEffect(() => {
        if (hasUsedKeyboardShortcut) {
            if (keyboardShortcutTimeoutRef.current) clearTimeout(keyboardShortcutTimeoutRef.current);

            keyboardShortcutTimeoutRef.current = setTimeout(() => {
                setHasUsedKeyboardShortcut(false);
            }, 2000);
        }
    }, [hasUsedKeyboardShortcut]);

    const subtitleLang = useAppSelector(selectSubtitleLang);
    const subtitleFilePath = useAppSelector(selectSubtitleFilePath);
    const selectedSubtitleFileId = useAppSelector(selectSelectedSubtitleFileId);

    useEffect(() => {
        const stored = getPlayerPrefs();
        dispatch(setSubtitlesSize(stored.subtitleSize));
        dispatch(setSubtitleDelay(stored.subtitleDelay));
        if (!subtitleLangForPrefs && stored.subtitleLang) {
            dispatch(setSubtitleLang(stored.subtitleLang));
        }
    }, [dispatch]);

    const skipPrefsSave = useRef(true);
    useEffect(() => {
        if (skipPrefsSave.current) {
            skipPrefsSave.current = false;
            return;
        }
        savePlayerPrefs({
            subtitleLang: subtitleLangForPrefs,
            subtitleSize: subtitlesSize,
            subtitleDelay,
            muted: isMuted,
        });
    }, [subtitleLangForPrefs, subtitlesSize, subtitleDelay, isMuted]);

    useEffect(() => {
        const toggle = () => {
            const video = videoRef.current;
            if (!video) return;
            if (video.paused) void video.play();
            else video.pause();
        };
        window.electronAPI.onMediaPlayPause(toggle);
        if ('mediaSession' in navigator) {
            navigator.mediaSession.setActionHandler('play', () => void videoRef.current?.play());
            navigator.mediaSession.setActionHandler('pause', () => videoRef.current?.pause());
        }
        return () => window.electronAPI.offMediaPlayPause();
    }, []);

    useEffect(() => {
        if (!hash) return;
        window.electronAPI.saveSetting('lastSession', {
            pathname: location.pathname,
            search: location.search,
        });
    }, [hash, location.pathname, location.search]);

    // The hidden video that loads the start of the movie while the waiting screen shows
    const preloadVideoRef = useRef<HTMLVideoElement>(null);

    // Once the player's video has its metadata: apply the volume and speed, and go back to where
    // the movie was left. Run by loadedmetadata or, if that came too early, by the check below;
    // once per source either way, so a later check doesn't seek back.
    // Keyed by the source played, not the element's: converting the audio swaps the element's
    // source at each jump, and going back to where the movie was left each time would undo it
    const metadataHandledForRef = useRef<string | null>(null);
    const handleLoadedMetadataRef = useRef(() => {});
    handleLoadedMetadataRef.current = () => {
        const video = videoRef.current;
        if (!video || metadataHandledForRef.current === playbackSrc) return;
        metadataHandledForRef.current = playbackSrc;
        const stored = getPlayerPrefs();
        video.volume = stored.volume / 100;
        video.playbackRate = stored.playbackRate || 1;
        if (!activeFile && progressKey && !fromStart) {
            const cachedPosition = identityHash ? getPlaybackPosition(identityHash) : null;
            const historyItem = getLibrarySnapshot().history.find((entry) => entry.key === progressKey);
            const historyPosition = historyItem && historyItem.position > 5 && !isMostlyWatched(historyItem)
                ? Math.max(0, historyItem.position - 5)
                : null;
            const savedPosition = cachedPosition ?? historyPosition;
            if (savedPosition !== null && savedPosition > 0 && video.duration && savedPosition < video.duration) {
                video.currentTime = savedPosition;
            }
        }
    };

    // Each video stops downloading once it leaves the page (see releaseVideo): the preload when
    // the movie is ready or the source changes, the player's video when the player closes.
    // Captured when set up: by the time a cleanup runs, React has already cleared the refs.
    // A video starts loading as soon as React creates it, before React puts it in the page, and
    // React drops the events it fires until then. A file from disk loads that fast: canplay and
    // loadedmetadata had come and gone, and the poster stayed up for good. So once the video is
    // in the page, what it already reached is checked here as well as in its event handlers.
    useEffect(() => {
        if (isReadyToPlay) return;
        const preload = preloadVideoRef.current;
        if (preload?.error) setPlaybackError('This file could not be played.');
        else if (preload && preload.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) setIsReadyToPlay(true);
        return () => releaseVideo(preload);
    }, [isReadyToPlay, src]);

    useEffect(() => {
        if (!isReadyToPlay) return;
        const video = videoRef.current;
        if (video && video.readyState >= HTMLMediaElement.HAVE_METADATA) handleLoadedMetadataRef.current();
        if (video && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) setIsPlayerVideoReady(true);
        // Same as above for the fade-in: canplay or playing may have come before React listened.
        // And whatever happens, the video never stays invisible for more than a few seconds.
        if (video && !video.seeking && (!video.paused || video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA)) {
            setIsVideoShown(true);
        }
        const fallback = setTimeout(() => setIsVideoShown(true), 3000);
        return () => {
            clearTimeout(fallback);
            releaseVideo(video);
        };
    }, [isReadyToPlay]);

    // A new source starts over, reset while rendering rather than in an effect: an effect also
    // runs on mount, and would undo a canplay that came before it.
    const [shownSrc, setShownSrc] = useState(src);
    if (src !== shownSrc) {
        setShownSrc(src);
        setPlaybackSrc(src || '');
        setActiveFile(null);
        setShowPlayNext(false);
        setIsReadyToPlay(false);
        setIsVideoShown(false);
        setIsStalled(false);
        setIsPlayerVideoReady(false);
        setPlaybackError('');
    }

    // Playing on a TV: the player becomes its remote control, see useCastSession
    const castTitle = releaseTitle(title || '').title || title || movie?.title || '';
    // What the TV shows as subtitles: the player's, while they are on
    const castSubtitles = useMemo<CastSubtitles | null>(() => (isSubtitlesEnabled && parsedSubtitles.length ? {
        cues: parsedSubtitles,
        delay: subtitleDelay,
        rate: subtitleRate,
        language: subtitleLangForPrefs || null,
        style: {
            color: playerPrefs.subtitleColor,
            background: playerPrefs.subtitleBackground,
            font: playerPrefs.subtitleFont,
            size: subtitlesSize,
        },
    } : null), [isSubtitlesEnabled, parsedSubtitles, subtitleDelay, subtitleRate, subtitleLangForPrefs,
        playerPrefs.subtitleColor, playerPrefs.subtitleBackground, playerPrefs.subtitleFont, subtitlesSize]);
    const cast = useCastSession(videoRef, {
        src: playbackSrc,
        title: castTitle,
        poster: cover || poster || undefined,
        subtitles: castSubtitles,
    });
    // Audio the player can't decode (DTS, AC3...) is converted by the server, see useAudioTranscode.
    // Not while casting: the TV reads the movie itself
    const audioTranscode = useAudioTranscode(videoRef, playbackSrc, isReadyToPlay && !cast.isCasting);
    const [isCastMenuOpen, setIsCastMenuOpen] = useState(false);
    keepControlsRef.current = isCastMenuOpen || cast.isCasting;
    useEffect(() => {
        if (isCastMenuOpen || cast.isCasting) setControlsVisible(true);
    }, [isCastMenuOpen, cast.isCasting]);
    // Subtitles lined up with the dialogue: started from the subtitles panel, its result shows over the video
    const subtitleAutoSync = useSubtitleAutoSync(videoRef, playbackSrc, parsedSubtitles);
    const pictureRect = usePictureRect(videoRef, containerRef, playbackSrc, isReadyToPlay);
    const [dismissedAudioNoticeFor, setDismissedAudioNoticeFor] = useState<string | null>(null);
    const showAudioNotice = audioTranscode.failed && dismissedAudioNoticeFor !== playbackSrc;

    useEffect(() => {
        if (!activeFile || !videoRef.current) return;
        videoRef.current.load();
        void videoRef.current.play();
    }, [playbackSrc, activeFile]);

    useEffect(() => {
        if (!hash) return;
        axios.get(`${API_URL}/stream/files/${hash}`)
            .then(({ data }) => setMediaFiles(data.files || []))
            .catch(() => setMediaFiles([]));
    }, [hash]);

    useEffect(() => {
        let cancelled = false;
        const parsed = releaseTitle(title || '');
        const displayTitle = parsed.title || title || movie?.title || 'Movie';

        const playingMatches = (candidate: Movie | null | undefined) => {
            if (!candidate) return false;
            if (slug && candidate.slug === slug) return true;
            return sameTitle(candidate.title, displayTitle);
        };

        const applyFinished = (candidate?: Movie | null) => {
            if (cancelled) return;
            const knownPoster = (candidate ? coverOf(candidate) : '') || cover || poster || lookupSavedPoster(title, identityHash);
            setFinishedMovie({
                title: candidate?.title || displayTitle,
                year: candidate?.year || parsed.year,
                poster: knownPoster || '',
            });
            // Not in the catalogue (e.g. from a magnet link): look one up, by IMDb code if known
            if (!knownPoster && !isEpisode && title) {
                const imdbCode = identityHash ? getDownloadInfo(identityHash)?.imdbCode : undefined;
                void findPosterForRelease(title, imdbCode).then((found) => {
                    if (cancelled || !found) return;
                    if (identityHash) saveDownloadPoster(identityHash, found);
                    setFinishedMovie((current) => (current ? { ...current, poster: found } : current));
                });
            }
        };

        const loadNext = async () => {
            setSuggestionMovies([]);
            let playing = playingMatches(movie) ? movie : null;

            if (!playing && displayTitle.length > 1 && !isEpisode) {
                try {
                    const response = await axios.get(`${API_URL}/movies`, {
                        params: {
                            query_term: displayTitle,
                            limit: 8,
                            page: 1,
                            quality: 'All',
                            minimum_rating: 0,
                        },
                    });
                    const found = moviesFromResponse(response.data);
                    const exact = found.filter((entry) => sameTitle(entry.title, displayTitle));
                    playing = (parsed.year ? exact.find((entry) => Number(entry.year) === parsed.year) : exact[0]) || exact[0] || null;
                    // The player may have been closed while the search was in flight. Writing the
                    // movie then would leak it (and its subtitles) into the next playback.
                    if (cancelled) return;
                    if (playing && playing.id !== movie?.id) {
                        dispatch(setSelectedMovie(playing));
                    }
                } catch (error) {
                    console.error(error);
                }
            }

            applyFinished(playing);
            if (!playing?.id || isEpisode) {
                setSuggestionMovies([]);
                return;
            }

            try {
                const response = await getMovieSuggestions(String(playing.id));
                const playingGenres = new Set(playing.genres || []);
                const suggestions = moviesFromResponse(response.data)
                    .filter((entry) => String(entry.id) !== String(playing?.id) && !sameTitle(entry.title, playing?.title || ''));
                const ranked = suggestions
                    .map((entry) => ({
                        movie: entry,
                        torrent: pickTorrent((entry.torrents || []) as Torrent[]),
                        shared: (entry.genres || []).filter((genre) => playingGenres.has(genre)).length,
                    }))
                    .filter((entry) => entry.torrent?.hash)
                    .sort((a, b) => b.shared - a.shared);
                if (cancelled) return;
                setSuggestionMovies(ranked.map((entry) => entry.movie));
            } catch (error) {
                console.error(error);
                if (!cancelled) setSuggestionMovies([]);
            }
        };

        void loadNext();
        return () => {
            cancelled = true;
        };
    }, [movie, slug, title, cover, poster, isEpisode, identityHash, dispatch]);
    
    // Subs Metadata: { lang, label }
    const subsMetadata = useMemo(() => subtitleLang ? getSubtitleMetadata(subtitleLang as string) : undefined, [subtitleLang]);

    // Convert SRT subtitle file to VTT when subtitleFilePath changes
    useEffect(() => {
        // A slower conversion of a previous file must never overwrite a newer one.
        let cancelled = false;

        const convertSubtitleToVTT = async () => {
            if (!subtitleFilePath) {
                dispatch(setVttSubtitlesContent(null));
                return;
            }

            try {
                // The language is optional: text direction is derived from the subtitle text itself.
                const lang = subsMetadata?.lang || subtitleLang || '';
                const vttText = await window.electronAPI.convertSRTtoVTT(subtitleFilePath, lang);
                if (cancelled) return;
                dispatch(setVttSubtitlesContent(vttText || null));
            } catch (error) {
                if (cancelled) return;
                console.error('Error converting subtitle to VTT:', error);
                dispatch(setVttSubtitlesContent(null));
            }
        };

        convertSubtitleToVTT();
        return () => {
            cancelled = true;
        };
    }, [subtitleFilePath, subtitleLang, subsMetadata?.lang, dispatch]);

    // Update video dimensions when video element resizes
    useEffect(() => {
        if (!isReadyToPlay) return;
        
        const video = videoRef.current;
        if (!video) return;

        const updateDimensions = () => {
            if (video) {
                const width = video.clientWidth || 0;
                const height = video.clientHeight || 0;
                if (width > 0 && height > 0) {
                    setVideoDimensions(prev => {
                        // Only update if dimensions actually changed to prevent unnecessary re-renders
                        if (prev.width === width && prev.height === height) {
                            return prev;
                        }
                        return { width, height };
                    });
                }
            }
        };

        // Initial dimensions with a small delay to ensure video is rendered
        const timeoutId = setTimeout(updateDimensions, 100);

        // Use ResizeObserver for efficient dimension tracking
        const resizeObserver = new ResizeObserver(() => {
            updateDimensions();
        });

        resizeObserver.observe(video);

        // Also listen to fullscreen changes
        const handleFullscreenChange = () => {
            // Small delay to ensure dimensions are updated after fullscreen change
            setTimeout(updateDimensions, 100);
        };

        document.addEventListener('fullscreenchange', handleFullscreenChange);
        document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
        document.addEventListener('mozfullscreenchange', handleFullscreenChange);
        document.addEventListener('MSFullscreenChange', handleFullscreenChange);

        return () => {
            clearTimeout(timeoutId);
            resizeObserver.disconnect();
            document.removeEventListener('fullscreenchange', handleFullscreenChange);
            document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
            document.removeEventListener('mozfullscreenchange', handleFullscreenChange);
            document.removeEventListener('MSFullscreenChange', handleFullscreenChange);
        };
    }, [isReadyToPlay]);

    useEffect(() => {
        if (!isReadyToPlay) return;
        const video = videoRef.current;
        if (!video) return;

        const enterPip = () => setPipActive(true);
        const leavePip = () => {
            const wasPlaying = !video.paused;
            window.setTimeout(() => {
                const current = videoRef.current;
                if (!current) {
                    leavePictureInPicture(false);
                    return;
                }
                // Back to tab leaves playback running. The close button pauses a playing video.
                const backToTab = !wasPlaying || !current.paused;
                leavePictureInPicture(backToTab);
            }, 0);
        };
        video.addEventListener('enterpictureinpicture', enterPip);
        video.addEventListener('leavepictureinpicture', leavePip);
        if (document.pictureInPictureElement === video) setPipActive(true);

        return () => {
            video.removeEventListener('enterpictureinpicture', enterPip);
            video.removeEventListener('leavepictureinpicture', leavePip);
        };
    }, [isReadyToPlay]);

    // Handle subtitle state based on selectedMovie changes
    // IMPORTANT: This effect should NOT clear subtitle state when Player mounts with an existing movie
    // It should only clear when movie is explicitly set to null or changes to a different movie
    const prevMovieImdbRef = useRef<string | null>(null);
    const hasInitializedRef = useRef<boolean>(false);
    
    useEffect(() => {
        // On initial mount, preserve all subtitle state - don't clear anything
        // This ensures languages loaded in MovieDialog persist when Player mounts
        if (!hasInitializedRef.current) {
            hasInitializedRef.current = true;
            if (movie?.imdb_code) {
                prevMovieImdbRef.current = movie.imdb_code;
            }
            // IMPORTANT: Don't clear anything on initial mount - preserve existing subtitle state
            // Even if movie is null initially, preserve state - it might be from MovieDialog
            return;
        }
        
        // After initial mount, handle movie changes
        // Only clear subtitle states if movie is explicitly set to null AND we previously had a movie
        // Don't clear if movie is null on initial mount (it might be cleared by modal close but languages should persist)
        if (!movie && prevMovieImdbRef.current !== null) {
            // Movie was cleared after having one - clear all subtitle states
            prevMovieImdbRef.current = null;
            dispatch(setAvailableSubtitlesLanguages([]));
            dispatch(setLanguageFiles({}));
            dispatch(setSubtitleLang(null));
            dispatch(setSelectedSubtitleFileId(null));
            dispatch(setSubtitleFilePath(null));
            dispatch(setIsSubtitlesEnabled(false));
            dispatch(setSubtitleDelay(0));
            dispatch(setVttSubtitlesContent(null));
            return;
        }

        // If selectedMovie changed (different imdb_code), clear subtitle selection
        // Only clear if the movie actually changed (not on initial mount with same movie)
        if (prevMovieImdbRef.current !== null && movie && prevMovieImdbRef.current !== movie.imdb_code) {
            // Different movie - clear subtitle selection
            dispatch(setSubtitleLang(null));
            dispatch(setSelectedSubtitleFileId(null));
            dispatch(setSubtitleFilePath(null));
            dispatch(setIsSubtitlesEnabled(false));
            dispatch(setVttSubtitlesContent(null));
            // Clear available languages too since it's a different movie
            dispatch(setAvailableSubtitlesLanguages([]));
            dispatch(setLanguageFiles({}));
        }

        // Update ref to track current movie (only if movie exists)
        if (movie?.imdb_code) {
            prevMovieImdbRef.current = movie.imdb_code;
        }
    }, [movie, dispatch]);

    // Make sure the subtitle state belongs to what is actually playing.
    // Subtitles can be pre-selected in the movie dialog before streaming, so a matching movie keeps
    // its selection on mount. Anything left over from another movie (a stale selectedMovie, its
    // language list or its subtitle file) is reset, otherwise the old movie's subtitles get reused.
    const playbackIdentity = slug || title || hash || src || '';
    const prevPlaybackIdentityRef = useRef<string | null>(null);

    useEffect(() => {
        const isInitialMount = prevPlaybackIdentityRef.current === null;
        const identityChanged = !isInitialMount && prevPlaybackIdentityRef.current !== playbackIdentity;
        prevPlaybackIdentityRef.current = playbackIdentity;
        if (!isInitialMount && !identityChanged) return;

        const playingTitle = releaseTitle(title || '').title || title || '';
        const matchesHash = !!movie && !!identityHash && ((movie.torrents || []) as Torrent[])
            .some((torrent) => torrent.hash?.toLowerCase() === identityHash);
        const movieMatches = !!movie && (matchesHash || (slug
            ? movie.slug === slug
            : !!playingTitle && sameTitle(movie.title, playingTitle)));

        const resetSubtitleSelection = () => {
            dispatch(setAvailableSubtitlesLanguages([]));
            dispatch(setLanguageFiles({}));
            dispatch(setSubtitleLang(null));
            dispatch(setSelectedSubtitleFileId(null));
            dispatch(setSubtitleFilePath(null));
            dispatch(setIsSubtitlesEnabled(false));
            dispatch(setVttSubtitlesContent(null));
        };

        if (isInitialMount) {
            // File playback (Downloads, History) never has a pre-selected subtitle.
            const shouldReset = slug ? (!!movie && !movieMatches) : !movieMatches;
            if (shouldReset) {
                resetSubtitleSelection();
                if (movie && !movieMatches) dispatch(setSelectedMovie(null));
            } else if (subtitleLang && selectedSubtitleFileId) {
                dispatch(setIsSubtitlesEnabled(true));
            }
            return;
        }

        // Switched to another movie/file while the player stayed mounted.
        resetSubtitleSelection();
        dispatch(setSubtitleDelay(0));
        if (movie && !movieMatches) dispatch(setSelectedMovie(null));
        // Only react to a change of what is playing, not to every subtitle/movie state change.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playbackIdentity]);

    // Resuming from Continue watching: bring back the subtitles file that was on last time.
    // It is looked up in the subtitles folder (then where it was used from); if it's gone, say so.
    // Runs after the effect above, which may reset the subtitle selection on mount.
    useEffect(() => {
        // A new movie or file: nothing picked for it yet
        savedSubtitleRef.current = undefined;
        setSubtitleNotice(null);
        const saved = isResume
            ? findHistoryEntry({ key: progressKey, hash: identityHash, fileName: filePath })?.subtitle
            : null;
        if (!saved?.path && !saved?.fileName) return;

        let cancelled = false;
        const defaultDir = getDefaultSubtitlesPath(settings.downloadsFolderPath);
        const subtitlesDir = settings.subtitlesFolderPath || defaultDir;
        const dirs = [...new Set([subtitlesDir, defaultDir].filter(Boolean))];
        const fileName = saved.fileName || saved.path.split(/[\\/]/).pop() || '';

        window.electronAPI.findSubtitleFile(saved.path, fileName, dirs)
            .then((found) => {
                if (cancelled) return;
                if (found) {
                    dispatch(setSubtitleLang(saved.lang || null));
                    dispatch(setSelectedSubtitleFileId(saved.fileId || null));
                    dispatch(setSubtitleDelay(saved.delay ?? 0));
                    dispatch(setSubtitleFilePath(found));
                    // After the file: picking a file starts it at its own speed
                    dispatch(setSubtitleRate(saved.rate ?? 1));
                    dispatch(setIsSubtitlesEnabled(true));
                } else {
                    setSubtitleNotice(
                        `The subtitles file used last time (${fileName}) wasn't found${subtitlesDir ? ` in ${subtitlesDir}` : ''}.`
                    );
                }
            })
            .catch((error) => {
                if (cancelled) return;
                console.error('Error looking for the saved subtitles file:', error);
                setSubtitleNotice(`The subtitles file used last time (${fileName}) couldn't be loaded.`);
            });

        return () => {
            cancelled = true;
        };
        // Only when what is playing changes; the subtitle state itself is what this sets
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [progressKey, isResume, settings.subtitlesFolderPath, settings.downloadsFolderPath]);

    const saveSubtitleChoice = useCallback(() => {
        const video = videoRef.current;
        if (!video || video.currentTime <= 0) return;
        throttledSavePlaybackPosition.current?.(video.currentTime);
    }, []);

    // A file picked (or restored), or its delay changed: saved without waiting for playback to save.
    // Its becoming empty is left out on purpose (see savedSubtitleRef).
    useEffect(() => {
        if (!subtitleRecord) return;
        savedSubtitleRef.current = subtitleRecord;
        saveSubtitleChoice();
    }, [subtitleRecord, saveSubtitleChoice]);

    // Removed with the X: the one way to save "no subtitles"
    const handleSubtitleRemoved = useCallback(() => {
        savedSubtitleRef.current = null;
        saveSubtitleChoice();
    }, [saveSubtitleChoice]);

    // The notice stays a while once the video shows, then goes away by itself
    useEffect(() => {
        if (!subtitleNotice || !isReadyToPlay) return;
        const timeout = setTimeout(() => setSubtitleNotice(null), 12000);
        return () => clearTimeout(timeout);
    }, [subtitleNotice, isReadyToPlay]);

    // NOTE: Cleanup effect removed - it was causing issues with React StrictMode double-invocation
    // The cleanup was running during development mode, clearing states right after they were set
    // Subtitle state cleanup is handled when the user actually quits the player (via BackButton or navigation)
    // We don't need cleanup here because:
    // 1. React StrictMode causes cleanup to run on mount in development, which was clearing states
    // 2. The BackButton already handles cleanup when quitting
    // 3. State should persist when navigating within the player

    return (
        <Page>
            <Container id="watchMovie" className="min-h-0 max-h-[100vh] overflow-hidden grow">
                {isReadyToPlay ? (
                    <div
                        ref={containerRef}
                        onMouseLeave={() => {
                            // The system color picker of the subtitles style panel pulls the pointer
                            // out of the player: keep the controls (and that panel) visible meanwhile
                            if (isColorPickerOpen) return;
                            setControlsVisible(false);
                        }}
                        className='player-stage flex flex-col justify-center w-full h-[98vh] relative'
                    >
                        <TopOverlay
                            videoRef={videoRef as RefObject<HTMLVideoElement>}
                            isVisible={controlsVisible}
                            title={`${title} ${movie?.year ? `(${movie.year})` : ''}`}
                            downloadInfo={downloadInfo}
                            videoDimensions={videoDimensions}
                        />

                        {/* Notices over the video, one under the other. While the top bar shows they sit
                            under it: it takes the clicks over its whole height (15% of the video's), above
                            everything else, and would cover their buttons */}
                        <div
                            className='pointer-events-none absolute inset-x-0 z-40 flex flex-col items-center gap-2 px-[5%] transition-[top] duration-200'
                            style={{
                                top: controlsVisible
                                    ? Math.max(64, Math.ceil(videoDimensions.height * 0.15) + 8)
                                    : 24,
                            }}
                        >
                        {showAudioNotice && (
                            <div
                                role='status'
                                className='pointer-events-auto flex items-center gap-3 px-3 py-2 rounded-md bg-stone-900/95 border border-amber-500/60 text-sm text-white shadow-lg select-none'
                            >
                                <span className='text-amber-300'>This video's audio can't be played, and converting it failed: it plays without sound.</span>
                                <button
                                    type='button'
                                    aria-label='Dismiss'
                                    onClick={() => setDismissedAudioNoticeFor(playbackSrc)}
                                    className='shrink-0 text-stone-400 hover:text-white cursor-pointer'
                                >
                                    <RxCross2 />
                                </button>
                            </div>
                        )}

                        {subtitleNotice && (
                            <div
                                role='status'
                                className='pointer-events-auto flex items-center gap-3 px-3 py-2 rounded-md bg-stone-900/95 border border-amber-500/60 text-sm text-white shadow-lg select-none'
                            >
                                <span className='text-amber-300'>{subtitleNotice}</span>
                                <button
                                    type='button'
                                    onClick={() => {
                                        setSubtitleNotice(null);
                                        setControlsVisible(true);
                                        dispatch(openModal('subtitlesSelectorTab'));
                                    }}
                                    className='shrink-0 text-blue-400 hover:text-blue-300 cursor-pointer'
                                >
                                    Choose subtitles
                                </button>
                                <button
                                    type='button'
                                    aria-label='Dismiss'
                                    onClick={() => setSubtitleNotice(null)}
                                    className='shrink-0 text-stone-400 hover:text-white cursor-pointer'
                                >
                                    <RxCross2 />
                                </button>
                            </div>
                        )}

                        {cast.error && (
                            <div
                                role='status'
                                className='pointer-events-auto flex items-center gap-3 px-3 py-2 rounded-md bg-stone-900/95 border border-amber-500/60 text-sm text-white shadow-lg select-none'
                            >
                                <span className='text-amber-300'>{cast.error}</span>
                                <button
                                    type='button'
                                    aria-label='Dismiss'
                                    onClick={cast.dismissError}
                                    className='shrink-0 text-stone-400 hover:text-white cursor-pointer'
                                >
                                    <RxCross2 />
                                </button>
                            </div>
                        )}

                        <SubtitleSyncToast autoSync={subtitleAutoSync} />
                        </div>

                        {/* Buffering in the middle of the movie: after a few seconds, a game to pass the time */}
                        {isStalled && isVideoShown && !playbackError && (
                            <div className='pointer-events-none absolute inset-x-0 bottom-28 z-40 flex justify-center'>
                                <PlayWhileWaitingButton origin='player' className='pointer-events-auto bg-stone-900/90 shadow-lg' />
                            </div>
                        )}

                        <ShortcutActionDisplay
                            isVisible={hasUsedKeyboardShortcut}
                            isMuted={isMuted}
                            isPlaying={isPlaying}
                            shortcut={keyboardShortcut}
                            videoRef={videoRef as RefObject<HTMLVideoElement>}
                        />

                        <video
                            ref={videoRef}
                            autoPlay
                            muted={isMuted}
                            lang={subsMetadata?.lang || undefined}
                            // No poster: the backdrop is low resolution and sized unlike the movie. The
                            // video fades in from black on its first frame instead.
                            onPlaying={() => {
                                setIsVideoShown(true);
                                setIsPlayerVideoReady(true);
                                setIsStalled(false);
                            }}
                            onWaiting={() => setIsStalled(true)}
                            onCanPlay={(event) => {
                                if (!event.currentTarget.seeking) setIsVideoShown(true);
                                setIsPlayerVideoReady(true);
                                setIsStalled(false);
                            }}
                            onPlayCapture={(event) => {
                                // Under Popcorn Catch the movie waits (autoplay included) until the game closes
                                const game = getPopcornGame();
                                if (game.open && game.origin === 'player') {
                                    event.currentTarget.pause();
                                    return;
                                }
                                if (!isPlaying) setIsPlaying(true);
                            }}
                            onPause={() => {
                                setIsPlaying(false);
                                const video = videoRef.current;
                                const save = throttledSavePlaybackPosition.current;
                                if (video && video.currentTime > 0 && save) {
                                    save(video.currentTime);
                                    save.flush();
                                }
                            }}
                            onEnded={() => {
                                setIsPlaying(false);
                                const video = videoRef.current;
                                const save = throttledSavePlaybackPosition.current;
                                if (progressKey && video && Number.isFinite(video.duration)) {
                                    save?.(video.duration);
                                    save?.flush();
                                    markWatched(progressKey);
                                }
                                if (identityHash) updatePlaybackPosition(identityHash, 0);
                                setShowPlayNext(true);
                            }}
                            onLoadedMetadata={() => handleLoadedMetadataRef.current()}
                            onTimeUpdate={e => throttledHandleTimeUpdate.current?.(e)}
                            onClick={() => {
                                if (!videoRef.current) return;
                                setIsPlaying(!videoRef.current.paused);
                            }}
                            onDoubleClick={toggleFullscreen}
                            crossOrigin='anonymous'
                            className={twMerge(`
                                aspect-video
                                w-full
                                mx-auto
                                transition-opacity
                                duration-700
                                ease-out
                                ${isVideoShown ? 'opacity-100' : 'opacity-0'}
                                will-change-[cursor]
                                ${controlsVisible ? 'cursor-default' : 'cursor-none'}
                            `)}
                        >
                            <source src={playbackSrc || undefined} type='video/mp4' />
                            {/* {hasSubtitles && isSubtitlesEnabled && vttSubs && (
                                <track 
                                    default
                                    kind="subtitles"
                                    srcLang={subsMetadata?.lang.length ? subsMetadata.lang.split('-')[0] : undefined}
                                    src={vttSubs}
                                    dir={isRTL(subsMetadata?.lang as string) ? 'rtl' : 'ltr'}
                                    className={twMerge(`w-full text-center text-white px-4 z-10`)}
                                    style={{
                                        direction: isRTL(subsMetadata?.lang as string) ? 'rtl' : 'ltr',
                                        unicodeBidi: 'embed',
                                    }}
                                />
                            )} */}
                        </video>

                        {cast.isCasting && cast.status && (
                            <CastingScreen
                                status={cast.status}
                                image={poster || cover || undefined}
                                title={castTitle}
                                onStop={() => void cast.stopCast()}
                            />
                        )}

                        {/* The TV shows the movie: no subtitles over the casting screen */}
                        <div className={cast.isCasting ? 'hidden' : 'contents'}>
                        <Subtitles
                            currentSubtitle={currentSubtitle}
                            setCurrentSubtitle={setCurrentSubtitle}
                            parsedSubtitles={parsedSubtitles}
                            setParsedSubtitles={setParsedSubtitles}
                            picture={pictureRect}
                            controlsVisible={controlsVisible}
                        />
                        </div>

                        {showPlayNext && (
                            <PlayNextOverlay
                                finished={finishedMovie || {
                                    title: releaseTitle(title || '').title || title || movie?.title || 'Movie',
                                    year: releaseTitle(title || '').year || movie?.year,
                                    poster: cover || poster || lookupSavedPoster(title, identityHash) || '',
                                }}
                                nextFile={(() => {
                                    const currentIndex = mediaFiles.findIndex((file) => file.name === activeFile);
                                    const index = currentIndex === -1 ? 0 : currentIndex;
                                    return mediaFiles[index + 1] || null;
                                })()}
                                suggestions={suggestionMovies}
                                onReplay={() => {
                                    setShowPlayNext(false);
                                    if (videoRef.current) {
                                        videoRef.current.currentTime = 0;
                                        void videoRef.current.play();
                                    }
                                }}
                                onDismiss={() => setShowPlayNext(false)}
                                onPlayFile={() => {
                                    const currentIndex = mediaFiles.findIndex((file) => file.name === activeFile);
                                    const index = currentIndex === -1 ? 0 : currentIndex;
                                    const nextFile = mediaFiles[index + 1];
                                    if (!nextFile || !playbackSrc) return;
                                    const url = new URL(playbackSrc, window.location.origin);
                                    url.searchParams.set('file', nextFile.name);
                                    setActiveFile(nextFile.name);
                                    setPlaybackSrc(`${url.origin}${url.pathname}${url.search}`);
                                    setShowPlayNext(false);
                                }}
                                onPlayMovie={(movieToPlay, playHash) => {
                                    dispatch(setSelectedMovie(movieToPlay));
                                    const torrent = ((movieToPlay.torrents || []) as Torrent[]).find((entry) => entry.hash === playHash);
                                    if (torrent) dispatch(setSelectedTorrent(torrent));
                                    const nextSlug = movieToPlay.slug || playHash;
                                    navigate(`/stream/${nextSlug}?hash=${playHash}&title=${encodeURIComponent(movieToPlay.title)}&poster=${encodeURIComponent(movieToPlay.background_image || '')}&cover=${encodeURIComponent(coverOf(movieToPlay))}`, {
                                        state: { from: '/' },
                                    });
                                }}
                            />
                        )}

                        <Controls
                            ref={videoRef as RefObject<HTMLVideoElement>}
                            onSubtitleRemoved={handleSubtitleRemoved}
                            autoSync={subtitleAutoSync}
                            isPlaying={isPlaying}
                            setIsPlaying={setIsPlaying}
                            controlsVisible={controlsVisible}
                            setControlsVisible={setControlsVisible}
                            isMuted={isMuted}
                            setIsMuted={setIsMuted}
                            playbackWidth={playbackWidth}
                            setPlaybackWidth={setPlaybackWidth}
                            currentTime={currentTime}
                            duration={duration}
                            bufferWidth={bufferWidth}
                            handleFullScreen={toggleFullscreen}
                            handleSkipForward={handleSkipForward}
                            handleSkipBackward={handleSkipBackward}
                            cast={cast}
                            onCastMenuOpenChange={setIsCastMenuOpen}
                        />
                    </div>
                ) : (
                    <div className='relative w-full'>
                        {/* The same screen as while the torrent starts, on its last step, so the wait reads as one */}
                        <LoadingScreen
                            hash={hash}
                            phase='buffering'
                            playbackError={playbackError}
                            onBack={async () => {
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

                                if (hash) {
                                    try {
                                        await pauseDownload(hash);
                                    } catch (error) {
                                        console.error('Error pausing download:', error);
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
                                    dispatch(setExternalTorrent(null));
                                    navigate('/');
                                } else {
                                    navigate(-1);
                                }
                            }}
                        />

                        {/* Loads the start of the movie, unseen, until the browser can play it */}
                        <video
                            autoPlay
                            muted
                            playsInline
                            preload='auto'
                            ref={preloadVideoRef}
                            src={src || undefined}
                            onCanPlay={() => setIsReadyToPlay(true)}
                            onError={() => setPlaybackError('This file could not be played.')}
                            className='absolute inset-0 h-full w-full opacity-0 pointer-events-none'
                        />
                    </div>
                )}
            </Container>
        </Page>
    )
}

export default Player;