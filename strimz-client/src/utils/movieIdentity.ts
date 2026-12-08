import axios from 'axios';
import { API_URL } from './constants';
import { releaseTitle } from './downloadPoster';

/** Which movie something is: enough to find and name its subtitles */
export type MovieIdentity = { imdbCode: string; title: string; year?: number };

const lookups = new Map<string, Promise<MovieIdentity | null>>();

/**
 * Identifies the movie in a release name ("[ Torrent911 ] Neuilly sa mère FRENCH ... 2009") from
 * TMDB, through the server: its IMDb code, title and year. For movies that aren't in the catalogue
 * (from a magnet link or a file). null if TMDB doesn't know it.
 */
export const identifyRelease = (releaseName: string): Promise<MovieIdentity | null> => {
    const { title, year } = releaseTitle(releaseName);
    if (!title || title.length < 2) return Promise.resolve(null);

    const key = `${title.toLowerCase()}|${year ?? ''}`;
    const cached = lookups.get(key);
    if (cached) return cached;

    const lookup = axios.get<MovieIdentity>(`${API_URL}/movies/identify`, { params: { title, year } })
        .then(({ data }) => (data?.imdbCode ? { imdbCode: data.imdbCode, title: data.title || title, year: data.year } : null))
        .catch((error) => {
            // Not found is an answer; anything else (offline, TMDB down) is asked again next time
            if (!axios.isAxiosError(error) || error.response?.status !== 404) lookups.delete(key);
            return null;
        });
    lookups.set(key, lookup);
    return lookup;
};
