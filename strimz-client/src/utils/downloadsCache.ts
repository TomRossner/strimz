import { Torrent } from './types';

export interface CachedDownloadInfo {
    hash: string;
    slug: string;
    title: string;
    quality: string;
    size: number;
    sizeBytes: number;
    /** The torrent's name, which is also its folder in the downloads folder */
    name?: string;
    subtitleFilePath: string | null;
    subtitleLang: string | null;
    poster?: string;
    /** The movie's IMDb code, when known: finds its poster (and details) on TMDB */
    imdbCode?: string;
    isCompleted: boolean;
    timestamp: number;
    // Download progress info (cached for better UX)
    progress?: number;
    speed?: number;
    peers?: number;
    downloaded?: number;
    timeRemaining?: number;
    paused?: boolean;
    // Video playback position (for resume functionality)
    lastPlayedPosition?: number;
    lastPlayedTimestamp?: number;
}

const DOWNLOADS_CACHE_KEY = 'downloadsCache';
const DOWNLOAD_POSTERS_KEY = 'downloadPosters';

export const getSavedPosters = (): Record<string, string> => {
    const raw = localStorage.getItem(DOWNLOAD_POSTERS_KEY);
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as Record<string, string>;
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
        return {};
    }
};

export const lookupSavedPoster = (...keys: Array<string | undefined | null>) => {
    const posters = getSavedPosters();
    for (const key of keys) {
        const normalized = key?.trim().toLowerCase();
        if (normalized && posters[normalized]) return posters[normalized];
    }
    return '';
};

const releaseFolderName = (filePath?: string | null) => {
    if (!filePath) return '';
    const parts = filePath.split(/[\\/]/).filter(Boolean);
    if (parts.length < 2) return '';
    const last = parts[parts.length - 1];
    return /\.[a-z0-9]{2,4}$/i.test(last) ? parts[parts.length - 2] : last;
};

export const posterForWatch = (item: { poster?: string; title?: string; hash?: string; fileName?: string }) => {
    return item.poster || lookupSavedPoster(item.title, item.hash, releaseFolderName(item.fileName));
};

export const saveDownloadPoster = (key: string, poster: string) => {
    const normalized = key.trim().toLowerCase();
    if (!normalized || !poster) return;
    const posters = getSavedPosters();
    if (posters[normalized] === poster) return;
    posters[normalized] = poster;
    localStorage.setItem(DOWNLOAD_POSTERS_KEY, JSON.stringify(posters));
};

export const updateCachedPoster = (hash: string, poster: string) => {
    if (!hash || !poster) return;
    saveDownloadPoster(hash, poster);
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    if (!info || info.poster === poster) return;
    info.poster = poster;
    info.timestamp = Date.now();
    localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
};

export const getDownloadsCache = (): Record<string, CachedDownloadInfo> => {
    const raw = localStorage.getItem(DOWNLOADS_CACHE_KEY);
    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
};

export const saveDownloadInfo = (hash: string, info: Omit<CachedDownloadInfo, 'hash' | 'timestamp'>) => {
    const cache = getDownloadsCache();
    cache[hash.toLowerCase()] = {
        ...info,
        hash: hash.toLowerCase(),
        timestamp: Date.now(),
    };
    localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
};

/** Remembers a download's IMDb code once it is found, for its poster and subtitles next time */
export const rememberImdbCode = (hash: string, imdbCode: string) => {
    if (!hash || !/^tt\d+$/.test(imdbCode)) return;
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    if (!info || info.imdbCode === imdbCode) return;
    info.imdbCode = imdbCode;
    localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
};

/** Remembers a download's folder (its torrent name), to find it on disk once the torrent is gone */
export const rememberDownloadFolder = (hash: string, name: string): boolean => {
    if (!hash || !name) return false;
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    if (!info || info.name === name) return false;
    info.name = name;
    localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
    return true;
};

const normalizeName = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Whether a folder in the downloads folder is this cached download. Folders are named after the
 * torrent ("Fight Club (1999) [1080p] [YTS.MX]", "A.Minecraft.Movie.2025.1080p..."), the cache
 * knows the movie title ("Fight Club"): the folder must be the title followed by the year, so
 * "Alien" doesn't match "Alien Romulus (2024)".
 */
