import { API_URL, MOVIES_FETCH_URL } from "../utils/constants";
import axios, { AxiosResponse } from "axios";

//?limit=50&page=1&quality=All&genre=Action&sort_by=download_count&order_by=desc&minimum_rating=0&query_term=marley'
export type TParam = 'limit' | 'page' | 'quality' | 'genre' | 'sort_by' | 'order_by' | 'minimum_rating' | 'query_term';

export type ParamValue = string | string[] | number;

export type Params = {
    [key in TParam]: ParamValue;
}

export type TLimit = number;
export type TPage = number;
export type TQuality = '480p' | '720p' | '1080p' | '1080p.x265' | '2160p' | '3D' | 'All';

export type TSortBy = 'title' |
'year' |
'rating' |
'peers' |
'seeds' |
'download_count' |
'like_count' |
'date_added';

export type TOrderBy = 'asc' | 'desc';

export type TGenre = 'Action' |
    'Adult' |
    'Adventure' |
    'Animation' |
    'Biography' |
    'Comedy' |
    'Crime' |
    'Documentary' |
    'Drama' |
    'Family' |
    'Fantasy' |
    'Film Noir' |
    'Game Show' |
    'History' |
    'Horror' |
    'Musical' |
    'Music' |
    'Mystery' |
    'News' |
    'Reality-TV' |
    'Romance' |
    'Sci-Fi' |
    'Short' |
    'Sport' |
    'Talk-Show' |
    'Thriller' |
    'War' |
    'Western';

export enum GENRES {
    ACTION = 'Action',
    ADULT = 'Adult',
    ADVENTURE = 'Adventure',
    ANIMATION = 'Animation',
    BIOGRAPHY = 'Biography',
    COMEDY = 'Comedy',
    CRIME = 'Crime',
    DOCUMENTARY = 'Documentary',
    DRAMA = 'Drama',
    FAMILY = 'Family',
    FANTASY = 'Fantasy',
    FILM_NOIR = 'Film Noir',
    GAME_SHOW = 'Game Show',
    HISTORY = 'History',
    HORROR = 'Horror',
    MUSICAL = 'Musical',
    MUSIC = 'Music',
    MYSTERY = 'Mystery',
    NEWS = 'News',
    REALITY_TV = 'Reality-TV',
    ROMANCE = 'Romance',
    SCI_FI = 'Sci-Fi',
    SHORT = 'Short',
    SPORT = 'Sport',
    TALK_SHOW = 'Talk Show',
    THRILLER = 'Thriller',
    WAR = 'War',
    WESTERN = 'Western',
}

export enum Qualities {
    'ALL' = 'All',
    '3D' = '3D',
    '480P' = '480p',
    '720P' = '720p',
    '1080P' = '1080p',
    '2160P' = '2160p',
}

export enum OrderBy {
    ASC = 'asc',
    DESC = 'desc',
}

export enum SortBy {
    TITLE = 'title',
    YEAR = 'year',
    RATING = 'rating',
    PEERS = 'peers',
    SEEDS = 'seeds',
    DOWNLOAD_COUNT = 'download_count',
    LIKE_COUNT = 'like_count',
    DATE_ADDED = 'date_added',
}

export const searchMovies = async (query: string, params?: Params): Promise<AxiosResponse> => {
    return await axios.get(MOVIES_FETCH_URL, {
        params: {
            ...params,
            query_term: query,
            languages: ['en', 'fr', 'he']
        },
    });
}

export const pauseDownload = async (hash: string) => {
    return await axios.post(`${API_URL}/stream/pause/${hash}`);
}

export type SavedMovieLookup = string | { id: string; imdb_code?: string };

export const getMoviesByIds = async (ids: SavedMovieLookup[]) => {
    return await axios.post(`${MOVIES_FETCH_URL}`, {ids});
}

/** Movies trending this week that can be streamed */
export const getTrendingMovies = async () => {
    return await axios.get<{ movies: Record<string, unknown>[] }>(`${MOVIES_FETCH_URL}/trending`);
}

export const getMoviesInTheatres = async () => {
    return await axios.get<{ movies: Record<string, unknown>[] }>(`${MOVIES_FETCH_URL}/in-theatres`);
}

export type MovieMetadataResponse = { runtime?: number; rating?: number; summary?: string; yt_trailer_code?: string; genres?: string[] };

export const getMovieMetadata = async (imdbCode: string): Promise<MovieMetadataResponse> => {
    const { data } = await axios.get<MovieMetadataResponse>(`${MOVIES_FETCH_URL}/metadata/${imdbCode}`);
    return data;
};

export type CastMember = { name: string; character_name?: string; profile_path?: string };
export type DirectorMember = { name: string; profile_path?: string };
export type WriterMember = { name: string; profile_path?: string };
export type CreditsResponse = { cast: CastMember[]; directors: DirectorMember[]; writers: WriterMember[] };

export const getMovieCast = async (imdbCode: string): Promise<CreditsResponse> => {
    const { data } = await axios.get<CreditsResponse>(`${MOVIES_FETCH_URL}/credits/${imdbCode}`);
    return data;
};

type TorrentDataOptions = {
    /** With requestId, the server sends this socket 'magnetStatus' progress events */
    sid?: string;
    requestId?: string;
    /** Aborting stops the lookup on the server too */
    signal?: AbortSignal;
    timeout?: number;
};

export const getTorrentData = async (torrentFilePath: string, dir: string, options: TorrentDataOptions = {}) => {
    const { sid, requestId, signal, timeout } = options;
    return await axios.post<{ hash: string; title: string; imdbCode?: string }>(
        `${API_URL}/stream/get-torrent-data`,
        { torrentFilePath, dir, sid, requestId },
        { signal, timeout }
    );
}

type AddNewTorrentProps = {
    slug: string;
    hash: string;
    title: string;
    dir: string;
    sid: string;
}

export const addNewTorrent = async ({slug, hash, title, dir, sid}: AddNewTorrentProps) => {
    return await axios.get(`${API_URL}/torrents/${slug}`, {
        params: {
            hash,
            title,
            dir,
            sid,
        }
    });
}

export const restoreTorrent = async ({slug, hash, title, dir, sid}: AddNewTorrentProps) => {
    return await axios.post(`${API_URL}/stream/restore`, {
        hash,
        slug,
        title,
        dir,
        sid,
    });
}

export const playTorrent = async (hash: string) => {
    return await axios.post(`${API_URL}/stream/play/${hash}`);
}

export const resumeDownload = async (hash: string) => {
    return await axios.post(`${API_URL}/stream/play/${hash}`);
}

export const stopSeeding = async (hash: string) => {
    return await axios.post(`${API_URL}/stream/stop-seed/${hash}`);
}

/** Without dir, only stops the torrent (one still looking for peers has no folder yet) */
export const deleteDownload = async (hash: string, dir?: string) => {
    return await axios.delete(`${API_URL}/stream/delete/${hash}`, {
        params: dir ? { dir } : {},
    });
}