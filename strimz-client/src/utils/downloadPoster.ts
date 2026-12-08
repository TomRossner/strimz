import axios from 'axios';
import { API_URL } from '@/utils/constants';
import { getLibrarySnapshot } from '@/services/library';

// Accents, "&" and apostrophes as the catalogue and release names differ on them:
// "Schindlers List" is "Schindler's List", "Asterix & Obelix" is "Astérix and Obélix"
const normalize = (value: string) => value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2019\u2018`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// Where a release name stops being the title: quality, source, codec, language, edition...
const RELEASE_TAG = /\b(?:2160p|1080p|720p|576p|480p|4k|uhd|hdr\d*|dv|blu-?ray|bdrip|brrip|bd|web-?dl|web-?rip|web|hdrip|hdtv|dvd-?rip|dvd|dvdscr|hdcam|cam|ts|x264|x265|h\.?264|h\.?265|hevc|avc|xvid|divx|10bit|aac\d*|ac3|dts(?:-hd)?|ddp?\d?|truehd|atmos|5\.1|7\.1|french|truefrench|vff|vfq|vfi|vostfr|vo|multi|subbed|dubbed|ita|eng|spa|ger|german|extended|unrated|remastered|directors? cut|imax|proper|repack|limited|internal|complete)\b/i;

/**
 * The movie's title and year in a release name, e.g.
 * "Fight Club (1999) [1080p] [YTS.MX]", "A.Minecraft.Movie.2025.1080p.WEBRip.x264" or
 * "[ Torrent911 im ] Neuilly sa mère FRENCH BluRay 1080p x264 DTS 2009 - FHD".
 */
export const releaseTitle = (name: string): { title: string; year?: number } => {
    let base = name.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[._]+/g, ' ').trim();
    // Site and group tags in front: "[ Torrent911 im ]", "(Some.Site)", "www.site.org -"
    base = base.replace(/^(?:\s*(?:\[[^\]]*\]|\([^)]*\)|\{[^}]*\}|www\s\S+\s\S+\s*-?))+\s*/i, '').trim() || base;

    // The year: in brackets first; else a bare one that isn't the start of the name ("1917", "2012")
    const bracketed = base.match(/^(.*?)\s*[[(]((?:19|20)\d{2})[)\]]/);
    let titlePart = base;
    let year: number | undefined;
    if (bracketed && bracketed[1].trim()) {
        titlePart = bracketed[1];
        year = Number(bracketed[2]);
    } else {
        const bare = [...base.matchAll(/(?:^|\s)((?:19|20)\d{2})(?=\s|$)/g)].filter((match) => (match.index ?? 0) > 0);
        // The first year after the title, before the release tags (a title can contain one: "Blade Runner 2049 2017")
        const tagIndex = base.search(RELEASE_TAG);
        const candidates = bare.filter((match) => tagIndex < 0 || (match.index ?? 0) <= tagIndex);
        const chosen = candidates[candidates.length - 1] ?? bare[0];
        if (chosen) {
            year = Number(chosen[1]);
            titlePart = base.slice(0, chosen.index);
        }
    }

    // Anything left after the title: "Neuilly sa mère FRENCH BluRay..." -> "Neuilly sa mère"
    const tag = titlePart.search(RELEASE_TAG);
    if (tag > 0) titlePart = titlePart.slice(0, tag);
    titlePart = titlePart.split('[')[0];

    const title = titlePart.replace(/\s+/g, ' ').replace(/[\s\-–:|]+$/, '').trim() || base.split('[')[0].trim() || base;
    return { title, year };
};

const coverFromMovie = (movie: Record<string, unknown>) => {
    const cover = movie.large_cover_image || movie.medium_cover_image || movie.small_cover_image;
    return typeof cover === 'string' ? cover : '';
};

const historyPoster = (title: string) => {
    const wanted = normalize(title);
    if (!wanted) return '';
    const match = getLibrarySnapshot().history.find((item) => {
        if (!item.poster) return false;
        const name = normalize(item.title);
        return name === wanted || name.startsWith(`${wanted} `);
    });
    return match?.poster || '';
};

/** A 404: the server answered that it doesn't know the movie (unlike the server not answering) */
const isNotFound = (error: unknown) => axios.isAxiosError(error) && error.response?.status === 404;

type LookupOptions = {
    /** The server couldn't be asked (not up yet, offline...): throw instead of saying "none" */
    strict?: boolean;
};

export const matchRelease = async (releaseName: string, { strict = false }: LookupOptions = {}): Promise<{ title: string; year?: number; poster: string } | null> => {
    const { title, year } = releaseTitle(releaseName);
    if (!title || title.length < 2) return null;

    try {
        const response = await axios.get(`${API_URL}/movies`, {
            params: {
                query_term: title,
                limit: 8,
                page: 1,
                quality: 'All',
                minimum_rating: 0,
            },
        });
        const movies = (response.data?.data?.movies || response.data?.movies || []) as Record<string, unknown>[];
        const wanted = normalize(title);
        const match = movies.find((movie) => {
            const name = normalize(String(movie.title || ''));
            const movieYear = Number(movie.year);
            const titleMatches = name === wanted;
            const yearMatches = !year || movieYear === year;
            return titleMatches && yearMatches && Boolean(coverFromMovie(movie));
        });
        if (!match) return null;
        const matchedYear = Number(match.year);
        return {
            title: String(match.title || title),
            year: Number.isFinite(matchedYear) ? matchedYear : year,
            poster: coverFromMovie(match),
        };
    } catch (error) {
        if (strict && !isNotFound(error)) throw error;
        console.error(error);
        return null;
    }
};

/** A poster from TMDB (through the server), by IMDb code or by title and year. '' if none. */
const tmdbPoster = async (params: { imdb?: string; title?: string; year?: number }, { strict = false }: LookupOptions = {}) => {
    try {
        const { data } = await axios.get<{ poster?: string }>(`${API_URL}/movies/poster`, { params });
        return data?.poster || '';
    } catch (error) {
        // 404: TMDB doesn't know it. Anything else: try again another time.
        if (strict && !isNotFound(error)) throw error;
        return '';
    }
};

const isImdbCode = (value?: string | null): value is string => !!value && /^tt\d+$/.test(value);

/**
 * Finds a poster for a download or a watched movie that has none. In order: one already shown
 * in the history, TMDB by IMDb code (exact), the YTS catalogue by title and year, then TMDB by
 * title and year (it also knows films YTS doesn't have). With `strict`, a server that couldn't
 * be asked throws, so the caller can try again later rather than take it as "no poster".
 */
export const findPosterForRelease = async (releaseName: string, imdbCode?: string | null, options: LookupOptions = {}): Promise<string> => {
    const { title, year } = releaseTitle(releaseName);
    if (!isImdbCode(imdbCode) && (!title || title.length < 2)) return '';

    const fromHistory = title ? historyPoster(title) : '';
    if (fromHistory) return fromHistory;

    if (isImdbCode(imdbCode)) {
        const byCode = await tmdbPoster({ imdb: imdbCode }, options);
        if (byCode) return byCode;
    }
    if (!title || title.length < 2) return '';

    const match = await matchRelease(releaseName, options);
    if (match?.poster) return match.poster;

    return tmdbPoster({ title, year }, options);
};