export const cacheEntryMatchesFolder = (info: CachedDownloadInfo, folderPath: string) => {
    const label = folderPath.split(/[/\\]/).filter(Boolean).pop() || folderPath;
    if (info.name && (info.name === folderPath || info.name === label)) return true;
    if (!info.title) return false;
    if (info.title === folderPath || info.title === label) return true;

    const title = normalizeName(info.title);
    const folder = normalizeName(label);
    if (!title) return false;
    if (folder === title) return true;
    if (!folder.startsWith(`${title} `)) return false;

    const year = folder.slice(title.length + 1).split(' ')[0];
    if (!/^(19|20)\d{2}$/.test(year)) return false;
    const slugYear = info.slug?.match(/-((?:19|20)\d{2})$/)?.[1];
    return !slugYear || slugYear === year;
};

/** Forgets a subtitle file that was deleted, on the downloads that used it */
export const forgetDownloadSubtitle = (fileName: string) => {
    const name = fileName.toLowerCase();
    const cache = getDownloadsCache();
    let changed = false;
    Object.values(cache).forEach((info) => {
        if (info.subtitleFilePath?.split(/[/\\]/).pop()?.toLowerCase() !== name) return;
        info.subtitleFilePath = null;
        info.subtitleLang = null;
        changed = true;
    });
    if (changed) localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
};

export const getDownloadInfo = (hash: string): CachedDownloadInfo | null => {
    const cache = getDownloadsCache();
    return cache[hash.toLowerCase()] || null;
};

export const updateDownloadCompletion = (hash: string, isCompleted: boolean) => {
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    if (info) {
        info.isCompleted = isCompleted;
        info.timestamp = Date.now();
        localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
    }
};

export const updateDownloadProgress = (
    hash: string,
    progress: number,
    speed: number,
    peers: number,
    downloaded: number,
    timeRemaining: number,
    paused: boolean
) => {
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    if (info) {
        info.progress = progress;
        info.speed = speed;
        info.peers = peers;
        info.downloaded = downloaded;
        info.timeRemaining = timeRemaining;
        info.paused = paused;
        info.timestamp = Date.now();
        
        // If progress reaches 100% (1.0), mark as completed
        if (progress >= 1.0) {
            info.isCompleted = true;
        }
        
        localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
    }
};

export const updatePlaybackPosition = (hash: string, position: number) => {
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    if (info) {
        info.lastPlayedPosition = position;
        info.lastPlayedTimestamp = Date.now();
        localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
    }
};

export const getPlaybackPosition = (hash: string): number | null => {
    const cache = getDownloadsCache();
    const info = cache[hash.toLowerCase()];
    // Return position if it exists and is recent (within 30 days)
    if (info?.lastPlayedPosition !== undefined && info.lastPlayedTimestamp) {
        const daysSincePlayback = (Date.now() - info.lastPlayedTimestamp) / (1000 * 60 * 60 * 24);
        if (daysSincePlayback < 30) {
            // Return position a few seconds before to account for context
            return Math.max(0, info.lastPlayedPosition - 5);
        }
    }
    return null;
};

export const removeDownloadInfo = (hash: string) => {
    const cache = getDownloadsCache();
    delete cache[hash.toLowerCase()];
    localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
};

/**
 * Forgets the downloads whose files were deleted outside the app: none of the video files found in
 * the downloads folder is in their folder (or, for a single-file torrent, is their file). Only
 * downloads that had files: finished, or with something downloaded, or with a known folder. One
 * that never got that far has nothing on disk to find, and stays (it can be tried again).
 * @param files The video files in the downloads folder, read just now
 * @param keepHashes Downloads the backend has loaded: they're still going
 * @returns The hashes forgotten
 */
