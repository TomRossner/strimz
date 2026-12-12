import { Movie } from '@/components/MovieCard';
import { getMoviesByIds } from '@/services/movies';

const titleFromReleaseName = (name: string) => {
    const base = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ').trim();
    const yearMatch = base.match(/^(.*?)\s*[\[(]((?:19|20)\d{2})[)\]]/);
    return (yearMatch?.[1] || base.split('[')[0] || base).replace(/\s+/g, ' ').trim();
};

/** The subtitles that were on when the movie was last watched, restored when resuming it */
export type WatchedSubtitle = {
    /** Where the file was when it was used */
    path: string;
    /** Looked up by this name in the subtitles folder */
    fileName: string;
    lang?: string | null;
    /** OpenSubtitles file ID; empty for a file chosen from the computer */
    fileId?: string | null;
    delay?: number;
    /** Speed correction (see the subtitle rate in the movies store); 1 when missing */
    rate?: number;
};

export type WatchHistoryItem = {
    key: string;
    title: string;
    poster: string;
    year?: number;
    slug?: string;
    hash?: string;
    position: number;
    duration: number;
    watched: boolean;
    updatedAt: number;
    kind: 'movie' | 'episode';
    movie?: Movie | null;
    fileName?: string;
    /** null: watched without subtitles (or they were removed) */
    subtitle?: WatchedSubtitle | null;
};

export type CustomList = {
    id: string;
    name: string;
    createdAt: number;
    movies: Movie[];
};

const HISTORY_KEY = 'watch_history';
const LISTS_KEY = 'custom_lists';
const RECENT_SEARCHES_KEY = 'recent_searches';

type LibrarySnapshot = {
    history: WatchHistoryItem[];
    lists: CustomList[];
    recentSearches: string[];
};

const listeners = new Set<() => void>();

const readJson = <T>(key: string, fallback: T): T => {
    try {
        const raw = localStorage.getItem(key);
        if (!raw) return fallback;
        return JSON.parse(raw) as T;
    } catch {
        return fallback;
    }
};

const normalizePath = (path?: string) => (path || '').replace(/[\\/]+/g, '/').trim().toLowerCase();
const normalizeTitle = (title?: string) => (title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const hashOf = (item: Pick<WatchHistoryItem, 'hash'>) => (item.hash || '').trim().toLowerCase();
const movieIdOf = (item: Pick<WatchHistoryItem, 'movie'>) => item.movie?.imdb_code || (item.movie?.id ? String(item.movie.id) : '');

/**
 * Whether two history entries are the same movie watched through different routes. The same
 * movie used to get several entries because the key depends on how it was played (streamed:
 * torrent hash, played from disk: file path). Episodes are never merged: the episodes of a
 * season pack share one torrent hash.
 */
const isSameMovie = (a: WatchHistoryItem, b: WatchHistoryItem) => {
    if (a.kind !== 'movie' || b.kind !== 'movie') return false;

    const hashA = hashOf(a);
    const hashB = hashOf(b);
    if (hashA && hashA === hashB) return true;

    const fileA = normalizePath(a.fileName);
    if (fileA && fileA === normalizePath(b.fileName)) return true;

    const idA = movieIdOf(a);
    if (idA && idA === movieIdOf(b)) return true;

    const titleA = normalizeTitle(a.title);
    return !!titleA && !!a.year && a.year === b.year && titleA === normalizeTitle(b.title);
};

/** Fills what `base` is missing from `alias` (another entry of the same movie). `base` wins. */
const fillFromAlias = (base: WatchHistoryItem, alias: WatchHistoryItem): WatchHistoryItem => {
    // The hash and the file go together: don't pair a file with another torrent's hash
    const compatibleSource = !hashOf(base) || !hashOf(alias) || hashOf(base) === hashOf(alias);
    return {
        ...base,
        poster: base.poster || alias.poster || '',
        slug: base.slug || alias.slug,
        movie: base.movie ?? alias.movie,
        year: base.year || alias.year,
        duration: base.duration > 0 ? base.duration : (alias.duration || 0),
        hash: base.hash || (compatibleSource ? alias.hash : undefined),
        fileName: base.fileName || (compatibleSource ? alias.fileName : undefined),
        subtitle: base.subtitle !== undefined ? base.subtitle : alias.subtitle,
    };
};

/** Merges duplicate entries of the same movie, keeping the most recent one (list is newest first). */
const dedupeHistory = (history: WatchHistoryItem[]) => {
    const result: WatchHistoryItem[] = [];
    for (const entry of history) {
        const index = result.findIndex((kept) => isSameMovie(kept, entry));
        if (index === -1) result.push(entry);
        else result[index] = fillFromAlias(result[index], entry);
    }
    return result;
};

const storedHistory = readJson<WatchHistoryItem[]>(HISTORY_KEY, []);
const initialHistory = Array.isArray(storedHistory) ? dedupeHistory(storedHistory) : [];
// Clean up duplicates saved before entries were merged
if (Array.isArray(storedHistory) && initialHistory.length !== storedHistory.length) {
    try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(initialHistory));
    } catch {
        // Storage unavailable: the cleaned list is still used for this session
    }
}

