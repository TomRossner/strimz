import { Request, Response } from "express";
import { yts } from "../yts/yts.js";
import { TMDB_BASE, TMDB_READ_ACCESS_TOKEN } from "../utils/constants.js";
import { findYtsMovieByImdb, mapWithConcurrency, tmdbGet } from "./movies.controller.js";

type ListedMovie = Record<string, unknown> & { id?: number | string };

/** How many suggestions a movie gets at most */
const SUGGESTIONS_LIMIT = 12;
/** TMDB recommendations looked up in the catalogue: the best ranked ones, enough to fill the list */
const RECOMMENDATIONS_TO_CHECK = 16;
const LOOKUP_CONCURRENCY = 6;
const CACHE_MS = 6 * 60 * 60 * 1000;

const cache = new Map<string, { at: number; movies: ListedMovie[] }>();

type TmdbListResponse = { results?: { id: number; title?: string; vote_count?: number }[] };

/** Adds movies that aren't in the list yet (nor the movie itself), up to the limit */
const collect = (list: ListedMovie[], seen: Set<string>, movies: ListedMovie[]) => {
    for (const movie of movies) {
        if (list.length >= SUGGESTIONS_LIMIT) return;
        const id = movie?.id != null ? String(movie.id) : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        list.push(movie);
    }
};

/**
 * TMDB's recommendations for a movie (more like it: same series, director, audience), only those
 * in the catalogue with torrents, in TMDB's order. Similar movies when it has few recommendations.
 */
const tmdbSuggestions = async (movieId: string): Promise<ListedMovie[]> => {
    const details = await yts.getMovie({ movieId, withImages: false, withCast: false });
    const imdbCode = details?.data?.movie?.imdb_code;
    if (typeof imdbCode !== 'string' || !/^tt\d+$/.test(imdbCode)) return [];

    const { data: found } = await tmdbGet<{ movie_results?: { id: number }[] }>(`/find/${imdbCode}`, { external_source: 'imdb_id' });
    const tmdbId = found.movie_results?.[0]?.id;
    if (!tmdbId) return [];

    const { data: recommended } = await tmdbGet<TmdbListResponse>(`/movie/${tmdbId}/recommendations`, { language: 'en-US', page: 1 });
    let candidates = recommended.results ?? [];
    if (candidates.length < RECOMMENDATIONS_TO_CHECK / 2) {
        const { data: similar } = await tmdbGet<TmdbListResponse>(`/movie/${tmdbId}/similar`, { language: 'en-US', page: 1 });
        const known = new Set(candidates.map((movie) => movie.id));
        candidates = [...candidates, ...(similar.results ?? []).filter((movie) => !known.has(movie.id))];
    }

    // TMDB's own order puts obscure films first (Fight Club: "Stuart: A Life Backwards" before
    // "Trainspotting"): the best known first, they are the likelier picks and in the catalogue
    candidates = [...candidates].sort((a, b) => (b.vote_count ?? 0) - (a.vote_count ?? 0));

    const matched = await mapWithConcurrency(candidates.slice(0, RECOMMENDATIONS_TO_CHECK), LOOKUP_CONCURRENCY, async (movie) => {
        try {
            const { data: ids } = await tmdbGet<{ imdb_id?: string | null }>(`/movie/${movie.id}/external_ids`);
            if (!ids.imdb_id?.startsWith('tt')) return null;
            return (await findYtsMovieByImdb(ids.imdb_id)) as ListedMovie | null;
        } catch {
            return null;
        }
    });
    return matched.filter((movie): movie is ListedMovie => !!movie);
};

/** The suggestions of the suggestions: more of the catalogue's own, a step further from the movie */
const secondLevelSuggestions = async (movies: ListedMovie[]): Promise<ListedMovie[]> => {
    const lists = await Promise.all(movies.map(async (movie) => {
        try {
            const response = await yts.getMovieSuggestions(String(movie.id));
            return (response?.data?.movies ?? []) as ListedMovie[];
        } catch {
            return [];
        }
    }));
    return lists.flat();
};

/**
 * GET /api/suggestions/:movieId
 * Up to 12 movies like this one, all in the catalogue: the catalogue's own 4 suggestions first,
 * then TMDB's recommendations, then the suggestions of the suggestions. Same answer shape as the
 * catalogue's ({ status, data: { movie_count, movies } }).
 */
export const getMovieSuggestions = async (req: Request, res: Response): Promise<void | Response<any, Record<string, any>>> => {
    try {
        const { movieId } = req.params;

        if (!movieId) {
            return res.status(400).send({ error: 'movie_id is required' });
        }

        const cached = cache.get(movieId);
        if (cached && Date.now() - cached.at < CACHE_MS) {
            return res.status(200).json({ status: 'ok', data: { movie_count: cached.movies.length, movies: cached.movies } });
        }

        const response = await yts.getMovieSuggestions(movieId);

        if (response.status === 'error') {
            console.error('YTS API error:', response.status_message);
            return res.status(400).send({ error: response.status_message || 'Failed to fetch suggestions' });
        }

        const base = (response?.data?.movies ?? []) as ListedMovie[];
        const movies: ListedMovie[] = [];
        const seen = new Set<string>([String(movieId)]);
        collect(movies, seen, base);

        // The extra ones are a bonus: if a lookup fails, the catalogue's own still answer
        let complete = true;
        if (movies.length < SUGGESTIONS_LIMIT && TMDB_BASE && TMDB_READ_ACCESS_TOKEN) {
            try {
                collect(movies, seen, await tmdbSuggestions(movieId));
            } catch (error) {
                complete = false;
                console.error('TMDB suggestions failed:', error instanceof Error ? error.message : error);
            }
        }
        if (movies.length < SUGGESTIONS_LIMIT && base.length) {
            collect(movies, seen, await secondLevelSuggestions(base));
        }

        // Not remembered when TMDB failed: it may just be unreachable for now
        if (complete) cache.set(movieId, { at: Date.now(), movies });

        return res.status(200).json({ ...response, data: { ...response.data, movie_count: movies.length, movies } });
    } catch (error) {
        console.error('Error fetching movie suggestions:', error);
        if ((error as Error).message) {
            return res.status(400).send({ error: (error as Error).message });
        }

        return res.status(400).send({ error: 'Failed to fetch movie suggestions' });
    }
}