export const forgetDownloadsMissingFromDisk = (
    files: Array<{ path: string }>,
    keepHashes: Set<string>
): string[] => {
    const cache = getDownloadsCache();
    const onDisk = files.map((file) => file.path.split(/[/\\]/).filter(Boolean));
    const forgotten: string[] = [];

    for (const [key, info] of Object.entries(cache)) {
        if (keepHashes.has(key) || (info.hash && keepHashes.has(info.hash.toLowerCase()))) continue;
        const hadFiles = info.isCompleted || !!info.name || (info.progress ?? 0) > 0;
        if (!hadFiles) continue;

        const isOnDisk = onDisk.some((parts) => (
            parts.slice(0, -1).some((folder) => cacheEntryMatchesFolder(info, folder))
            || (!!info.name && parts[parts.length - 1] === info.name)
        ));
        if (isOnDisk) continue;

        delete cache[key];
        forgotten.push(key);
    }

    if (forgotten.length > 0) localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
    return forgotten;
};

export const getDownloadInfoByPath =(filePath: string, downloadsDir: string): CachedDownloadInfo | null => {
    const cache = getDownloadsCache();
    // Find download info by matching file path patterns
    // This is a simple implementation - you might need to refine based on your file naming conventions
    for (const info of Object.values(cache)) {
        // Check if the file path contains the download folder name
        const folderName = filePath.split(/[/\\]/)[0];
        // Try to match by folder name or title
        if (filePath.includes(info.title) || folderName === info.title) {
            return info;
        }
    }
    return null;
};

/**
 * Validates and updates the downloads cache based on backend data
 * This should be called after fetching downloads from the backend
 * to sync cache completion status with actual backend state
 * @returns true if the cache was updated, false otherwise
 */
export const validateDownloadsCache = (
    backendDownloads: Array<{ hash: string; done: boolean; progress: number; paused: boolean }>,
    downloadedFiles?: Array<{ path: string; size: number }>
): boolean => {
    const cache = getDownloadsCache();
    let cacheUpdated = false;

    // Update cache based on backend download data
    backendDownloads.forEach((backendDownload) => {
        const hashLower = backendDownload.hash.toLowerCase();
        const cachedInfo = cache[hashLower];

        if (cachedInfo) {
            // Update completion status if backend says it's done
            if (backendDownload.done && !cachedInfo.isCompleted) {
                cachedInfo.isCompleted = true;
                cachedInfo.progress = 1.0;
                cachedInfo.paused = true; // Completed downloads are paused
                cacheUpdated = true;
            }

            // Update progress and paused state from backend
            if (backendDownload.progress !== undefined) {
                cachedInfo.progress = backendDownload.progress;
                // If progress is 100%, mark as completed
                if (backendDownload.progress >= 1.0 && !cachedInfo.isCompleted) {
                    cachedInfo.isCompleted = true;
                    cacheUpdated = true;
                }
            }

            if (backendDownload.paused !== undefined) {
                cachedInfo.paused = backendDownload.paused;
            }

            cachedInfo.timestamp = Date.now();
        }
    });

    // Validate file-only downloads by checking if files exist and match expected size
    if (downloadedFiles) {
        Object.values(cache).forEach((cachedInfo) => {
            // Skip if already completed or if we have backend data for it
            if (cachedInfo.isCompleted || backendDownloads.some(d => d.hash.toLowerCase() === cachedInfo.hash.toLowerCase())) {
                return;
            }

            // Try to find matching files on disk
            const matchingFiles = downloadedFiles.filter(file => {
                const folders = file.path.split(/[/\\]/).filter(Boolean).slice(0, -1);
                return folders.some((folder) => cacheEntryMatchesFolder(cachedInfo, folder));
            });

            if (matchingFiles.length > 0) {
                // Find the largest file (main video file)
                const mainFile = matchingFiles.reduce((prev, current) => 
                    current.size > prev.size ? current : prev
                );

                // If file size matches or exceeds expected size, mark as completed
                if (cachedInfo.sizeBytes && mainFile.size >= cachedInfo.sizeBytes) {
                    if (!cachedInfo.isCompleted) {
                        cachedInfo.isCompleted = true;
                        cachedInfo.progress = 1.0;
                        cacheUpdated = true;
                    }
                } else if (cachedInfo.sizeBytes) {
                    // Update progress based on file size
                    const progress = mainFile.size / cachedInfo.sizeBytes;
                    cachedInfo.progress = progress;
                    cacheUpdated = true;
                }
            }
        });
    }

    if (cacheUpdated) {
        localStorage.setItem(DOWNLOADS_CACHE_KEY, JSON.stringify(cache));
    }

    return cacheUpdated;
};