let snapshot: LibrarySnapshot = {
    history: initialHistory,
    lists: readJson<CustomList[]>(LISTS_KEY, []),
    recentSearches: readJson<string[]>(RECENT_SEARCHES_KEY, []),
};

const persist = () => {
    localStorage.setItem(HISTORY_KEY, JSON.stringify(snapshot.history));
    localStorage.setItem(LISTS_KEY, JSON.stringify(snapshot.lists));
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(snapshot.recentSearches));
    listeners.forEach((listener) => listener());
};

export const subscribeLibrary = (listener: () => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};

export const getLibrarySnapshot = () => snapshot;

export const isMostlyWatched = (item: { position: number; duration: number; watched?: boolean }) => {
    if (item.watched) return true;
    if (!Number.isFinite(item.duration) || item.duration < 60 || item.position <= 0) return false;
    const remaining = item.duration - item.position;
    return item.position / item.duration >= 0.9 || remaining <= 180;
};

export const recordWatchProgress = (item: Omit<WatchHistoryItem, 'updatedAt' | 'watched'> & { watched?: boolean }) => {
    const previous = snapshot.history.find((entry) => entry.key === item.key);
    const duration = Number.isFinite(item.duration) && item.duration > 0
        ? item.duration
        : (previous?.duration || 0);
    const next: WatchHistoryItem = {
        ...previous,
        ...item,
        poster: item.poster || previous?.poster || '',
        fileName: item.fileName || previous?.fileName,
        // Left out (undefined) keeps the saved subtitles; null clears them
        subtitle: item.subtitle !== undefined ? item.subtitle : previous?.subtitle,
        hash: item.hash || previous?.hash,
        slug: item.slug || previous?.slug,
        movie: item.movie ?? previous?.movie,
        year: item.year || previous?.year,
        duration,
        watched: item.watched ?? previous?.watched ?? false,
        updatedAt: Date.now(),
    };
    // Other entries of this movie (e.g. streamed before, now played from disk) are merged into
    // this one, so the movie appears once in Continue watching / History
    const aliases = snapshot.history.filter((entry) => entry.key !== item.key && isSameMovie(next, entry));
    const merged = aliases.reduce(fillFromAlias, next);
    const without = snapshot.history.filter((entry) => entry.key !== item.key && !aliases.includes(entry));
    snapshot = {
        ...snapshot,
        history: [merged, ...without].slice(0, 200),
    };
    persist();
};

/**
 * The history entry of what is playing: by its key, else by torrent hash or file path, since the
 * same movie can be saved under another key (streamed before, now played from disk).
 */
