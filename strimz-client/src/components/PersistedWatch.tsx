import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import LoadingScreen from './LoadingScreen';
import { clearReturnToPlayer, getPipActive, getReturnToPlayer, subscribePip } from '@/services/pip';
import { pauseDownload } from '@/services/movies';

const loadWatchMoviePage = () => import('../pages/Watch');
const loadWatchFilePage = () => import('../pages/WatchFile');
const WatchMoviePage = lazy(loadWatchMoviePage);
const WatchFilePage = lazy(loadWatchFilePage);

const isWatchPath = (pathname: string) => pathname.startsWith('/stream/') || pathname.startsWith('/watch-file');

const PersistedWatch = () => {
    const location = useLocation();
    const navigate = useNavigate();
    const pipActive = useSyncExternalStore(subscribePip, getPipActive);
    const returnToPlayer = useSyncExternalStore(subscribePip, getReturnToPlayer);
    const onWatchRoute = isWatchPath(location.pathname);
    const [watchLocation, setWatchLocation] = useState(location);
    const hashRef = useRef<string | null>(null);

    if (
        onWatchRoute &&
        (watchLocation.pathname !== location.pathname || watchLocation.search !== location.search)
    ) {
        setWatchLocation(location);
    }

    // Load the player's code ahead, once the app is idle, so pressing Play goes straight to its loading screen
    useEffect(() => {
        const preload = () => {
            loadWatchMoviePage().catch((error) => console.error(error));
            loadWatchFilePage().catch((error) => console.error(error));
        };
        if ('requestIdleCallback' in window) {
            const id = window.requestIdleCallback(preload, { timeout: 5000 });
            return () => window.cancelIdleCallback(id);
        }
        const timeout = setTimeout(preload, 2000);
        return () => clearTimeout(timeout);
    }, []);

    useEffect(() => {
        if (!onWatchRoute) return;
        hashRef.current = new URLSearchParams(location.search).get('hash');
    }, [onWatchRoute, location]);

    useEffect(() => {
        if (!returnToPlayer) return;
        if (onWatchRoute) {
            clearReturnToPlayer();
            return;
        }
        if (!isWatchPath(watchLocation.pathname)) return;
        navigate({
            pathname: watchLocation.pathname,
            search: watchLocation.search,
            hash: watchLocation.hash,
        }, { state: watchLocation.state });
    }, [returnToPlayer, onWatchRoute, watchLocation, navigate]);

    useEffect(() => {
        if (onWatchRoute || pipActive || returnToPlayer) return;
        const hash = hashRef.current;
        if (!hash) return;
        hashRef.current = null;
        pauseDownload(hash).catch((error) => console.error(error));
    }, [onWatchRoute, pipActive, returnToPlayer]);

    const keepPlaying = (pipActive || returnToPlayer) && isWatchPath(watchLocation.pathname);
    if (!onWatchRoute && !keepPlaying) return null;

    return (
        <div
            aria-hidden={!onWatchRoute}
            className={onWatchRoute ? 'contents' : 'pointer-events-none fixed -left-[120vw] top-0 h-[360px] w-[640px] overflow-hidden'}
        >
            {/* If the player's code isn't in yet: its loading screen, not the app's splash screen */}
            <Suspense fallback={onWatchRoute ? <LoadingScreen hash={new URLSearchParams(watchLocation.search).get('hash')} /> : null}>
                <Routes location={watchLocation}>
                    <Route path='/stream/:slug' element={<WatchMoviePage />} />
                    <Route path='/watch-file' element={<WatchFilePage />} />
                </Routes>
            </Suspense>
        </div>
    );
};

export default PersistedWatch;
