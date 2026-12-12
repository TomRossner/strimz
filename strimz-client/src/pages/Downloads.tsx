import BackButton from '@/components/BackButton';
import BackToTop from '@/components/BackToTop';
import Button from '@/components/Button';
import Container from '@/components/Container';
import LoadingIcon from '@/components/LoadingIcon';
import Page from '@/components/Page';
import PageDescription from '@/components/PageDescription';
import PageTitle from '@/components/PageTitle';
import { addNewTorrent, deleteDownload, pauseDownload, playTorrent, restoreTorrent, resumeDownload, stopSeeding } from '@/services/movies';
import { updateDownloadCompletion, removeDownloadInfo, updateDownloadProgress, validateDownloadsCache, rememberDownloadFolder, cacheEntryMatchesFolder, forgetDownloadsMissingFromDisk } from '@/utils/downloadsCache';
import { selectCompleted, selectDownloads, selectDownloadedFiles, selectPendingDownloads, selectHasLoadedDownloads } from '@/store/downloads/downloads.selectors';
import { TorrentErrorEvent, TorrentStatus, TorrentStatusEvent, describeStatus } from '@/utils/torrentStatus';
import { setCompleted, fetchDownloadedFilesAsync, removeDownload, removeDownloadedFile, fetchAllDownloadsAsync, updateDownloadStatus, DownloadedFile } from '@/store/downloads/downloads.slice';
import { getDownloadsCache, getSavedPosters, lookupSavedPoster, saveDownloadPoster, updateCachedPoster, CachedDownloadInfo } from '@/utils/downloadsCache';
import { findPosterForRelease } from '@/utils/downloadPoster';
import { getLibrarySnapshot, removeHistoryForDeletedDownloads, removeHistoryForDownload } from '@/services/library';
import { savedLanguagesByMovie } from '@/utils/savedSubtitles';
import { getDefaultSubtitlesPath } from '@/services/subtitles';
import { resolveCountryCode } from '@/utils/detectLanguage';
import { subtitleLanguageName } from '@/utils/languages';
import Flag from '@/components/Flag';
import PlayWhileWaitingButton from '@/components/popcorn/PlayWhileWaitingButton';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectSettings } from '@/store/settings/settings.selectors';
import { selectSocket } from '@/store/socket/socket.selectors';
import { formatBytesPerSecond, formatBytes } from '@/utils/bytes';
import { DownloadProgressData } from '@/utils/types';
import { API_URL } from '@/utils/constants';
import throttle from 'lodash.throttle';
import React, { useCallback, useEffect, useRef, useState, useMemo, ChangeEvent } from 'react';
import ConfirmDialog from '@/components/ConfirmDialog';
import PosterPlaceholder from '@/components/PosterPlaceholder';
import { BsDownload, BsPlayFill, BsTrash } from 'react-icons/bs';
import { BiChevronDown, BiFolder, BiFolderOpen, BiSearch } from 'react-icons/bi';
import DownloadProgressCard from '@/components/DownloadProgressCard';
import QualityBadge from '@/components/QualityBadge';
import { qualityFromName, qualityTier } from '@/utils/qualities';
import { MdFileDownloadDone } from 'react-icons/md';
import { useNavigate } from 'react-router-dom';
import { twMerge } from 'tailwind-merge';

// Module-level flag to track if initial restore has been attempted (persists across component mounts)
let hasCompletedInitialRestore = false;
const posterLookupAttempted = new Set<string>();
const posterLookupInFlight = new Set<string>();
// Posters looked up side by side, and how long to wait before asking again when the server couldn't be reached
const POSTER_LOOKUPS_AT_ONCE = 4;
const POSTER_RETRY_MS = 10000;

const pathParts = (filePath: string) => filePath.split(/[/\\]/).filter(Boolean);

const containingFolder = (filePath: string) => {
    const parts = pathParts(filePath);
    if (parts.length <= 1) return parts[0] || filePath;
    const separator = filePath.includes('\\') ? '\\' : '/';
    return parts.slice(0, -1).join(separator);
};

const folderLabel = (folder: string) => {
    const parts = pathParts(folder);
    return parts[parts.length - 1] || folder;
};

const collectionKey = (name: string) => {
    const parts = pathParts(name);
    if (parts.length < 2) return null;
    const separator = name.includes('\\') ? '\\' : '/';
    return parts.slice(0, -1).join(separator);
};

const posterForDownload = (name: string, hash: string | undefined, cachedPoster: string | undefined, savedPosters: Record<string, string>) => {
    return cachedPoster
        || (hash ? savedPosters[hash.toLowerCase()] : undefined)
        || savedPosters[name.toLowerCase()]
        || undefined;
};

// Below this, a download is slow enough to offer Popcorn Catch
const SLOW_DOWNLOAD_BYTES_PER_SECOND = 200 * 1024;

type CombinedDownload = {
    hash?: string;
    title: string;
    name: string;
    slug?: string;
    isActive: boolean;
    isFileOnly: boolean;
    filePath?: string;
    fileSize?: number;
    isPendingVerification?: boolean; // True for cache entries waiting for backend verification
    poster?: string; // Movie poster image URL
    /** Added on the backend but still looking for peers: nothing is downloading yet */
    pendingStatus?: TorrentStatus;
    /** Saved as a download, but the backend isn't running it (it couldn't be started, e.g. no peers) */
    isStopped?: boolean;
}

type DownloadGroup = {
    kind: 'item';
    item: CombinedDownload;
} | {
    kind: 'folder';
    name: string;
    items: CombinedDownload[];
};

const groupDownloads = (items: CombinedDownload[]): DownloadGroup[] => {
    const folders = new Map<string, CombinedDownload[]>();
    const groups: DownloadGroup[] = [];

    items.forEach((item) => {
        const folder = collectionKey(item.name);
        if (!folder) {
            groups.push({ kind: 'item', item });
            return;
        }
        const existing = folders.get(folder);
        if (existing) {
            existing.push(item);
            return;
        }
        const grouped = [item];
        folders.set(folder, grouped);
        groups.push({ kind: 'folder', name: folder, items: grouped });
    });

    return groups;
};