export const findHistoryEntry = ({ key, hash, fileName }: { key?: string; hash?: string | null; fileName?: string }) => {
    const history = snapshot.history;
    const byKey = key ? history.find((entry) => entry.key === key) : undefined;
    if (byKey) return byKey;
    const hashLower = hash?.trim().toLowerCase();
    if (hashLower) {
        const byHash = history.find((entry) => entry.kind === 'movie' && hashOf(entry) === hashLower);
        if (byHash) return byHash;
    }
    const file = normalizePath(fileName);
    return file ? history.find((entry) => normalizePath(entry.fileName) === file) : undefined;
};

export const markWatched = (key: string) => {
    snapshot = {
        ...snapshot,
        history: snapshot.history.map((entry) => (
            entry.key === key ? { ...entry, watched: true, updatedAt: Date.now() } : entry
        )),
    };
    persist();
};

export const removeHistoryItem = (key: string) => {
    snapshot = {
        ...snapshot,
        history: snapshot.history.filter((entry) => entry.key !== key),
    };
    persist();
};

export const removeHistoryForDownload = ({ hash, titles = [] }: { hash?: string; titles?: string[] }) => {
    const hashLower = hash?.trim().toLowerCase();
    const titleSet = new Set<string>();
    if (!hashLower) {
        titles.forEach((name) => {
            const trimmed = name.trim().toLowerCase();
            if (trimmed.length > 1) titleSet.add(trimmed);
            const parsed = titleFromReleaseName(name).trim().toLowerCase();
            if (parsed.length > 1) titleSet.add(parsed);
        });
    }

    const next = snapshot.history.filter((entry) => {
        if (hashLower && (entry.hash?.toLowerCase() === hashLower || entry.key.toLowerCase() === hashLower)) {
            return false;
        }
        if (titleSet.size > 0 && titleSet.has(entry.title.trim().toLowerCase())) {
            return false;
        }
        return true;
    });
    if (next.length === snapshot.history.length) return;
    snapshot = { ...snapshot, history: next };
    persist();
};

// The video files the backend lists in the downloads folder (see getDownloadedFiles)
const LISTED_VIDEO_EXTENSIONS = ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v'];

/**
 * Forgets what was watched from downloads deleted outside the app: the downloads forgotten (by
 * hash), and the movies played from a file in the downloads folder that is no longer there. Files
 * played from anywhere else are left alone.
 * @param downloadsDir The downloads folder that was read
 * @param existingFiles The video files in it, relative to it, read just now
 * @param hashes The downloads forgotten
 */
export const removeHistoryForDeletedDownloads = (downloadsDir: string, existingFiles: string[], hashes: string[]) => {
    const dir = normalizePath(downloadsDir).replace(/\/$/, '');
    if (!dir) return;
    const existing = new Set(existingFiles.map(normalizePath));
    const forgotten = new Set(hashes.map((hash) => hash.toLowerCase()));

    const next = snapshot.history.filter((entry) => {
        if (entry.hash && forgotten.has(entry.hash.toLowerCase())) return false;
        if (forgotten.has(entry.key.toLowerCase())) return false;
        if (!entry.fileName) return true;
        const filePath = normalizePath(entry.fileName);
        if (!filePath.startsWith(`${dir}/`)) return true;
        // A kind of file the downloads folder isn't searched for: it can't tell
        if (!LISTED_VIDEO_EXTENSIONS.some((extension) => filePath.endsWith(extension))) return true;
        return existing.has(filePath.slice(dir.length + 1));
    });
    if (next.length === snapshot.history.length) return;
    snapshot = { ...snapshot, history: next };
    persist();
};

/** Forgets a subtitle file that was deleted: what was watched with it resumes without subtitles */
export const forgetSubtitleFile = (fileName: string) => {
    const name = fileName.toLowerCase();
    const baseName = (filePath: string) => filePath.split(/[/\\]/).pop()?.toLowerCase() || '';
    let changed = false;
    const history = snapshot.history.map((entry) => {
        const subtitle = entry.subtitle;
        if (!subtitle || (subtitle.fileName?.toLowerCase() !== name && baseName(subtitle.path || '') !== name)) return entry;
        changed = true;
        return { ...entry, subtitle: null };
    });
    if (!changed) return;
    snapshot = { ...snapshot, history };
    persist();
};

