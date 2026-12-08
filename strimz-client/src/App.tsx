import React, { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import SplashScreen from './components/SplashScreen';
import { ping } from './utils/ping';
import Home from './components/Home';
import { useAppDispatch, useAppSelector } from './store/hooks';
import { fetchFavoritesAsync, fetchMoviesAsync, fetchWatchListAsync, setError, setFilters } from './store/movies/movies.slice';
import axios, { isAxiosError } from 'axios';
import { selectError, selectFilters, selectLastFetchParams, selectMoviesMap } from './store/movies/movies.selectors';
import { hasActiveFilters } from './utils/filters';
import ErrorDialog from './components/ErrorDialog';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { API_URL, DEFAULT_PARAMS } from './utils/constants';
import { getFavorites, getWatchList } from './services/localStorage';
import { refreshUnstreamableListMovies } from './services/library';
import Overlay from './components/Overlay';
import { selectFiltersModal, selectMenu, selectMovieModal, selectPlayFromMagnetModal, selectChangelogModal, selectPlayTorrentPrompt, selectVpnModal } from './store/modals/modals.selectors';
import Nav from './components/Nav';
import Menu from './components/Menu';
import VpnReminderDialog from './components/VpnReminderDialog';
import { selectIsVpnActive } from './store/vpn/vpn.selectors';
import { fetchUserSettings, Settings } from './store/settings/settings.slice';
import DownloadsPage from './pages/Downloads';
import { fetchAllDownloadsAsync, fetchDownloadedFilesAsync, setCompleted, updateDownloadStatus } from './store/downloads/downloads.slice';
import { createNewStreamClient } from './utils/createStreamClient';
import { selectSettings } from './store/settings/settings.selectors';
import { validateDownloadsCache, updateDownloadCompletion } from './utils/downloadsCache';
import { selectDownloads, selectDownloadedFiles, selectCompleted } from './store/downloads/downloads.selectors';
import { selectSocket } from './store/socket/socket.selectors';
import { DownloadProgressData } from './utils/types';
import PersistedWatch from './components/PersistedWatch';
import PageScroll from './components/PageScroll';
import useUpdateEvents from './components/useUpdateEvents';
import PopcornGameOverlay from './components/popcorn/PopcornGameOverlay';

// Lazy load pages
const SettingsPage = lazy(() => import('./pages/Settings'));
const FavoritesPage = lazy(() => import('./pages/Favorites'));
// const ReportsPage = lazy(() => import('./pages/Reports'));
const WatchListPage = lazy(() => import('./pages/WatchList'));
const HistoryPage = lazy(() => import('./pages/History'));
const ListsPage = lazy(() => import('./pages/Lists'));
const ReportsPage = lazy(() => import('./pages/Reports'));

// Lazy load heavy dialog components
const MovieDialog = lazy(() => import('./components/dialog/MovieDialog'));
const FiltersDialog = lazy(() => import('./components/FiltersDialog'));
const PlayTorrentPrompt = lazy(() => import('./components/PlayTorrentPrompt'));
const PlayFromMagnetModal = lazy(() => import('./components/PlayFromMagnetModal'));
const ChangelogModal = lazy(() => import('./components/ChangelogModal'));

const MoviesPage = () => {
  const [isLoading, setIsLoading] = useState<boolean>(true);
  
  const dispatch = useAppDispatch();

  const error = useAppSelector(selectError);
  const moviesMap = useAppSelector(selectMoviesMap);
  const filters = useAppSelector(selectFilters);

  const {pathname} = useLocation();
  const navigate = useNavigate();
  const reopenedSession = useRef(false);

  useUpdateEvents();

  const isFiltersDialogOpen = useAppSelector(selectFiltersModal);
  const isMovieDialogOpen = useAppSelector(selectMovieModal);
  const isMenuOpen = useAppSelector(selectMenu);
  const isVpnDialogOpen = useAppSelector(selectVpnModal);
  const isPlayTorrentPromptOpen = useAppSelector(selectPlayTorrentPrompt);
  const isPlayFromMagnetModalOpen = useAppSelector(selectPlayFromMagnetModal);
  const isChangelogOpen = useAppSelector(selectChangelogModal);

  const isOverlayActive = useMemo(() => {
    return (
      isFiltersDialogOpen ||
      isMenuOpen ||
      isMovieDialogOpen ||
      isVpnDialogOpen ||
      isPlayTorrentPromptOpen ||
      isPlayFromMagnetModalOpen ||
      isChangelogOpen
    );
  }, [
    isFiltersDialogOpen,
    isMenuOpen,
    isMovieDialogOpen,
    isVpnDialogOpen,
    isPlayTorrentPromptOpen,
    isPlayFromMagnetModalOpen,
    isChangelogOpen
  ]);

  const isVpnActive = useAppSelector(selectIsVpnActive);
  const settings = useAppSelector(selectSettings);

  const lastFetchParams = useAppSelector(selectLastFetchParams);

  // The local server couldn't be reached: nothing works without it, so this blocks the app
  // until it answers (Try again) or the user quits
  const [serverError, setServerError] = useState<string | null>(null);
  const [isRetryingServer, setIsRetryingServer] = useState(false);

  const handleError = useCallback((err: unknown) => {
    console.error(err);
    setServerError(
      isAxiosError(err) && typeof err.response?.data?.error === 'string'
        ? err.response.data.error
        : "Strimz couldn't connect to its server. It may still be starting up."
    );
  }, []);

  const retryMovies = useCallback(() => {
    dispatch(setError(''));
    dispatch(fetchMoviesAsync(lastFetchParams ?? filters));
  }, [dispatch, lastFetchParams, filters]);

  const retryServer = useCallback(async () => {
    setIsRetryingServer(true);
    try {
      await ping();
      setServerError(null);
      // Load what failed while the server was unreachable
      dispatch(fetchUserSettings());
      dispatch(fetchAllDownloadsAsync());
      retryMovies();
    } catch (err) {
      handleError(err);
    } finally {
      setIsRetryingServer(false);
    }
  }, [dispatch, handleError, retryMovies]);

  const moviesErrorActions = [
    { label: 'Try again', primary: true, onClick: retryMovies },
    ...(hasActiveFilters(filters) ? [{
      label: 'Reset filters',
      onClick: () => {
        dispatch(setError(''));
        dispatch(setFilters(DEFAULT_PARAMS));
      },
    }] : []),
    { label: 'Close', onClick: () => dispatch(setError('')) },
  ];

  const downloads = useAppSelector(selectDownloads);
  // Read by the socket listener below without subscribing it again at each change
  const downloadsRef = useRef(downloads);
  downloadsRef.current = downloads;
  const downloadedFiles = useAppSelector(selectDownloadedFiles);
  const completed = useAppSelector(selectCompleted);
  const socket = useAppSelector(selectSocket);

  // Track which downloads we've already processed to avoid duplicate updates
  const processedCompletionsRef = useRef<Set<string>>(new Set());

  // Global listener for download completion - updates Redux store regardless of active page
  useEffect(() => {
    if (!socket?.id) return;

    const handleDownloadCompletion = (data: DownloadProgressData) => {
      // Paused, queued or resumed: the store follows wherever the user is, for the Downloads badge.
      // Only on a change: progress comes many times a second.
      const known = downloadsRef.current.find((d) => d.hash.toLowerCase() === data.hash.toLowerCase());
      if (known && (Boolean(known.paused) !== Boolean(data.paused) || Boolean(known.queued) !== Boolean(data.queued) || (data.done && !known.done))) {
        dispatch(updateDownloadStatus({ hash: data.hash, paused: Boolean(data.paused), queued: Boolean(data.queued), done: Boolean(data.done || known.done) }));
      }

      const isCompleted = data.done || (data.progress !== undefined && data.progress >= 1.0);
      const hashLower = data.hash.toLowerCase();

      if (isCompleted && !processedCompletionsRef.current.has(hashLower)) {
        processedCompletionsRef.current.add(hashLower);

        // Update Redux store
        dispatch(setCompleted([...completed.filter(c => c !== hashLower), hashLower]));
        
        // Update cache
        updateDownloadCompletion(data.hash, true);
        
        // Fetch updated downloads list to sync with backend
        dispatch(fetchAllDownloadsAsync());
        const label = data.fileName || 'Download complete';
        window.electronAPI.notify('Download complete', label);
      }
    };

    socket.on('downloadProgress', handleDownloadCompletion);
    socket.on('downloadDone', handleDownloadCompletion);

    return () => {
      socket.off('downloadProgress', handleDownloadCompletion);
      socket.off('downloadDone', handleDownloadCompletion);
    };
  }, [socket, completed, dispatch]);

  useEffect(() => {
    const initializeApp = async () => {
      try {
        // Wait for all critical initialization operations to complete
        await Promise.allSettled([
          ping().catch(handleError),
          createNewStreamClient(),
          dispatch(fetchUserSettings()),
          dispatch(fetchAllDownloadsAsync()),
          dispatch(fetchWatchListAsync(getWatchList())),
          dispatch(fetchFavoritesAsync(getFavorites())),
        ]);
      } catch (error) {
        console.error('Error during app initialization:', error);
      } finally {
        setIsLoading(false);
      }

      // Non-blocking: swap custom-list entries saved from "In Theatres" for their streamable release.
      refreshUnstreamableListMovies().catch((error) => console.error(error));
    };

    initializeApp();
  }, [dispatch, handleError]);

  useEffect(() => {
    if (settings.downloadsFolderPath) {
      dispatch(fetchDownloadedFilesAsync(settings.downloadsFolderPath));
    }
  }, [settings.downloadsFolderPath, dispatch]);

  useEffect(() => {
    window.electronAPI.setAlwaysOnTop(false);
  }, []);

  useEffect(() => {
    axios.post(`${API_URL}/client/limits`, {
      maxConcurrentDownloads: settings.maxConcurrentDownloads,
      maxDownloadKbps: settings.maxDownloadKbps,
      maxUploadKbps: settings.maxUploadKbps,
      maxConnections: settings.maxConnections,
    }).catch((error) => console.error(error));
  }, [
    settings.maxConcurrentDownloads,
    settings.maxDownloadKbps,
    settings.maxUploadKbps,
    settings.maxConnections,
  ]);

  // At startup only, once the settings have loaded: turning the setting on later (and saving) must
  // not jump to the last title there and then; it takes effect the next time Strimz starts
  useEffect(() => {
    if (isLoading || reopenedSession.current) return;
    reopenedSession.current = true;
    if (!settings.reopenLastTitle) return;

    window.electronAPI.getSettings().then((stored) => {
      const lastSession = (stored as Settings & { lastSession?: { pathname?: string; search?: string } }).lastSession;
      if (!lastSession?.pathname || lastSession.pathname === '/' || lastSession.pathname === pathname) return;
      navigate(`${lastSession.pathname}${lastSession.search || ''}`);
    }).catch((error) => console.error(error));
  }, [settings.reopenLastTitle, isLoading, navigate, pathname]);

  // Validate and update downloads cache after backend data is fetched
  useEffect(() => {
    if (downloads.length > 0 || downloadedFiles.length > 0) {
      // Validate cache against backend data
      // This updates completion status in cache based on backend state
      validateDownloadsCache(
        downloads.map(d => ({
          hash: d.hash,
          done: d.done || false,
          progress: d.progress || 0,
          paused: d.paused || false,
        })),
        downloadedFiles
      );
    }
  }, [downloads, downloadedFiles]);

  if (serverError) return (
    <ErrorDialog
      isOpen
      title="Can't reach the server"
      message={serverError}
      actions={[
        { label: isRetryingServer ? 'Trying...' : 'Try again', primary: true, disabled: isRetryingServer, onClick: retryServer },
        { label: 'Quit', onClick: () => window.electronAPI.quitApp() },
      ]}
    />
  )

  return isLoading && !moviesMap.size ? <SplashScreen /> : (
    <>
      <Overlay active={isOverlayActive} />
      <ErrorDialog
        isOpen={!!error}
        message={error || ''}
        title="Couldn't load movies"
        actions={moviesErrorActions}
      />
      <Suspense fallback={null}>
        <MovieDialog />
        <FiltersDialog />
        <PlayFromMagnetModal />
        <ChangelogModal />
        <PlayTorrentPrompt />
      </Suspense>
      <VpnReminderDialog isActive={isVpnActive} />
      <PopcornGameOverlay />

      <Menu />
      <Nav withSearchBar={pathname === '/'} />
      <PageScroll />

      <Suspense fallback={<SplashScreen />}>
        <PersistedWatch />
        <Routes>
          <Route path='/' element={<Home />} />
          <Route path='/settings' element={<SettingsPage />} />
          <Route path='/favorites' element={<FavoritesPage />} />
          <Route path='/reports' element={<ReportsPage />} />
          <Route path='/watch-list' element={<WatchListPage />} />
          <Route path='/history' element={<HistoryPage />} />
          <Route path='/lists' element={<ListsPage />} />
          <Route path='/downloads' element={<DownloadsPage />} />
        </Routes>
      </Suspense>
    </>
  )
}

export default MoviesPage;