const DownloadsPage = () => {
    const downloads = useAppSelector(selectDownloads);
    const pendingDownloads = useAppSelector(selectPendingDownloads);
    const hasLoadedDownloads = useAppSelector(selectHasLoadedDownloads);
    // In-progress downloads are being handed back to the backend after the app started
    const [isRestoring, setIsRestoring] = useState(false);
    // Live status of torrents still looking for peers, by lowercase hash
    const [liveStatuses, setLiveStatuses] = useState<Record<string, TorrentStatus>>({});
    const [retrying, setRetrying] = useState<Record<string, boolean>>({});
    const completed = useAppSelector(selectCompleted);
    const downloadedFiles = useAppSelector(selectDownloadedFiles);
    const socket = useAppSelector(selectSocket);
    const [downloadsStatus, setDownloadsStatus] = useState<DownloadProgressData[]>([]);
    const [cacheValidationVersion, setCacheValidationVersion] = useState(0); // Track cache updates to trigger re-renders
    const [searchQuery, setSearchQuery] = useState<string>(''); // Search query for filtering downloads
    const [openCollections, setOpenCollections] = useState<Record<string, boolean>>({});
    const [isBackToTopBtnVisible, setIsBackToTopBtnVisible] = useState(false);
    const completedFetchedRef = useRef<Set<string>>(new Set()); // Track which completed downloads we've already fetched for
    const fetchTimeoutRef = useRef<NodeJS.Timeout | null>(null); // Track pending fetch timeout
    const navigate = useNavigate();
    const dispatch = useAppDispatch();
    const settings = useAppSelector(selectSettings);

    // The subtitles saved for each movie (by IMDb code): shown on its download, ready offline
    const subtitlesFolder = settings.subtitlesFolderPath || getDefaultSubtitlesPath(settings.downloadsFolderPath);
    const [savedSubtitles, setSavedSubtitles] = useState<Map<string, string[]>>(new Map());
    useEffect(() => {
        if (!subtitlesFolder) return;
        let cancelled = false;
        window.electronAPI.listSubtitleFiles(subtitlesFolder)
            .then((files) => {
                if (!cancelled) setSavedSubtitles(savedLanguagesByMovie(files));
            })
            .catch((error) => console.error('Failed to list saved subtitles:', error));
        return () => {
            cancelled = true;
        };
    }, [subtitlesFolder]);

    /** A download's IMDb code: saved with it, or with the movie it was watched as */
    const imdbCodeOf = (download: CombinedDownload): string | undefined => {
        const cache = getDownloadsCache();
        const byHash = download.hash ? cache[download.hash.toLowerCase()]?.imdbCode : undefined;
        if (byHash) return byHash;
        const folder = download.name;
        const byFolder = folder
            ? Object.values(cache).find((info) => info.imdbCode && cacheEntryMatchesFolder(info, folder))?.imdbCode
            : undefined;
        if (byFolder) return byFolder;
        const hash = download.hash?.toLowerCase();
        const folderLower = folder?.toLowerCase();
        return getLibrarySnapshot().history.find((entry) => (
            entry.movie?.imdb_code
            && ((hash && entry.hash?.toLowerCase() === hash)
                || (folderLower && (entry.fileName || '').toLowerCase().replace(/\\/g, '/').includes(`/${folderLower.replace(/\\/g, '/')}/`)))
        ))?.movie?.imdb_code || undefined;
    };

    useEffect(() => {
        const handleBackToTopButton = () => {
            setIsBackToTopBtnVisible(window.scrollY > (window.screenY + 800));
        };

        window.addEventListener('scroll', handleBackToTopButton);
        return () => window.removeEventListener('scroll', handleBackToTopButton);
    }, []);

    // What this visit read, to forget the downloads deleted outside the app: undefined while it
    // loads, null if it couldn't be read (then nothing is forgotten)
    const [backendHashes, setBackendHashes] = useState<Set<string> | null | undefined>(undefined);
    const [diskFiles, setDiskFiles] = useState<{ dir: string; files: DownloadedFile[] } | null | undefined>(undefined);
    // Both were read, and the downloads no longer on disk were forgotten
    const [hasCheckedDisk, setHasCheckedDisk] = useState(false);

    // The backend's current list, with the torrents still looking for peers
    useEffect(() => {
        dispatch(fetchAllDownloadsAsync())
            .unwrap()
            .then(({ downloads, pending }) => setBackendHashes(new Set([...downloads, ...pending].map((d) => d.hash.toLowerCase()))))
            .catch(() => setBackendHashes(null));
    }, [dispatch]);

    // Fetch downloaded files when component mounts or settings change
    useEffect(() => {
        const dir = settings.downloadsFolderPath;
        if (dir) {
            dispatch(fetchDownloadedFilesAsync(dir))
                .unwrap()
                .then((files: DownloadedFile[]) => setDiskFiles({ dir, files }))
                .catch(() => setDiskFiles(null));
        }
    }, [settings.downloadsFolderPath, dispatch]);

    // Folders deleted outside the app (in Explorer): their downloads are forgotten, so they leave
    // the list and aren't handed back to the backend below, and leave Continue watching (as when
    // deleted here). Those it is running stay.
    useEffect(() => {
        if (diskFiles === undefined || backendHashes === undefined) return;
        if (diskFiles && backendHashes) {
            const forgotten = forgetDownloadsMissingFromDisk(diskFiles.files, backendHashes);
            if (forgotten.length > 0) setCacheValidationVersion((prev) => prev + 1);
            removeHistoryForDeletedDownloads(diskFiles.dir, diskFiles.files.map((file) => file.path), forgotten);
        }
        setHasCheckedDisk(true);
    }, [diskFiles, backendHashes]);

    // Track which torrents we've attempted to restore (persists across component re-renders)
    const restoredTorrentsRef = useRef<Set<string>>(new Set());
    // Track in-flight restore operations to prevent concurrent restores of the same torrent
    const restoringTorrentsRef = useRef<Set<string>>(new Set());

    // Restore in-progress downloads to client on mount (only once per app session)
    useEffect(() => {
        // Once the downloads deleted outside the app are forgotten: they aren't restored
        if (!socket?.id || !settings.downloadsFolderPath || !hasCheckedDisk) {
            return;
        }
        
        // Only restore once per app session using module-level flag
        // This persists across component unmounts/remounts
        if (hasCompletedInitialRestore) {
            return;
        }
        
        // Mark as started immediately to prevent concurrent executions
        hasCompletedInitialRestore = true;
        setIsRestoring(true);

        const restoreInProgressDownloads = async () => {
            try {
                const cache = getDownloadsCache();

                // Find all in-progress downloads (not completed)
                // IMPORTANT: Only restore downloads that are NOT completed
                // Completed downloads can be played from disk and don't need to be in the client
                const inProgressDownloads = (Object.values(cache) as CachedDownloadInfo[]).filter(info => {
                    // Only restore if explicitly marked as not completed
                    return info.isCompleted === false;
                });

                // If no in-progress downloads, nothing to do
                if (inProgressDownloads.length === 0) {
                    setIsRestoring(false);
                    return;
                }

                // Process each download sequentially to prevent race conditions
                for (const info of inProgressDownloads) {
                    const hashLower = info.hash.toLowerCase();
                    
                    // Double-check: Skip if somehow marked as completed (shouldn't happen due to filter above)
                    if (info.isCompleted) {
                        continue;
                    }
                    
                    // Skip if we've already successfully restored this torrent
                    if (restoredTorrentsRef.current.has(hashLower)) {
                        continue;
                    }

                    // Skip if currently being restored (prevents concurrent restores)
                    if (restoringTorrentsRef.current.has(hashLower)) {
                        continue;
                    }

                    // Check if download is already in active downloads (from backend)
                    // If it's already active, we don't need to restore it
                    let exists = downloads.find(d => d.hash.toLowerCase() === hashLower);
                    if (!exists && downloads.length === 0) {
                        // Downloads might still be loading, wait a bit
                        await new Promise(resolve => setTimeout(resolve, 500));
                        // Re-check after waiting
                        exists = downloads.find(d => d.hash.toLowerCase() === hashLower);
                    }
                    
                    if (exists) {
                        // Check if it's already completed - if so, skip restoration (can be played from disk)
                        // The 'done' property should be available if the download is completed
                        if (exists.done) {
                            restoredTorrentsRef.current.add(hashLower);
                            continue;
                        }
                        
                        // Already active but not completed - mark as restored and skip
                        restoredTorrentsRef.current.add(hashLower);
                        continue;
                    }

                    // Mark as currently being restored BEFORE making the API call
                    restoringTorrentsRef.current.add(hashLower);

                    try {
                        // Restore torrent to client
                        if (socket.id) {
                            const restoreResponse = await restoreTorrent({
                                hash: info.hash,
                                slug: info.slug,
                                title: info.title,
                                dir: settings.downloadsFolderPath!,
                                sid: socket.id,
                            });
                            
                            // If restore was successful (status 200), pause the download
                            if (restoreResponse?.status === 200) {
                                // Mark as successfully restored
                                restoredTorrentsRef.current.add(hashLower);
                                
                                // Wait a bit to ensure the torrent is fully registered in activeTorrents
                                // Then pause the download to prevent it from continuing to download
                                await new Promise(resolve => setTimeout(resolve, 500));
                                
                                try {
                                    await pauseDownload(info.hash);
                                } catch (pauseError) {
                                    console.error(`[Downloads] Failed to pause ${info.title} after restore:`, pauseError);
                                    // Retry pause after another short delay
                                    setTimeout(async () => {
                                        try {
                                            await pauseDownload(info.hash);
                                        } catch (retryError) {
                                            console.error(`[Downloads] Failed to pause ${info.title} after restore (retry):`, retryError);
                                        }
                                    }, 1000);
                                }
                            }
                        }
                    } catch (error) {
                        console.error(`[Downloads] Failed to restore download ${info.title} (${hashLower}):`, error);
                        // Remove from restored set on error so it can be retried later
                        restoredTorrentsRef.current.delete(hashLower);
                    } finally {
                        // Always remove from in-flight set when done
                        restoringTorrentsRef.current.delete(hashLower);
                    }
                }
                
                // Refetch downloads after restore to get newly restored torrents in the UI
                // Wait a bit to allow backend to add them to activeTorrents
                setTimeout(() => {
                    dispatch(fetchAllDownloadsAsync()).finally(() => setIsRestoring(false));
                }, 1000);
            } catch (error) {
                console.error('[Downloads] Error in restore function:', error);
                setIsRestoring(false);
                // Reset flag on error so we can retry later (after app restart)
                hasCompletedInitialRestore = false;
            }
        };

        restoreInProgressDownloads();
        // Note: Module-level hasCompletedInitialRestore flag ensures we only restore once per app session
        // This persists across component unmounts/remounts and prevents duplicate restore attempts
        // We check isLoading as a guard but don't include it in deps to avoid re-triggering
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [socket?.id, settings.downloadsFolderPath, hasCheckedDisk]);

    // Sync cache with backend data when backend data arrives
    useEffect(() => {
        if (downloads.length > 0 || downloadedFiles.length > 0) {
            // Remember each torrent's folder, to recognise it on disk once the torrent is no longer loaded
            let foldersRemembered = false;
            downloads.forEach((d) => {
                if (d.name && rememberDownloadFolder(d.hash, d.name)) foldersRemembered = true;
            });
            if (foldersRemembered) setCacheValidationVersion(prev => prev + 1);

            // Validate and sync cache with backend data
            // This ensures cache completion status matches backend state
            const cacheUpdated = validateDownloadsCache(
                downloads.map(d => ({
                    hash: d.hash,
                    done: d.done || false,
                    progress: d.progress || 0,
                    paused: d.paused || false,
                })),
                downloadedFiles
            );
            
            // If cache was updated, increment version to trigger re-render
            if (cacheUpdated) {
                setCacheValidationVersion(prev => prev + 1);
            }
        }
    }, [downloads, downloadedFiles]);

    // Build downloads list with backend data as source of truth
    // Priority: Backend data (source of truth) → Cache entries (pending verification) → File-only downloads
    const { uncompletedDownloads, completedDownloads } = useMemo(() => {
        const cache = getDownloadsCache();
        const savedPosters = getSavedPosters();
        const uncompleted: CombinedDownload[] = [];
        const completedList: CombinedDownload[] = [];
        const addedHashes = new Set<string>(); // Track which hashes we've already added
        const usedFolderNames = new Set<string>(); // Track which folder names are already used by downloads
        
        // Group downloaded files by folder name (parent directory)
        const filesByFolder = new Map<string, Array<{ name: string; path: string; size: number; extension: string }>>();
        
        downloadedFiles.forEach(file => {
            const folderName = containingFolder(file.path);
            if (!filesByFolder.has(folderName)) {
                filesByFolder.set(folderName, []);
            }
            filesByFolder.get(folderName)!.push(file);
        });

        // Build a set of backend hashes for fast lookup
        const backendHashes = new Set(downloads.map(d => d.hash.toLowerCase()));

        // STEP 1: Process backend downloads FIRST (source of truth)
        // Backend data always takes precedence and replaces any cache entries
        downloads.forEach(download => {
            const hashLower = download.hash.toLowerCase();
            const cachedInfo = cache[hashLower];
            
            // Use backend completion status as source of truth
            // But also check cache if backend doesn't explicitly mark it as done
            const backendDone = download.done === true;
            const backendProgressComplete = download.progress !== undefined && download.progress >= 1.0;
            const backendCompleted = backendDone || backendProgressComplete;
            // If backend doesn't mark it as completed but cache says it's completed, trust the cache
            // This handles the case where download completes but backend hasn't updated yet
            const cacheCompleted = cachedInfo?.isCompleted === true;
            const isCompleted = backendCompleted || (cacheCompleted && !backendCompleted);
            
            // Find file path for all downloads (for "Watch now" button)
            let filePath: string | undefined = undefined;
            let fileSize: number | undefined = undefined;
            
            // Try to find the file path from downloadedFiles
            if (filesByFolder.size > 0) {
                const matchingFiles = Array.from(filesByFolder.values()).flat().filter(file => {
                    const folderName = containingFolder(file.path);
                    const topFolder = pathParts(file.path)[0];
                    return folderName === download.name || topFolder === download.name;
                });
                
                if (matchingFiles.length > 0) {
                    // Find the largest file (main video file)
                    const mainFile = matchingFiles.reduce((prev, current) => 
                        current.size > prev.size ? current : prev
                    );
                    filePath = mainFile.path;
                    fileSize = mainFile.size;
                }
            }

            const downloadItem: CombinedDownload = {
                hash: download.hash,
                title: cachedInfo?.title || download.title,
                name: download.name,
                // A magnet-link download has no catalogue slug: its stream page uses the hash
                slug: cachedInfo?.slug || download.slug || download.hash,
                isActive: true, // From backend, so it's active
                isFileOnly: false,
                filePath: filePath,
                fileSize: fileSize,
                isPendingVerification: false, // Backend data is verified
                poster: posterForDownload(download.name, download.hash, cachedInfo?.poster, savedPosters),
            };

            // Remove any existing entry from either list (prevents duplicates)
            const existingCompletedIndex = completedList.findIndex(d => d.hash?.toLowerCase() === hashLower);
            const existingUncompletedIndex = uncompleted.findIndex(d => d.hash?.toLowerCase() === hashLower);
            
            if (existingCompletedIndex >= 0) {
                completedList.splice(existingCompletedIndex, 1);
            }
            if (existingUncompletedIndex >= 0) {
                uncompleted.splice(existingUncompletedIndex, 1);
            }
            
            // Add the entry to the correct list based on backend status
            if (isCompleted) {
                completedList.push(downloadItem);
            } else {
                uncompleted.push(downloadItem);
            }

            addedHashes.add(hashLower);
            // Track the folder name so we don't add it as file-only in STEP 3
            if (download.name) {
                usedFolderNames.add(download.name.toLowerCase());
            }
        });

        // STEP 1b: Torrents the backend is still looking for peers for
        pendingDownloads.forEach((pending) => {
            const hashLower = pending.hash.toLowerCase();
            if (addedHashes.has(hashLower)) return;
            const cachedInfo = cache[hashLower];
            // Its folder only if it was downloading before (restored): a new one has none yet
            const folder = cachedInfo?.name || '';
            uncompleted.push({
                hash: pending.hash,
                title: cachedInfo?.title || pending.title,
                name: folder,
                slug: cachedInfo?.slug || pending.slug || pending.hash,
                isActive: true,
                isFileOnly: false,
                isPendingVerification: false,
                poster: posterForDownload(folder || pending.title, pending.hash, cachedInfo?.poster, savedPosters),
                pendingStatus: liveStatuses[hashLower] ?? pending,
            });
            addedHashes.add(hashLower);
            if (folder) usedFolderNames.add(folder.toLowerCase());
        });

        // STEP 2: Process cache entries that are NOT in backend downloads
        // These are "pending verification" - show them with loading state
        Object.values(cache).forEach((cachedInfo: CachedDownloadInfo) => {
            const hashLower = cachedInfo.hash.toLowerCase();
            
            // Skip if already added (in backend) or if no hash (will be handled as file-only)
            if (!cachedInfo.hash || addedHashes.has(hashLower) || backendHashes.has(hashLower)) {
                return;
            }

            // Check if there's a matching file on disk (if downloadedFiles has loaded)
            let matchingFolder: string | null = null;
            let matchingFiles: Array<{ name: string; path: string; size: number; extension: string }> | null = null;
            let filePath: string | undefined = undefined;
            let fileSize: number | undefined = undefined;

            if (filesByFolder.size > 0) {
                // Its own folder first (remembered torrent name), then one named after the movie,
                // skipping folders another download already claimed (two qualities of one movie)
                const folders = [...filesByFolder.entries()].filter(([folderName]) => !usedFolderNames.has(folderName.toLowerCase()));
                const match = folders.find(([folderName]) => cachedInfo.name && (folderName === cachedInfo.name || folderLabel(folderName) === cachedInfo.name))
                    || folders.find(([folderName]) => cacheEntryMatchesFolder(cachedInfo, folderName));
                if (match) {
                    matchingFolder = match[0];
                    matchingFiles = match[1];
                }

                if (matchingFiles && matchingFiles.length > 0) {
                    const mainFile = matchingFiles.reduce((prev, current) => 
                        current.size > prev.size ? current : prev
                    );
                    filePath = mainFile.path;
                    fileSize = mainFile.size;
                    matchingFolder = matchingFolder || cachedInfo.title;
                }
            } else {
                matchingFolder = cachedInfo.title;
            }

            // For cache entries, use cache's isCompleted status
            // But mark as pending verification if incomplete (waiting for backend to verify)
            const isCompleted = cachedInfo.isCompleted ?? false;
            // Only while the backend's list (or the restore) hasn't arrived: once it has, an
            // incomplete download it doesn't know is stopped, and can be retried or deleted
            const isWaitingForBackend = !hasLoadedDownloads || isRestoring || !hasCheckedDisk;
            const isPendingVerification = !isCompleted && isWaitingForBackend;
            const isStopped = !isCompleted && !isWaitingForBackend;

            const downloadItem: CombinedDownload = {
                hash: cachedInfo.hash,
                title: cachedInfo.title,
                name: matchingFolder || cachedInfo.title,
                slug: cachedInfo.slug || cachedInfo.hash,
                isActive: false, // Not in backend, so not active
                isFileOnly: false,
                filePath: filePath,
                fileSize: fileSize,
                isPendingVerification: isPendingVerification,
                isStopped,
                poster: posterForDownload(matchingFolder || cachedInfo.title, cachedInfo.hash, cachedInfo.poster, savedPosters),
            };

            addedHashes.add(hashLower);

            // Add to appropriate list based on cache completion status
            if (isCompleted) {
                completedList.push(downloadItem);
            } else {
                uncompleted.push(downloadItem);
            }
            
            // Track the folder name so we don't add it as file-only in STEP 3
            const folderNameToTrack = matchingFolder || cachedInfo.title;
            if (folderNameToTrack) {
                usedFolderNames.add(folderNameToTrack.toLowerCase());
            }
        });

        // STEP 3: Add file-only downloads (files not in cache or backend)
        filesByFolder.forEach((files, folderName) => {
            const label = folderLabel(folderName);
            // Skip if this folder name is already used by a download in STEP 1 or STEP 2
            if (usedFolderNames.has(folderName.toLowerCase())) {
                return;
            }
            
            // Skip if already added (has a hash that was processed) - redundant check but kept for safety
            if (addedHashes.has(folderName.toLowerCase())) {
                return;
            }
            
            // Check if this folder matches any cache entry by title (without hash match)
            let hasHashMatch = false;
            for (const info of Object.values(cache) as CachedDownloadInfo[]) {
                if (cacheEntryMatchesFolder(info, folderName)) {
                    // If it has a hash and was already added, skip
                    if (info.hash && addedHashes.has(info.hash.toLowerCase())) {
                        hasHashMatch = true;
                        break;
                    }
                }
            }
            
            if (hasHashMatch) {
                return;
            }
            
            const mainFile = files.reduce((prev, current) => 
                current.size > prev.size ? current : prev
            );
            
            // Check if we have cached info for this file
            let cachedInfo: CachedDownloadInfo | null = null;
            for (const info of Object.values(cache) as CachedDownloadInfo[]) {
                if (cacheEntryMatchesFolder(info, folderName)) {
                    cachedInfo = info;
                    break;
                }
            }
            
            // If cache entry exists with a hash, skip it
            // It's a real download that should be handled in STEP 2, not as file-only
            // This prevents in-progress downloads from appearing as file-only in completed list
            if (cachedInfo && cachedInfo.hash) {
                return;
            }
            
            // If cache entry exists without hash but is incomplete, skip it
            // It's an in-progress download that shouldn't be treated as file-only
            if (cachedInfo && cachedInfo.isCompleted === false) {
                return;
            }
            
            // Use cache's isCompleted flag - if not in cache, assume completed (legacy file)
            const isCompleted = cachedInfo?.isCompleted ?? true;
            
            const downloadItem: CombinedDownload = {
                title: cachedInfo?.title || label,
                name: folderName,
                isActive: false,
                isFileOnly: true,
                filePath: mainFile.path,
                fileSize: mainFile.size,
                isPendingVerification: false, // File-only downloads don't need verification
                poster: posterForDownload(cachedInfo?.title || label, cachedInfo?.hash, cachedInfo?.poster, savedPosters),
            };
            
            if (isCompleted) {
                completedList.push(downloadItem);
            } else {
                uncompleted.push(downloadItem);
            }
        });

        // Sort within each group for stable ordering
        const sortByKey = (a: CombinedDownload, b: CombinedDownload) => {
            const aKey = a.hash || a.name;
            const bKey = b.hash || b.name;
            return aKey.localeCompare(bKey);
        };
        
        uncompleted.sort(sortByKey);
        completedList.sort(sortByKey);

        return { uncompletedDownloads: uncompleted, completedDownloads: completedList };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [downloads, pendingDownloads, downloadedFiles, cacheValidationVersion, hasLoadedDownloads, isRestoring, hasCheckedDisk, liveStatuses]); // Recalculates when downloads, downloadedFiles, or cache validation changes

    // Filter downloads based on search query
    const filteredUncompletedDownloads = useMemo(() => {
        if (!searchQuery.trim()) {
            return uncompletedDownloads;
        }
        const query = searchQuery.toLowerCase().trim();
        return uncompletedDownloads.filter(download => {
            const displayTitle = download.title?.toLowerCase() || download.name?.toLowerCase() || '';
            const name = download.name?.toLowerCase() || '';
            return displayTitle.includes(query) || name.includes(query);
        });
    }, [uncompletedDownloads, searchQuery]);

    const filteredCompletedDownloads = useMemo(() => {
        if (!searchQuery.trim()) {
            return completedDownloads;
        }
        const query = searchQuery.toLowerCase().trim();
        return completedDownloads.filter(download => {
            const displayTitle = download.title?.toLowerCase() || download.name?.toLowerCase() || '';
            const name = download.name?.toLowerCase() || '';
            return displayTitle.includes(query) || name.includes(query);
        });
    }, [completedDownloads, searchQuery]);

    // Downloads without a poster: find one (by IMDb code when the download has one, else by the
    // title in its name) and save it under the keys the list reads, the folder and the hash.
    // Not cancelled when the list is built again (it is, several times as the page loads): each
    // poster shows as soon as it's found, and one found after leaving the page is kept for the next
    // visit. A lookup the server couldn't answer is tried again a little later.
    const isMountedRef = useRef(true);
    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    useEffect(() => {
        const cache = getDownloadsCache();
        const pending = [...completedDownloads, ...uncompletedDownloads]
            .filter((item) => !item.poster && (item.name || item.title))
            .map((item) => ({
                item,
                key: (item.hash || item.name || item.title).toLowerCase(),
                // The title is the movie's name when the download came from the catalogue; the
                // folder (the torrent's name) has the year, which tells remakes apart
                releaseName: (item.name && folderLabel(item.name)) || item.title,
                imdbCode: item.hash ? cache[item.hash.toLowerCase()]?.imdbCode : undefined,
            }))
            .filter(({ key }) => !posterLookupAttempted.has(key) && !posterLookupInFlight.has(key));
        if (!pending.length) return;

        pending.forEach(({ key }) => posterLookupInFlight.add(key));
        const queue = [...pending];
        let failed = false;

        const lookUp = async () => {
            for (let next = queue.shift(); next; next = queue.shift()) {
                const { item, key, releaseName, imdbCode } = next;
                try {
                    const poster = await findPosterForRelease(releaseName, imdbCode, { strict: true })
                        || (item.title && item.title !== releaseName ? await findPosterForRelease(item.title, null, { strict: true }) : '');
                    // Asked and answered, found or not: not asked again this session
                    posterLookupAttempted.add(key);
                    if (!poster) continue;
                    if (item.name) saveDownloadPoster(item.name, poster);
                    if (item.title) saveDownloadPoster(item.title, poster);
                    if (item.hash) updateCachedPoster(item.hash, poster);
                    if (isMountedRef.current) setCacheValidationVersion((version) => version + 1);
                } catch {
                    // The server couldn't be asked (still starting, say): left for the retry
                    failed = true;
                } finally {
                    posterLookupInFlight.delete(key);
                }
            }
        };

        Promise.all(Array.from({ length: POSTER_LOOKUPS_AT_ONCE }, lookUp)).then(() => {
            // Building the list again runs this effect again, which asks for what failed
            if (failed) setTimeout(() => {
                if (isMountedRef.current) setCacheValidationVersion((version) => version + 1);
            }, POSTER_RETRY_MS);
        });
    }, [completedDownloads, uncompletedDownloads]);

    const throttledSetDownloadInfo = useRef(
        throttle((data: DownloadProgressData) => {
            setDownloadsStatus(prev => {
                const existing = prev.find(dl => dl.hash === data.hash);

                return [
                    ...prev.filter(dl => dl.hash !== data.hash),
                    {
                        ...existing,
                        ...data,
                        paused: data.paused ?? existing?.paused ?? false,
                        done: data.done ?? existing?.done ?? false,
                    },
                ];
            });
        }, 500)
    ).current;

    const pauseDownloadHandler = async (hash: string) => {
        setDownloadsStatus(prev =>
            prev.map(d =>
                d.hash === hash ? { ...d, paused: true } : d
            )
        );
        // The badge counts from the store: it changes now, not at the next update
        dispatch(updateDownloadStatus({ hash, paused: true, queued: false }));
        await pauseDownload(hash);
    }

    const resumeDownloadHandler = async (hash: string) => {
        setDownloadsStatus(prev =>
            prev.map(d =>
                d.hash === hash ? { ...d, paused: false } : d
            )
        );
        dispatch(updateDownloadStatus({ hash, paused: false }));
        await resumeDownload(hash);
    }

    /** Without dir only the torrent is stopped: one still looking for peers has no folder yet */
    const clearTorrentHandler = async (hash: string, dir?: string) => {
        try {
            // Delete from backend FIRST (this removes from activeTorrents and deletes directory)
            // Only update state if deletion succeeds
            const response = await deleteDownload(hash, dir);
            
            // Only proceed with state updates if deletion was successful
            if (response.status === 200) {
                // Remove from local state
                setDownloadsStatus(prev =>
                    prev.filter(d => d.hash !== hash)
                );
                
                // Remove from Redux downloads state
                dispatch(removeDownload(hash));
                
                // Remove from completed state (already handled by removeDownload)
                // But ensure it's also removed from completed array
                dispatch(setCompleted(completed.filter(c => c !== hash.toLowerCase())));
                
                // Remove from cache and from Continue watching
                removeDownloadInfo(hash);
                removeHistoryForDownload({ hash });
                
                // Wait a bit to ensure file system operations complete before refreshing
                // This prevents the deleted file from reappearing in the list
                setTimeout(() => {
                    // Refresh downloaded files to reflect deletion
                    if (settings.downloadsFolderPath) {
                        dispatch(fetchDownloadedFilesAsync(settings.downloadsFolderPath));
                    }
                    // Also refresh downloads list to ensure backend state is synced
                    dispatch(fetchAllDownloadsAsync());
                }, 500);
            } else {
                console.error('Failed to delete download: Backend returned non-200 status', response.status);
            }
        } catch (error) {
            console.error('Error deleting download:', error);
            // Don't update state if deletion failed - file still exists
        }
    }

    // A stopped download (it couldn't be started): ask the backend to look for peers again
    const retryDownload = async (download: CombinedDownload) => {
        if (!download.hash || !download.slug || !socket?.id || !settings.downloadsFolderPath) return;
        const hash = download.hash;
        setRetrying((current) => ({ ...current, [hash]: true }));
        try {
            await addNewTorrent({
                slug: download.slug,
                hash,
                title: download.title,
                dir: settings.downloadsFolderPath,
                sid: socket.id,
            });
            await dispatch(fetchAllDownloadsAsync());
        } catch (error) {
            console.error('Error retrying download:', error);
        } finally {
            setRetrying((current) => {
                const next = { ...current };
                delete next[hash];
                return next;
            });
        }
    };

    const handlePlay = async (slug: string | undefined, hash: string | undefined, title: string, background_image: string, filePath?: string, folderName?: string) => {
        if (!hash) {
            console.warn('Cannot play download without hash');
            return;
        }

        // Check if download is completed (100%) - if so, play from disk
        const cache = getDownloadsCache();
        const cachedInfo = cache[hash.toLowerCase()];
        const isCompleted = cachedInfo?.isCompleted || false;

        if (isCompleted && filePath && folderName) {
            // Play from disk for completed downloads
            await handlePlayFileOnly(filePath, folderName, title, hash);
            return;
        }

        // For in-progress downloads, play via stream. Without a catalogue slug (a magnet-link
        // download), the hash stands in for it, as when it was first played.
        const streamSlug = slug || hash;
        const res = await playTorrent(hash);
        if (res.status === 200) {
            const image = background_image || lookupSavedPoster(title, hash);
            navigate(`/stream/${streamSlug}?hash=${hash}&title=${encodeURIComponent(title)}&poster=${encodeURIComponent(image)}&cover=${encodeURIComponent(image)}`, {
                state: {
                    from: '/downloads'
                }
            });
        }
    }

    const handlePlayFileOnly = async (filePath: string, folderName: string, title: string, downloadHash?: string) => {
        // For file-only downloads, stream directly from file path using the backend endpoint
        const fullPath = `${settings.downloadsFolderPath}/${filePath}`;
        const streamUrl = `${API_URL}/stream/file/stream?path=${encodeURIComponent(fullPath)}`;
        const poster = lookupSavedPoster(title, folderName);
        const params = new URLSearchParams({
            src: streamUrl,
            title,
        });
        if (poster) {
            params.set('poster', poster);
            params.set('cover', poster);
        }
        // Same history entry as when this torrent is streamed (see Player's progress key)
        if (downloadHash) params.set('downloadHash', downloadHash.toLowerCase());
        
        // Navigate to watch page with the stream URL and navigation state
        navigate(`/watch-file?${params.toString()}`, {
            state: {
                from: '/downloads'
            }
        });
    }

    const handleDeleteFileOnly = async (folderName: string, title?: string) => {
        try {
            // Delete the directory from disk via backend FIRST
            // Only update state if deletion succeeds
            const dirToDelete = `${settings.downloadsFolderPath}/${folderName}`;
            const response = await deleteDownload('', dirToDelete); // Empty hash for file-only deletes
            
            // Only proceed with state updates if deletion was successful
            if (response.status === 200) {
                // Find the file in downloadedFiles
                const filesInFolder = downloadedFiles.filter((file) => containingFolder(file.path) === folderName);
                
                filesInFolder.forEach((file) => {
                    dispatch(removeDownloadedFile(file.path));
                });
                
                // Check cache for any matching download info
                const cache = getDownloadsCache();
                const matchedHashes: string[] = [];
                for (const [hash, info] of Object.entries(cache)) {
                    if (info.title === folderName || (title && info.title === title)) {
                        matchedHashes.push(hash);
                        removeDownloadInfo(hash);
                    }
                }
                if (matchedHashes.length > 0) {
                    matchedHashes.forEach((hash) => removeHistoryForDownload({ hash }));
                } else {
                    removeHistoryForDownload({ titles: [folderName, title || ''] });
                }
                
                // Wait a bit to ensure file system operations complete before refreshing
                // This prevents the deleted file from reappearing in the list
                setTimeout(() => {
                    // Refresh downloaded files to reflect deletion
                    if (settings.downloadsFolderPath) {
                        dispatch(fetchDownloadedFilesAsync(settings.downloadsFolderPath));
                    }
                }, 500);
            } else {
                console.error('Failed to delete file-only download: Backend returned non-200 status', response.status);
            }
        } catch (error) {
            console.error('Error deleting file-only download:', error);
            // Don't update state if deletion failed - file still exists
        }
    }

    useEffect(() => {
        if (!socket?.id) return;

        const handleProgress = (data: DownloadProgressData) => {
            // Check if download is completed (100% or done flag)
            const isCompleted = data.done || (data.progress !== undefined && data.progress >= 1.0);
            const hashLower = data.hash.toLowerCase();
            
            if (isCompleted) {
                // Only process completion once per download
                if (!completedFetchedRef.current.has(hashLower)) {
                    completedFetchedRef.current.add(hashLower);
                    
                    dispatch(setCompleted([...completed.filter(c => c !== hashLower), hashLower]));
                    // Update cache to mark as completed
                    updateDownloadCompletion(data.hash, true);
                    // Trigger re-render to reflect cache update
                    setCacheValidationVersion(prev => prev + 1);
                    
                    // Debounce fetch to avoid multiple rapid calls
                    // Clear any existing timeout
                    if (fetchTimeoutRef.current) {
                        clearTimeout(fetchTimeoutRef.current);
                    }
                    // Schedule fetch after a short delay (only if not already pending)
                    fetchTimeoutRef.current = setTimeout(() => {
                        dispatch(fetchAllDownloadsAsync());
                        fetchTimeoutRef.current = null;
                    }, 500); // Small delay to batch multiple completions
                }
            }

            // Cache download progress for better UX (persists across page reloads)
            updateDownloadProgress(
                data.hash,
                data.progress || 0,
                data.speed || 0,
                data.peers || 0,
                data.downloaded || 0,
                data.timeRemaining || 0,
                data.paused || false
            );

            throttledSetDownloadInfo({
                ...data,
                downloaded: data.downloaded || 0,
                peers: data.peers || 0,
                timeRemaining: data.timeRemaining || 0,
                fileName: data.fileName || '',
                done: isCompleted, // Use computed isCompleted
                paused: data.paused || false,
            } satisfies DownloadProgressData);
        }

        const handleNewDownload = () => {
            // When a new download is added (including restored downloads), refetch the downloads list
            // This ensures the UI shows the newly restored download
            dispatch(fetchAllDownloadsAsync());
        }

        const handleTorrentStatus = (data: TorrentStatusEvent) => {
            if (!data?.hash) return;
            const { hash, ...status } = data;
            setLiveStatuses((current) => ({ ...current, [hash.toLowerCase()]: status }));
        };

        // Couldn't be started (e.g. no peers found): it shows as stopped once the list is refreshed
        const handleTorrentError = (data: TorrentErrorEvent) => {
            if (!data?.hash) return;
            dispatch(fetchAllDownloadsAsync());
        };

        socket.on('torrentStatus', handleTorrentStatus);
        socket.on('torrentError', handleTorrentError);
        socket.on('downloadProgress', handleProgress);
        socket.on('downloadDone', (data: DownloadProgressData) => {
            // downloadDone event also triggers handleProgress, which handles completion logic
            // So we don't need to duplicate the logic here
            handleProgress(data);
        });
        socket.on('newDownload', handleNewDownload);

        return () => {
            socket.off('downloadProgress', handleProgress);
            socket.off('downloadDone', handleProgress);
            socket.off('newDownload', handleNewDownload);
            socket.off('torrentStatus', handleTorrentStatus);
            socket.off('torrentError', handleTorrentError);
            // Clear any pending fetch timeout
            if (fetchTimeoutRef.current) {
                clearTimeout(fetchTimeoutRef.current);
                fetchTimeoutRef.current = null;
            }
        }
    }, [
        socket,
        throttledSetDownloadInfo,
        completed,
        dispatch,
    ]);

    // Everything one card needs, from the live socket status first, then the downloads cache
    const getItemView = (download: CombinedDownload, isCompleted: boolean) => {
        const hasHash = !!download.hash;
        const fileOnly = download.isFileOnly;
        const cache = getDownloadsCache();

        let cachedInfo: CachedDownloadInfo | null = download.hash ? cache[download.hash.toLowerCase()] ?? null : null;
        if (!cachedInfo) {
            for (const info of Object.values(cache) as CachedDownloadInfo[]) {
                if (download.name === info.title ||
                    download.title === info.title ||
                    download.name.includes(info.title) ||
                    info.title.includes(download.name)) {
                    cachedInfo = info;
                    break;
                }
            }
        }

        const live = hasHash ? downloadsStatus.find(s => s.hash === download.hash) ?? null : null;
        const sizeBytes = cachedInfo?.sizeBytes || 0;

        // 0..1
        let progress = 1;
        if (isCompleted) {
            progress = 1;
        } else if (hasHash) {
            progress = live?.progress || cachedInfo?.progress || 0;
        } else if (fileOnly && download.fileSize && sizeBytes) {
            progress = Math.min(1, download.fileSize / sizeBytes);
        }

        const paused = hasHash
            ? (live ? Boolean(live.paused) : Boolean(cachedInfo?.paused))
            : false;
        const downloaded = live?.downloaded || cachedInfo?.downloaded || (fileOnly ? download.fileSize : 0) || progress * sizeBytes;

        return {
            key: download.hash || `file-${download.name}`,
            hasHash,
            fileOnly,
            displayTitle: cachedInfo?.title || download.title || download.name,
            // The saved download knows its quality; otherwise the folder or file name usually says it
            quality: (cachedInfo?.quality && qualityTier(cachedInfo.quality))
                || qualityFromName(`${download.name} ${download.filePath || ''}`),
            posterUrl: cachedInfo?.poster || download.poster,
            progress,
            paused,
            isQueued: Boolean(live?.queued),
            downloaded,
            totalSize: sizeBytes ? formatBytes(sizeBytes) : undefined,
            completedSize: download.fileSize || sizeBytes || 0,
            speed: live?.speed ?? cachedInfo?.speed ?? 0,
            peers: live?.peers ?? cachedInfo?.peers ?? null,
            timeRemaining: live?.timeRemaining ?? cachedInfo?.timeRemaining ?? null,
            uploadSpeed: live?.uploadSpeed ?? 0,
            isSeeding: Boolean(isCompleted && hasHash && live && !live.paused),
            isPendingVerification: download.isPendingVerification === true,
            pendingStatus: download.pendingStatus,
            isStopped: download.isStopped === true,
        };
    };

    // The download the user asked to delete, waiting for them to confirm
    const [pendingDelete, setPendingDelete] = useState<{ download: CombinedDownload; displayTitle: string; isCompleted: boolean; isFindingPeers: boolean } | null>(null);
    const cancelDelete = useCallback(() => setPendingDelete(null), []);

    const confirmDelete = () => {
        if (!pendingDelete) return;
        deleteItem(pendingDelete.download, pendingDelete.displayTitle);
        setPendingDelete(null);
    };

    const deleteItem = (download: CombinedDownload, displayTitle: string) => {
        if (download.hash) {
            // Never the downloads folder itself: a torrent with no folder of its own is only stopped
            const folder = download.name?.trim();
            clearTorrentHandler(download.hash, folder ? `${settings.downloadsFolderPath}/${folder}` : undefined);
        } else {
            handleDeleteFileOnly(download.name, displayTitle);
        }
    };

    const renderDownloadItem = (download: CombinedDownload, isCompleted: boolean) => {
        const view = getItemView(download, isCompleted);
        const { hasHash, fileOnly, displayTitle, posterUrl, isPendingVerification, quality, pendingStatus, isStopped } = view;
        const showFileName = !!download.name && !collectionKey(download.name) && download.name !== displayTitle;
        const isFindingPeers = !isCompleted && !!pendingStatus;
        const isRetrying = !!(download.hash && retrying[download.hash]);
        // Still looking for peers, or crawling: a game to pass the time
        const isSlow = !isCompleted && !isPendingVerification && !isStopped && (
            isFindingPeers || (hasHash && !view.paused && !view.isQueued && view.progress < 1 && view.speed < SLOW_DOWNLOAD_BYTES_PER_SECOND)
        );
        const imdbCode = savedSubtitles.size > 0 ? imdbCodeOf(download) : undefined;
        const savedLangs = (imdbCode && savedSubtitles.get(imdbCode)) || [];

        return (
            <div
                key={view.key}
                className={twMerge(
                    'group relative isolate flex gap-3 w-full rounded-md border border-stone-700/60 bg-stone-800/80 p-3 transition-colors duration-150',
                    isPendingVerification ? 'opacity-50 pointer-events-none' : 'hover:border-stone-600 hover:bg-stone-800'
                )}
            >
                {isPendingVerification && (
                    <div className='absolute inset-0 z-10 flex flex-col items-center justify-center rounded-md bg-stone-900/80'>
                        <LoadingIcon size={30} className='!opacity-100' />
                        <p className='mt-2 text-sm font-medium text-white'>Loading...</p>
                    </div>
                )}

                {/* Poster, or a placeholder so every card lines up */}
                <div className='shrink-0'>
                    {posterUrl ? (
                        <img
                            src={posterUrl}
                            alt={displayTitle}
                            className='aspect-[2/3] w-[72px] md:w-[96px] rounded-sm object-cover shadow-md'
                        />
                    ) : (
                        <PosterPlaceholder className='w-[72px] md:w-[96px]' />
                    )}
                </div>

                <div className='flex min-w-0 flex-1 flex-col gap-2'>
                    <div className='flex min-w-0 items-start gap-2'>
                        <div className='min-w-0 flex-1'>
                            {/* The tag sits beside the title, not in it: a long name clamped to two lines
                                would otherwise cut it off */}
                            <div className='flex min-w-0 items-start gap-2'>
                                <p className='min-w-0 line-clamp-2 break-words text-base md:text-lg font-medium text-stone-100' title={displayTitle}>
                                    {displayTitle}
                                </p>
                                {quality && <QualityBadge quality={quality} className='mt-1 md:mt-1.5' />}
                            </div>
                            {showFileName && (
                                <p className='truncate text-xs italic text-stone-500' title={download.name}>{download.name}</p>
                            )}
                            {savedLangs.length > 0 && (
                                <div className='mt-1 flex flex-wrap items-center gap-1.5' aria-label='Saved subtitles'>
                                    {savedLangs.map((lang) => {
                                        const label = `${subtitleLanguageName(lang)} subtitles saved`;
                                        return (
                                            <Flag
                                                key={lang}
                                                code={resolveCountryCode(lang)}
                                                title={label}
                                                fallback={(
                                                    <span title={label} className='select-none rounded-[3px] border border-stone-600 px-1 py-px text-[10px] font-bold leading-none text-stone-300'>
                                                        {lang.toUpperCase()}
                                                    </span>
                                                )}
                                                className='h-3 w-[18px] rounded-[2px] object-cover'
                                            />
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        <div className='flex shrink-0 items-center gap-0.5'>
                            <Button
                                title='Open folder'
                                onClick={() => window.electronAPI.openFolder(`${settings.downloadsFolderPath}/${download.name}`)}
                                disabled={isPendingVerification || !download.name}
                                className='aspect-square bg-transparent text-stone-400 hover:bg-stone-700 hover:text-stone-100'
                            >
                                <BiFolderOpen />
                            </Button>
                            <Button
                                title={isCompleted ? 'Delete download' : isFindingPeers ? 'Cancel download' : 'Cancel and delete download'}
                                onClick={() => setPendingDelete({ download, displayTitle, isCompleted, isFindingPeers })}
                                disabled={isPendingVerification}
                                className='aspect-square bg-transparent text-stone-400 hover:bg-red-500/20 hover:text-red-400'
                            >
                                <BsTrash />
                            </Button>
                        </div>
                    </div>

                    {isCompleted ? (
                        <div className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-400'>
                            <span className='flex items-center gap-1 text-green-400'>
                                <MdFileDownloadDone className='text-sm' />
                                Completed
                            </span>
                            {view.completedSize > 0 && <span>{formatBytes(view.completedSize)}</span>}
                            {view.isSeeding && (
                                <span className='flex items-center gap-1.5'>
                                    <span className='h-1.5 w-1.5 animate-pulse rounded-full bg-green-400' />
                                    Seeding{view.uploadSpeed ? ` · ${formatBytesPerSecond(view.uploadSpeed)}` : ''}
                                    <button
                                        type='button'
                                        onClick={() => {
                                            if (!download.hash) return;
                                            const hash = download.hash;
                                            stopSeeding(hash);
                                            setDownloadsStatus((prev) => prev.map((status) => (
                                                status.hash === hash ? { ...status, paused: true, uploadSpeed: 0 } : status
                                            )));
                                        }}
                                        className='cursor-pointer text-blue-500 hover:text-blue-400'
                                    >
                                        Stop
                                    </button>
                                </span>
                            )}
                        </div>
                    ) : isFindingPeers ? (
                        <DownloadProgressCard
                            progress={view.progress}
                            status='Looking for peers'
                            note={describeStatus(pendingStatus!, 'stream')}
                            downloaded={view.downloaded}
                            totalSize={view.totalSize}
                            peers={pendingStatus!.peers ?? 0}
                        />
                    ) : isStopped ? (
                        <div className='flex flex-col gap-1.5 rounded-sm bg-stone-900 px-2 py-2 text-xs'>
                            <span className='font-medium text-amber-400'>Not downloading</span>
                            <span className='text-stone-400'>
                                This download couldn't be started, usually because no one is sharing the torrent right now.
                                Try again, or delete it.
                            </span>
                            {download.slug && (
                                <Button
                                    onClick={() => retryDownload(download)}
                                    disabled={isRetrying}
                                    className='self-start gap-1.5 bg-stone-700 px-2.5 text-xs text-white hover:bg-stone-600'
                                >
                                    {isRetrying && <LoadingIcon size={14} className='!opacity-100' />}
                                    Try again
                                </Button>
                            )}
                        </div>
                    ) : (hasHash || fileOnly) && (
                        <DownloadProgressCard
                            progress={view.progress}
                            paused={view.paused || view.isQueued}
                            queued={view.isQueued}
                            downloaded={view.downloaded}
                            totalSize={view.totalSize}
                            speed={view.speed}
                            peers={view.peers}
                            timeRemaining={view.timeRemaining}
                            disabled={isPendingVerification}
                            onTogglePause={hasHash && download.hash
                                ? () => view.paused ? resumeDownloadHandler(download.hash!) : pauseDownloadHandler(download.hash!)
                                : undefined}
                        />
                    )}

                    {/* One row whatever shows in it, so the card keeps its height */}
                    <div className='mt-auto flex justify-end gap-2'>
                        {isSlow && <PlayWhileWaitingButton origin='downloads' delayMs={0} />}
                        {hasHash && download.hash && !isFindingPeers && !isStopped && (
                            <Button
                                onClick={() => handlePlay(download.slug, download.hash, download.title, '', download.filePath, download.name)}
                                disabled={isPendingVerification}
                                title={isCompleted ? 'Watch now' : 'Continue stream'}
                                className='gap-1.5 bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-500'
                            >
                                <BsPlayFill />
                                {isCompleted ? 'Watch now' : 'Continue stream'}
                            </Button>
                        )}
                        {fileOnly && download.filePath && !download.hash && isCompleted && (
                            <Button
                                onClick={() => handlePlayFileOnly(download.filePath!, download.name, download.title)}
                                disabled={isPendingVerification}
                                className='gap-1.5 bg-blue-600 px-3 text-sm font-medium text-white hover:bg-blue-500'
                            >
                                <BsPlayFill />
                                Watch now
                            </Button>
                        )}
                    </div>
                </div>
            </div>
        );
    };

    // Single items, and season packs / collections grouped in a folder that can be collapsed
    const renderGroups = (items: CombinedDownload[], isCompleted: boolean) => groupDownloads(items).map((group) => {
        if (group.kind === 'item') return renderDownloadItem(group.item, isCompleted);
        const open = searchQuery.trim() ? true : openCollections[group.name] !== false;
        return (
            <div key={`collection-${group.name}`} className='flex flex-col gap-2'>
                <button
                    type='button'
                    onClick={() => setOpenCollections((current) => ({ ...current, [group.name]: !open }))}
                    className='flex w-full cursor-pointer items-center gap-2 rounded-md border border-stone-700/60 bg-stone-900 px-3 py-2 text-left text-stone-200 hover:bg-stone-800'
                >
                    <BiChevronDown className={`shrink-0 text-2xl transition-transform ${open ? '' : '-rotate-90'}`} />
                    <BiFolder className='shrink-0 text-xl text-stone-400' />
                    <span className='min-w-0 flex-1 truncate font-medium'>{folderLabel(group.name)}</span>
                    <span className='shrink-0 rounded-full bg-stone-700 px-2 py-0.5 text-xs text-stone-300'>{group.items.length}</span>
                </button>
                {open && (
                    <div className='ml-3 flex flex-col gap-2 border-l border-stone-700 pl-3'>
                        {group.items.map((item) => renderDownloadItem(item, isCompleted))}
                    </div>
                )}
            </div>
        );
    });

    // Header summary: how many are downloading right now, and how fast in total
    const activeStatuses = downloadsStatus.filter((status) => !status.done && !status.paused && !status.queued);
    const totalSpeed = activeStatuses.reduce((sum, status) => sum + (status.speed || 0), 0);
    const hasAnyDownloads = uncompletedDownloads.length > 0 || completedDownloads.length > 0;
    const hasResults = filteredUncompletedDownloads.length > 0 || filteredCompletedDownloads.length > 0;

    const sectionHeader = (title: string, count: number, extra?: React.ReactNode) => (
        <div className='flex items-center gap-2'>
            <h2 className='text-lg font-semibold text-stone-200'>{title}</h2>
            <span className='rounded-full bg-stone-800 px-2 py-0.5 text-xs text-stone-400'>{count}</span>
            {extra}
        </div>
    );

  return (
    <Page>
        <Container id='downloadsPage' className='grow'>
            <PageTitle>
                <BackButton cb={() => navigate (-1)} />
                <span className='grow -mt-1'>Downloads</span>
            </PageTitle>

            <PageDescription>All your active and completed downloads in one place. Track progress, and start streaming when ready.</PageDescription>

            <BackToTop isVisible={isBackToTopBtnVisible} />

            <ConfirmDialog
                isOpen={!!pendingDelete}
                title={pendingDelete?.isCompleted ? 'Delete download?' : pendingDelete?.isFindingPeers ? 'Cancel download?' : 'Cancel and delete download?'}
                message={
                    <>
                        <span className='font-semibold'>{pendingDelete?.displayTitle}</span>
                        {pendingDelete?.isCompleted
                            ? ' will be deleted from your computer.'
                            : pendingDelete?.isFindingPeers
                                ? ' is still looking for peers. It will stop looking, and be removed from your downloads.'
                                : ' will stop downloading, and what was downloaded so far will be deleted from your computer.'}
                        <span className='mt-1 block text-sm text-stone-400'>This can't be undone.</span>
                    </>
                }
                confirmLabel={pendingDelete?.isFindingPeers ? 'Cancel download' : 'Delete'}
                cancelLabel={pendingDelete?.isFindingPeers ? 'Keep' : 'Cancel'}
                destructive
                onConfirm={confirmDelete}
                onCancel={cancelDelete}
            />

            <div className='flex flex-col gap-6 lg:w-1/2 md:w-3/4 w-full'>
                {hasAnyDownloads && (
                    <div className='flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between'>
                        <label className='relative flex w-full sm:w-72 items-center'>
                            <BiSearch className='pointer-events-none absolute left-2.5 text-stone-400' />
                            <input
                                type="search"
                                id='downloadsSearchInput'
                                autoComplete='off'
                                placeholder='Search downloads...'
                                aria-label='Search downloads'
                                className='w-full rounded-md border border-stone-700 bg-stone-900 py-1.5 pl-8 pr-2 text-sm text-white outline-none placeholder:text-stone-500 focus:border-blue-500'
                                value={searchQuery}
                                onChange={(ev: ChangeEvent<HTMLInputElement>) => setSearchQuery(ev.target.value)}
                            />
                        </label>

                        <div className='flex items-center gap-2 text-xs text-stone-400'>
                            {activeStatuses.length > 0 ? (
                                <span className='flex items-center gap-1.5 rounded-full bg-blue-500/15 px-2.5 py-1 text-blue-300'>
                                    <span className='h-1.5 w-1.5 animate-pulse rounded-full bg-blue-400' />
                                    {activeStatuses.length} downloading · {formatBytesPerSecond(totalSpeed)}
                                </span>
                            ) : (
                                <span className='rounded-full bg-stone-800 px-2.5 py-1'>No active downloads</span>
                            )}
                        </div>
                    </div>
                )}

                {filteredUncompletedDownloads.length > 0 && (
                    <section className='flex flex-col gap-3' aria-label='In progress'>
                        {sectionHeader('In progress', filteredUncompletedDownloads.length)}
                        <div className='flex flex-col gap-2'>
                            {renderGroups(filteredUncompletedDownloads, false)}
                        </div>
                    </section>
                )}

                {filteredCompletedDownloads.length > 0 && (
                    <section className='flex flex-col gap-3' aria-label='Completed'>
                        {sectionHeader('Completed', filteredCompletedDownloads.length)}
                        <div className='flex flex-col gap-2'>
                            {renderGroups(filteredCompletedDownloads, true)}
                        </div>
                    </section>
                )}

                {!hasResults && (
                    <div className='flex flex-col items-center gap-2 rounded-md border border-dashed border-stone-700 py-12 text-center'>
                        <BsDownload className='text-3xl text-stone-600' />
                        {hasAnyDownloads ? (
                            <>
                                <p className='font-medium text-stone-300'>No downloads match "{searchQuery.trim()}"</p>
                                <Button onClick={() => setSearchQuery('')} className='bg-transparent text-sm text-blue-500 hover:bg-stone-800 hover:text-blue-400'>
                                    Clear search
                                </Button>
                            </>
                        ) : (
                            <>
                                <p className='font-medium text-stone-300'>No downloads yet</p>
                                <p className='text-sm text-stone-500'>Movies you download appear here, so you can watch them anytime.</p>
                            </>
                        )}
                    </div>
                )}
            </div>
        </Container>
    </Page>
  )
}

export default DownloadsPage;