export const clearHistory = () => {
    snapshot = { ...snapshot, history: [] };
    persist();
};

export const createCustomList = (name: string): CustomList => {
    const list: CustomList = {
        id: `${Date.now()}`,
        name: name.trim(),
        createdAt: Date.now(),
        movies: [],
    };
    snapshot = { ...snapshot, lists: [list, ...snapshot.lists] };
    persist();
    return list;
};

export const renameCustomList = (id: string, name: string) => {
    snapshot = {
        ...snapshot,
        lists: snapshot.lists.map((list) => list.id === id ? { ...list, name: name.trim() } : list),
    };
    persist();
};

export const deleteCustomList = (id: string) => {
    snapshot = {
        ...snapshot,
        lists: snapshot.lists.filter((list) => list.id !== id),
    };
    persist();
};

export const addMovieToList = (listId: string, movie: Movie) => {
    snapshot = {
        ...snapshot,
        lists: snapshot.lists.map((list) => {
            if (list.id !== listId) return list;
            if (list.movies.some((entry) => entry.id === movie.id)) return list;
            return { ...list, movies: [movie, ...list.movies] };
        }),
    };
    persist();
};

/**
 * List entries are full movie snapshots, so a title added while it was only in theatres
 * (no torrents, TMDB id) would stay unstreamable forever. Look those up again by IMDb code
 * and swap in the streamable release once one exists.
 */
export const refreshUnstreamableListMovies = async () => {
    const pending = new Map<string, Movie>();
    for (const list of snapshot.lists) {
        for (const movie of list.movies) {
            const streamable = Array.isArray(movie.torrents) && movie.torrents.length > 0;
            if (!streamable && movie.imdb_code) pending.set(String(movie.id), movie);
        }
    }
    if (!pending.size) return;

    let found: Record<string, unknown>[] = [];
    try {
        const response = await getMoviesByIds(
            Array.from(pending.values()).map((movie) => ({ id: String(movie.id), imdb_code: movie.imdb_code }))
        );
        found = (response.data?.movies ?? []) as Record<string, unknown>[];
    } catch (error) {
        console.error(error);
        return;
    }

    const replacements = new Map<string, Movie>();
    for (const raw of found) {
        const savedId = String(raw.saved_id ?? '');
        const previous = pending.get(savedId);
        const torrents = Array.isArray(raw.torrents) ? raw.torrents as object[] : [];
        if (!previous || !torrents.length || raw.imdb_code !== previous.imdb_code) continue;
        const movie = { ...previous, ...raw, id: String(raw.id), torrents } as Movie & Record<string, unknown>;
        delete movie.saved_id;
        delete movie.in_theatres;
        replacements.set(savedId, movie);
    }
    if (!replacements.size) return;

    snapshot = {
        ...snapshot,
        lists: snapshot.lists.map((list) => {
            const seen = new Set<string>();
            const movies = list.movies
                .map((movie) => replacements.get(String(movie.id)) ?? movie)
                .filter((movie) => {
                    const key = String(movie.id);
                    if (seen.has(key)) return false;
                    seen.add(key);
                    return true;
                });
            return { ...list, movies };
        }),
    };
    persist();
};

export const removeMovieFromList = (listId: string, movieId: string) => {
    snapshot = {
        ...snapshot,
        lists: snapshot.lists.map((list) => (
            list.id === listId
                ? { ...list, movies: list.movies.filter((movie) => String(movie.id) !== String(movieId)) }
                : list
        )),
    };
    persist();
};

export const rememberSearch = (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) return;
    const without = snapshot.recentSearches.filter((entry) => entry.toLowerCase() !== trimmed.toLowerCase());
    snapshot = {
        ...snapshot,
        recentSearches: [trimmed, ...without].slice(0, 8),
    };
    persist();
};

export const clearRecentSearches = () => {
    snapshot = { ...snapshot, recentSearches: [] };
    persist();
};
