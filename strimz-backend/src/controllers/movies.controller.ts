import { Request, Response } from "express";
import axios from "axios";
import { Filters, getAllMovies } from "../scraper/scraper.js";
import { FETCH_LIMIT, PAGE_NUMBER } from "../utils/constants.js";
import { yts } from "../yts/yts.js";
import { getCorrected } from "../utils/spell.js";
import { AxiosError } from "axios";
import { TMDB_BASE, TMDB_READ_ACCESS_TOKEN } from "../utils/constants.js";

export const getMovieMetadata = async (req: Request, res: Response): Promise<Response | void> => {
    try {
        const { imdbCode } = req.params;
        if (!imdbCode?.startsWith("tt")) {
            return res.status(400).json({ error: "Invalid IMDb code" });
        }

        // Validate environment variables are set
        if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) {
            console.error("TMDB configuration missing:", { 
                hasTmdbBase: !!TMDB_BASE, 
                hasTmdbToken: !!TMDB_READ_ACCESS_TOKEN 
            });
            return res.status(503).json({ 
                error: "TMDB service not configured", 
                runtime: undefined, 
                rating: undefined, 
                summary: undefined, 
                yt_trailer_code: undefined,
                genres: []
            });
        }

        const findOptions = {
            method: 'GET',
            url: `${TMDB_BASE}/find/${imdbCode}?external_source=imdb_id&language=en-US`,
            headers: {
              accept: 'application/json',
              Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN}`
            }
        };

        const findRes = await axios.request<{ movie_results?: { id: number }[] }>(findOptions);
        const movieResults = findRes.data?.movie_results;
        const tmdbId = movieResults?.[0]?.id;
        if (tmdbId == null) {
            return res.status(404).json({ error: "Movie not found on TMDB", runtime: undefined, rating: undefined, summary: undefined, yt_trailer_code: undefined, genres: [] });
        }
        
        const detailsOptions = {
            method: 'GET',
            url: `${TMDB_BASE}/movie/${tmdbId}?language=en-US`,
            headers: {
              accept: 'application/json',
              Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN as string}`
            }
        };

        const [detailsRes, videosRes] = await Promise.all([
            axios.request<{ runtime?: number; vote_average?: number; overview?: string; genres?: { id: number; name: string }[] }>(detailsOptions),
            axios.request<{ results?: { site: string; type: string; key: string }[] }>({
                method: 'GET',
                url: `${TMDB_BASE}/movie/${tmdbId}/videos?language=en-US`,
                headers: {
                    accept: 'application/json',
                    Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN as string}`
                }
            })
        ]);

        const videos = videosRes.data?.results ?? [];
        const trailer = videos.find(
            (v) => v.site === 'YouTube' && (v.type === 'Trailer')
        );
        const yt_trailer_code = trailer?.key;
        const rawGenres = detailsRes.data.genres ?? [];
        const genres = rawGenres.map((g: { id?: number; name: string }) => (g && typeof g.name === 'string' ? g.name : '')).filter(Boolean);

        return res.status(200).json({ 
            runtime: detailsRes.data.runtime, 
            rating: detailsRes.data.vote_average,
            summary: detailsRes.data.overview,
            yt_trailer_code,
            genres
        });
    } catch (error) {
        console.error("TMDB metadata error:", error instanceof Error ? error.message : error);
        
        if (axios.isAxiosError(error)) {
            const status = error.response?.status || 502;
            const message = error.response?.data?.status_message || error.message || "TMDB request failed";
            return res.status(status).json({
                error: message,
                runtime: undefined,
                rating: undefined,
                summary: undefined,
                yt_trailer_code: undefined,
                genres: []
            });
        }
        
        // Handle non-Axios errors (network issues, timeouts, etc.)
        const errorMessage = error instanceof Error ? error.message : "Failed to fetch movie metadata";
        return res.status(502).json({ 
            error: errorMessage, 
            runtime: undefined, 
            rating: undefined, 
            summary: undefined, 
            yt_trailer_code: undefined,
            genres: []
        });
    }
};

type TmdbCastMember = { name: string; character?: string; profile_path?: string | null };
type TmdbCrewMember = { name: string; job?: string; profile_path?: string | null; known_for_department?: string };

export const getCast = async (req: Request, res: Response): Promise<Response | void> => {
    try {
        const { imdbCode } = req.params;

        if (!imdbCode?.startsWith("tt")) {
            return res.status(400).json({ error: "Invalid IMDb code" });
        }

        if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) {
            return res.status(503).json({ error: "TMDB service not configured" });
        }

        const findRes = await axios.request<{ movie_results?: { id: number }[] }>({
            method: "GET",
            url: `${TMDB_BASE}/find/${imdbCode}?external_source=imdb_id&language=en-US`,
            headers: {
                accept: "application/json",
                Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN}`,
            },
        });

        const tmdbId = findRes.data?.movie_results?.[0]?.id;
        if (tmdbId == null) {
            return res.status(404).json({ error: "Movie not found on TMDB" });
        }

        const creditsRes = await axios.request<{ cast?: TmdbCastMember[]; crew?: TmdbCrewMember[] }>({
            method: "GET",
            url: `${TMDB_BASE}/movie/${tmdbId}/credits`,
            headers: {
                accept: "application/json",
                Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN}`,
            },
        });

        const rawCast = creditsRes.data?.cast ?? [];
        const cast = rawCast
            .slice(0, 10)
            .map((c) => ({
                name: c.name,
                character_name: c.character,
                profile_path: c.profile_path ?? undefined,
            }));

        const rawCrew = creditsRes.data?.crew ?? [];
        const mainDirectorJobs = new Set(["Director", "Co-Director"]);
        const mainAuthorJobs = new Set(["Writer", "Screenplay", "Story", "Original Story", "Novel", "Book", "Author"]);
        const directors = rawCrew
            .filter((c) => mainDirectorJobs.has(c.job ?? ""))
            .filter((c, i, arr) => arr.findIndex((d) => d.name === c.name) === i)
            .slice(0, 4)
            .map((c) => ({
                name: c.name,
                profile_path: c.profile_path ?? undefined,
            }));

        const writers = rawCrew
            .filter((c) => mainAuthorJobs.has(c.job ?? ""))
            .filter((c, i, arr) => arr.findIndex((d) => d.name === c.name) === i)
            .slice(0, 4)
            .map((c) => ({
                name: c.name,
                profile_path: c.profile_path ?? undefined,
            }));

        return res.status(200).json({ cast, directors, writers });
    } catch (error) {
        console.error("TMDB credits error:", error instanceof Error ? error.message : error);
        const status = axios.isAxiosError(error) ? (error.response?.status ?? 502) : 400;
        return res.status(status).json({ error: "Failed fetching cast" });
    }
};

const readLanguageCodes = (value: unknown): string[] => {
    const raw = Array.isArray(value) ? value : value ? [value] : [];
    return raw
        .flatMap((entry) => String(entry).split(","))
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean);
};

export const handleFetchMovies = async (req: Request, res: Response): Promise<void | Response<any, Record<string, any>>> => {
    try {
        const {genre, sortBy, orderBy} = req.query;

        const languages = readLanguageCodes(req.query.languages);

        const languagesMap = new Map();

        for (const lang of languages) {
            if (!languagesMap.has(lang)) {
                languagesMap.set(lang, true);
            }
        }

        const minRating = req.query.minRating ? parseInt(req.query.minRating.toString()) : 0;
        const page = req.query.pageNum ? parseInt(req.query.pageNum.toString()) : PAGE_NUMBER;
        const limit = req.query.fetchLimit ? parseInt(req.query.fetchLimit.toString()) : FETCH_LIMIT;
        const query_term = req.query.query_term;

        const filters: Filters = {
            genre: genre as string,
            minRating,
            orderBy: orderBy as string,
            sortBy: sortBy as string
        }

        if (!filters) {
            return res.sendStatus(400);
        }
        
        const moviesResponseObject = await getAllMovies(filters, page, limit, query_term as string);

        const filteredMovies = moviesResponseObject.data.movies.filter(
            (m: Record<string, unknown>) => !languagesMap.size || languagesMap.has(String(m.language || "").toLowerCase())
        );

        res.status(200).send({
            ...moviesResponseObject,
            data: {
                ...moviesResponseObject.data,
                movies: filteredMovies
            }
        });
    } catch (error) {
        console.error(error)
        res.status(400).send(error);
    }
}

export const spellcheckQuery = (req: Request, res: Response) => {
    const query = req.query.q?.toString() || "";
    const corrected = query.trim() ? getCorrected(query) : "";
    const suggestion = corrected && corrected !== query.trim().toLowerCase() ? corrected : null;
    return res.status(200).json({ query, suggestion });
};

export const searchMovies = async (req: Request, res: Response): Promise<void | Response<any, Record<string, any>>> => {
    try {
        const { genre, sort_by, order_by } = req.query;

        const languages = readLanguageCodes(req.query.languages);

        const languagesMap = new Map();
        for (const lang of languages) {
            if (!languagesMap.has(lang)) {
                languagesMap.set(lang, true);
            }
        }

        const minRating = req.query.minimum_rating ? parseInt(req.query.minimum_rating.toString()) : 0;
        const page = req.query.page ? parseInt(req.query.page.toString()) : PAGE_NUMBER;
        const limit = req.query.limit ? parseInt(req.query.limit.toString()) : FETCH_LIMIT;
        const originalQueryTerm = req.query.query_term?.toString() || '';
        const correctedQueryTerm = getCorrected(originalQueryTerm);

        const filters: Filters = {
            genre: genre as string,
            minRating,
            orderBy: order_by as string,
            sortBy: sort_by as string
        };

        const emptyMovieList = { data: { movies: [] as Record<string, unknown>[], movie_count: 0 } };
        const loadCatalog = (query: string) => getAllMovies(filters, page, limit, query).catch((error: unknown) => {
            console.error(
                "Movie search catalog failed:",
                error instanceof Error ? error.message : error
            );
            return emptyMovieList;
        });

        const [originalResponse, correctedResponse] = await Promise.all([
            loadCatalog(originalQueryTerm),
            (correctedQueryTerm.length && (correctedQueryTerm !== originalQueryTerm))
                ? loadCatalog(correctedQueryTerm)
                : Promise.resolve(emptyMovieList)
        ]);

        const movieMap = new Map<string, Record<string, unknown>>();

        for (const movie of originalResponse.data.movies || []) {
            movieMap.set(movie.id, movie);
        }

        for (const movie of correctedResponse.data.movies || []) {
            movieMap.set(movie.id, movie);
        }

        const allMovies = Array.from(movieMap.values());

        const filteredMovies = allMovies.filter(
            (m: Record<string, unknown>) => !languagesMap.size || languagesMap.has(String(m.language || "").toLowerCase())
        );

        const toNum = (v: unknown): number | undefined => {
            if (v == null) return undefined;
            const n = typeof v === 'number' ? v : Number(v);
            return Number.isFinite(n) ? n : undefined;
        };
        const normalizeMovie = (m: Record<string, unknown>): Record<string, unknown> => {
            const rating = toNum(m.rating ?? (m as Record<string, unknown>).Rating ?? (m as Record<string, unknown>).imdb_rating);
            const runtime = toNum(m.runtime ?? (m as Record<string, unknown>).Runtime ?? (m as Record<string, unknown>).runtime_minutes);
            return { ...m, rating, runtime };
        };

        const normalizedMovies = filteredMovies.map((m: Record<string, unknown>) => normalizeMovie(m));
        const queryForTheatres = originalQueryTerm.trim();

        if (queryForTheatres && page === PAGE_NUMBER) {
            try {
                const inTheatres = await ensureInTheatresMovies();
                const inTheatresKeys = new Set(
                    inTheatres.map((movie) => String(movie.imdb_code || movie.id).toLowerCase())
                );
                const genreFilter = typeof genre === "string" ? genre.trim().toLowerCase() : "";

                for (const movie of normalizedMovies) {
                    const key = String(movie.imdb_code || movie.id).toLowerCase();
                    if (inTheatresKeys.has(key)) {
                        movie.in_theatres = true;
                    }
                }

                const seen = new Set(
                    normalizedMovies.map((movie) => String(movie.imdb_code || movie.id).toLowerCase())
                );
                const theatreMatches = inTheatres.filter((movie) => {
                    const key = String(movie.imdb_code || movie.id).toLowerCase();
                    if (seen.has(key) || !matchesInTheatresQuery(movie, queryForTheatres)) return false;
                    if (genreFilter) {
                        const genres = Array.isArray(movie.genres)
                            ? movie.genres.map((entry) => String(entry).toLowerCase())
                            : [];
                        if (genres.length > 0 && !genres.includes(genreFilter)) return false;
                    }
                    if (minRating > 0 && Number(movie.rating ?? 0) < minRating) return false;
                    return true;
                });

                normalizedMovies.unshift(...theatreMatches);
            } catch (theatreError) {
                console.error(
                    "In theatres search merge failed:",
                    theatreError instanceof Error ? theatreError.message : theatreError
                );
            }
        }

        const yearFrom = Number(req.query.year_from) || 0;
        const yearTo = Number(req.query.year_to) || 0;
        const scopedMovies = normalizedMovies.filter((movie: Record<string, unknown>) => {
            const year = Number(movie.year) || 0;
            if (yearFrom && year && year < yearFrom) return false;
            if (yearTo && year && year > yearTo) return false;
            return true;
        });

        res.status(200).json({
            ...originalResponse,
            did_you_mean: correctedQueryTerm && correctedQueryTerm !== originalQueryTerm.trim().toLowerCase()
                ? correctedQueryTerm
                : null,
            data: {
                ...originalResponse.data,
                movies: scopedMovies
            }
        });
    } catch (error) {
        if ((error as Error).message) {
            return res
                .status((error as AxiosError).response?.status === 403 ? 403 : 400)
                .send(
                    (error as AxiosError).response?.status === 403
                        ? `${(error as Error).message}. Try connecting through a different VPN country.`
                        : (error as Error).message
                );
        }

        res.status(400).send(error);
    }
}

type TmdbNowPlayingMovie = {
    id: number;
    title?: string;
    overview?: string;
    poster_path?: string | null;
    backdrop_path?: string | null;
    release_date?: string;
    vote_average?: number;
};

type TmdbNowPlayingResponse = {
    page?: number;
    total_pages?: number;
    results?: TmdbNowPlayingMovie[];
};

type TmdbExternalIdsResponse = {
    imdb_id?: string | null;
};

type InTheatresCache = {
    expiresAt: number;
    movies: Record<string, unknown>[];
};

const IN_THEATRES_CACHE_MS = 30 * 60 * 1000;
const IN_THEATRES_LOOKUP_CONCURRENCY = 6;
const IN_THEATRES_MAX_PAGES = 5;
const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p";

let inTheatresCache: InTheatresCache | null = null;

export const mapWithConcurrency = async <T, R>(
    items: T[],
    concurrency: number,
    mapper: (item: T) => Promise<R>
): Promise<R[]> => {
    const results = new Array<R>(items.length);
    let nextIndex = 0;

    const worker = async () => {
        while (nextIndex < items.length) {
            const current = nextIndex;
            nextIndex += 1;
            results[current] = await mapper(items[current]);
        }
    };

    await Promise.all(
        Array.from({ length: Math.min(concurrency, items.length) }, () => worker())
    );

    return results;
};

const tmdbHeaders = () => ({
    accept: "application/json",
    Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN}`,
});

const toListedNumber = (value: unknown): number | undefined => {
    if (value == null) return undefined;
    const parsed = typeof value === "number" ? value : Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};

const normalizeListedMovie = (movie: Record<string, unknown>) => ({
    ...movie,
    rating: toListedNumber(movie.rating ?? movie.Rating ?? movie.imdb_rating),
    runtime: toListedNumber(movie.runtime ?? movie.Runtime ?? movie.runtime_minutes),
});

const tmdbImage = (path: string | null | undefined, size: string): string => {
    if (!path) return "";
    return `${TMDB_IMAGE_BASE}/${size}${path}`;
};

const toTheatricalMovie = (movie: TmdbNowPlayingMovie, imdbId?: string): Record<string, unknown> => {
    const year = Number(movie.release_date?.slice(0, 4));
    const title = movie.title ?? "";

    return {
        id: String(movie.id),
        title,
        slug: imdbId || String(movie.id),
        year: Number.isFinite(year) ? year : 0,
        rating: toListedNumber(movie.vote_average),
        summary: movie.overview ?? "",
        yt_trailer_code: "",
        language: "",
        genres: [],
        background_image: tmdbImage(movie.backdrop_path, "w1280"),
        background_image_original: tmdbImage(movie.backdrop_path, "original"),
        small_cover_image: tmdbImage(movie.poster_path, "w185"),
        medium_cover_image: tmdbImage(movie.poster_path, "w342"),
        large_cover_image: tmdbImage(movie.poster_path, "w500"),
        torrents: [],
        imdb_code: imdbId ?? "",
    };
};

export const findYtsMovieByImdb = async (imdbId: string): Promise<Record<string, unknown> | null> => {
    const response = await yts.getMovies({
        query_term: imdbId,
        limit: 5,
        page: 1,
    });

    const candidates = (response?.data?.movies ?? []) as Record<string, unknown>[];
    const match = candidates.find((movie) => movie.imdb_code === imdbId);

    if (!match) return null;
    if (!Array.isArray(match.torrents) || match.torrents.length === 0) return null;

    return normalizeListedMovie(match);
};

const fetchNowPlayingPage = async (page: number): Promise<TmdbNowPlayingResponse> => {
    const response = await axios.request<TmdbNowPlayingResponse>({
        method: "GET",
        url: `${TMDB_BASE}/movie/now_playing?language=en-US&page=${page}`,
        headers: tmdbHeaders(),
    });

    return response.data ?? {};
};

const normalizeSearchText = (value: string): string => {
    return value
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/&/g, " and ")
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
};

const matchesInTheatresQuery = (movie: Record<string, unknown>, query: string): boolean => {
    const normalizedQuery = normalizeSearchText(query);
    if (!normalizedQuery) return false;

    const imdbCode = String(movie.imdb_code ?? "").toLowerCase();
    if (imdbCode && (imdbCode === normalizedQuery || normalizedQuery.includes(imdbCode))) {
        return true;
    }

    const titleWords = normalizeSearchText(String(movie.title ?? "")).split(" ").filter(Boolean);
    const queryWords = normalizedQuery.split(" ").filter(Boolean);
    if (!titleWords.length || !queryWords.length) return false;

    return queryWords.every((word) => titleWords.some((titleWord) => titleWord === word || titleWord.startsWith(word)));
};

let inTheatresRequest: Promise<Record<string, unknown>[]> | null = null;

async function loadMoviesInTheatres(): Promise<Record<string, unknown>[]> {
    if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) {
        throw new Error("TMDB service not configured");
    }

    const firstPage = await fetchNowPlayingPage(1);
        const totalPages = Math.min(Math.max(firstPage.total_pages ?? 1, 1), IN_THEATRES_MAX_PAGES);
        const remainingPages = totalPages > 1
            ? await Promise.all(
                Array.from({ length: totalPages - 1 }, (_, index) => fetchNowPlayingPage(index + 2))
            )
            : [];

        const playing = [firstPage, ...remainingPages]
            .flatMap((page) => page.results ?? [])
            .filter((movie) => Number.isFinite(movie.id));

        const movies = await mapWithConcurrency(playing, IN_THEATRES_LOOKUP_CONCURRENCY, async (movie): Promise<Record<string, unknown>> => {
            let imdbId: string | undefined;

            try {
                const externalIds = await axios.request<TmdbExternalIdsResponse>({
                    method: "GET",
                    url: `${TMDB_BASE}/movie/${movie.id}/external_ids`,
                    headers: tmdbHeaders(),
                });

                if (externalIds.data?.imdb_id?.startsWith("tt")) {
                    imdbId = externalIds.data.imdb_id;
                }
            } catch (error) {
                console.error(
                    `In theatres IMDb lookup failed for "${movie.title ?? movie.id}":`,
                    error instanceof Error ? error.message : error
                );
            }

            if (imdbId) {
                try {
                    const streamable = await findYtsMovieByImdb(imdbId);
                    if (streamable) return { ...streamable, in_theatres: true };
                } catch (error) {
                    console.error(
                        `In theatres stream lookup failed for "${movie.title ?? movie.id}":`,
                        error instanceof Error ? error.message : error
                    );
                }
            }

            return { ...toTheatricalMovie(movie, imdbId), in_theatres: true };
        });

        const uniqueMovies = Array.from(
            new Map(movies.map((movie) => [String(movie.imdb_code || movie.id), movie])).values()
        );
        const streamableCount = uniqueMovies.filter((movie) => Array.isArray(movie.torrents) && movie.torrents.length > 0).length;

        inTheatresCache = {
            movies: uniqueMovies,
            expiresAt: Date.now() + IN_THEATRES_CACHE_MS,
        };

        console.log(`In theatres: ${uniqueMovies.length} titles, ${streamableCount} available to stream`);

        return uniqueMovies;
}

async function ensureInTheatresMovies(): Promise<Record<string, unknown>[]> {
    if (inTheatresCache && inTheatresCache.expiresAt > Date.now()) {
        return inTheatresCache.movies;
    }

    if (!inTheatresRequest) {
        inTheatresRequest = loadMoviesInTheatres().finally(() => {
            inTheatresRequest = null;
        });
    }

    return inTheatresRequest;
}

export const getMoviesInTheatres = async (_req: Request, res: Response): Promise<Response | void> => {
    try {
        const movies = await ensureInTheatresMovies();
        return res.status(200).json({ movies });
    } catch (error) {
        console.error("In theatres error:", error instanceof Error ? error.message : error);
        const status = error instanceof Error && error.message === "TMDB service not configured"
            ? 503
            : axios.isAxiosError(error) ? (error.response?.status ?? 502) : 502;
        return res.status(status).json({
            error: error instanceof Error ? error.message : "Failed fetching movies in theatres",
            movies: [],
        });
    }
};

const TRENDING_CACHE_MS = 6 * 60 * 60 * 1000;
// Eight pages: most trending films are also in theatres (left out, they have their own row) and
// many aren't in the catalogue; deeper in the list are the older films people are watching
const TRENDING_PAGES = 8;
const TRENDING_LIMIT = 20;

let trendingCache: { movies: Record<string, unknown>[]; expiresAt: number } | null = null;
let trendingRequest: Promise<Record<string, unknown>[]> | null = null;

/** TMDB's trending movies this week that are in the catalogue with torrents, in TMDB's order */
const loadTrendingMovies = async (): Promise<Record<string, unknown>[]> => {
    if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) throw new Error("TMDB service not configured");

    const pages = await Promise.all(
        Array.from({ length: TRENDING_PAGES }, (_, index) => (
            tmdbGet<{ results?: { id: number; title?: string }[] }>('/trending/movie/week', { language: 'en-US', page: index + 1 })
        ))
    );
    // Already in the "In theatres" row: not shown twice
    const inTheatres = await ensureInTheatresMovies().catch(() => [] as Record<string, unknown>[]);
    const inTheatresTitles = new Set(inTheatres.map((movie) => String(movie.title || '').toLowerCase()).filter(Boolean));
    const inTheatresImdb = new Set(inTheatres.map((movie) => movie.imdb_code).filter(Boolean));

    const trending = pages.flatMap(({ data }) => data.results ?? [])
        .filter((movie) => Number.isFinite(movie.id) && !inTheatresTitles.has(String(movie.title || '').toLowerCase()));

    // In TMDB's order, a batch at a time, until the row is full: most aren't in the catalogue, and
    // checking all of them (over a hundred) takes long
    const found = new Map<string, Record<string, unknown>>();
    const batchSize = IN_THEATRES_LOOKUP_CONCURRENCY * 2;
    for (let start = 0; start < trending.length && found.size < TRENDING_LIMIT; start += batchSize) {
        const matched = await mapWithConcurrency(trending.slice(start, start + batchSize), IN_THEATRES_LOOKUP_CONCURRENCY, async (movie) => {
            try {
                const { data: ids } = await tmdbGet<{ imdb_id?: string | null }>(`/movie/${movie.id}/external_ids`);
                return ids.imdb_id?.startsWith('tt') ? await findYtsMovieByImdb(ids.imdb_id) : null;
            } catch {
                return null;
            }
        });
        matched.forEach((movie) => {
            if (!movie || inTheatresImdb.has(movie.imdb_code)) return;
            const key = String(movie.imdb_code || movie.id);
            if (!found.has(key)) found.set(key, movie);
        });
    }
    const movies = Array.from(found.values()).slice(0, TRENDING_LIMIT);

    console.log(`Trending: ${trending.length} titles not in theatres, ${movies.length} available to stream`);
    trendingCache = { movies, expiresAt: Date.now() + TRENDING_CACHE_MS };
    return movies;
};

/**
 * GET /api/movies/trending
 * The movies trending this week (TMDB) that can be streamed: { movies }. Refreshed every few hours.
 */
const ensureTrendingMovies = (): Promise<Record<string, unknown>[]> => {
    if (trendingCache && trendingCache.expiresAt > Date.now()) return Promise.resolve(trendingCache.movies);
    if (!trendingRequest) {
        trendingRequest = loadTrendingMovies().finally(() => {
            trendingRequest = null;
        });
    }
    return trendingRequest;
};

/**
 * Builds the Library's "In theatres" and "Trending this week" rows when the server starts, so they
 * are usually ready by the time the Library opens: each takes several seconds the first time.
 */
export const warmHomeRails = () => {
    if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) return;
    ensureInTheatresMovies()
        .catch(() => undefined)
        .then(() => ensureTrendingMovies())
        .catch((error) => console.error("Warming the Library rows failed:", error instanceof Error ? error.message : error));
};

export const getTrendingMovies = async (_req: Request, res: Response): Promise<Response | void> => {
    try {
        return res.status(200).json({ movies: await ensureTrendingMovies() });
    } catch (error) {
        console.error("Trending error:", error instanceof Error ? error.message : error);
        const status = error instanceof Error && error.message === "TMDB service not configured" ? 503 : 502;
        return res.status(status).json({ error: "Failed fetching trending movies", movies: [] });
    }
};

export const getMovies = async (req: Request, res: Response) => {
    try {
        const {ids} = req.body;

        if (!Array.isArray(ids) || !ids.length) {
            return res.status(200).json({ movies: [] });
        }

        let movies: object[] = [];

        const toNum = (v: unknown): number | undefined => {
            if (v == null) return undefined;
            const n = typeof v === 'number' ? v : Number(v);
            return Number.isFinite(n) ? n : undefined;
        };
        const normalizeGenres = (m: Record<string, unknown>): string[] => {
            const raw = m.genres ?? (m as Record<string, unknown>).Genres ?? m.genre ?? (m as Record<string, unknown>).Genre;
            if (Array.isArray(raw) && raw.length > 0) {
                const first = raw[0];
                if (typeof first === 'string') return raw as string[];
                if (typeof first === 'object' && first !== null && 'name' in first) {
                    return (raw as { name: string }[]).map((g) => g.name);
                }
            }
            if (typeof raw === 'string' && raw.trim()) {
                const split = raw.split(/[,/]/).map((s) => s.trim()).filter(Boolean);
                if (split.length > 0) return split;
                return [raw.trim()];
            }
            return [];
        };
        const normalizeMovie = (m: Record<string, unknown>) => {
            const rating = toNum(m.rating ?? (m as Record<string, unknown>).Rating ?? (m as Record<string, unknown>).imdb_rating);
            const runtime = toNum(m.runtime ?? (m as Record<string, unknown>).Runtime ?? (m as Record<string, unknown>).runtime_minutes);
            const genres = normalizeGenres(m);
            return { ...m, rating, runtime, genres };
        };

        const findSavedMovie = async (movieId: string, imdbHint?: string): Promise<Record<string, unknown> | null> => {
            const key = movieId.trim().toLowerCase();
            const imdbCode = (imdbHint ?? "").trim().toLowerCase() || (key.startsWith("tt") ? key : "");
            if (!key && !imdbCode) return null;

            if (key && !Number.isNaN(Number(key))) {
                try {
                    const response = await yts.getMovie({ movieId: movieId.trim(), withCast: false, withImages: true });
                    const listed = response?.data?.movie as Record<string, unknown> | undefined;
                    const listedImdb = String(listed?.imdb_code ?? "").toLowerCase();
                    // Movies saved from "In Theatres" carry a TMDB id, which can collide with an
                    // unrelated YTS id, so only accept the hit when the IMDb code agrees.
                    const sameTitle = !imdbCode || !listedImdb || listedImdb === imdbCode;
                    if (response?.status !== "error" && listed && String(listed.id) === movieId.trim() && sameTitle) {
                        return normalizeMovie(listed);
                    }
                } catch (error) {
                    console.error(
                        `Movie lookup failed for "${movieId}":`,
                        error instanceof Error ? error.message : error
                    );
                }
            }

            // A title saved while it was only in theatres becomes streamable under a new YTS
            // id/slug, so look it up by IMDb code to pick up the streamable release.
            if (imdbCode) {
                try {
                    const streamable = await findYtsMovieByImdb(imdbCode);
                    if (streamable) return normalizeMovie(streamable);
                } catch (error) {
                    console.error(
                        `Movie IMDb lookup failed for "${imdbCode}":`,
                        error instanceof Error ? error.message : error
                    );
                }
            }

            const inTheatres = await ensureInTheatresMovies().catch(() => []);
            return inTheatres.find((movie) => {
                const id = String(movie.id ?? "").toLowerCase();
                const movieImdb = String(movie.imdb_code ?? "").toLowerCase();
                const slug = String(movie.slug ?? "").toLowerCase();
                return (key && (id === key || movieImdb === key || slug === key))
                    || (imdbCode && movieImdb === imdbCode);
            }) ?? null;
        };

        for (const entry of ids) {
            const isObject = entry && typeof entry === "object";
            const movieId = String(isObject ? (entry as Record<string, unknown>).id ?? "" : entry);
            const imdbHint = isObject ? String((entry as Record<string, unknown>).imdb_code ?? "") : undefined;
            const movie = await findSavedMovie(movieId, imdbHint);
            if (movie) movies = [...movies, { ...movie, saved_id: movieId }];
        }

        return res.status(200).json({movies});
    } catch (error) {
        console.error(error);
        if ((error as Error).message) {
            return res.status(400).send((error as Error).message);
        }
        
        res.status(400).send(error);
    }
}
const TMDB_POSTER_BASE = 'https://image.tmdb.org/t/p/w500';

type PosterResult = { poster: string; title: string; year?: number; imdbCode?: string };

/** Lowercase, without accents or punctuation: "Neuilly sa mère" matches "neuilly sa mere" */
const normalizeTitle = (value: string) => value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    // Release names drop apostrophes: "Schindlers List" is "Schindler's List"
    .replace(/['\u2019\u2018`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** How many of the wanted title's words a movie's title (or original title) has, from 0 to 1 */
const wordOverlap = (wanted: string, movie: TmdbMovie) => {
    const words = new Set(wanted.split(' ').filter(Boolean));
    if (!words.size) return 0;
    const have = new Set(`${normalizeTitle(movie.title || '')} ${normalizeTitle(movie.original_title || '')}`.split(' '));
    let shared = 0;
    words.forEach((word) => { if (have.has(word)) shared += 1; });
    return shared / words.size;
};

// Most of the words: "Harry Potter and the Sorcerers Stone" is "...the Philosopher's Stone",
// "Jurassic Park II The Lost World" is "The Lost World: Jurassic Park"
const CLOSE_TITLE_OVERLAP = 0.6;

export const tmdbGet = <T>(path: string, params: Record<string, string | number | undefined> = {}) => axios.get<T>(`${TMDB_BASE}${path}`, {
    params,
    headers: { accept: 'application/json', Authorization: `Bearer ${TMDB_READ_ACCESS_TOKEN}` },
    timeout: 10000,
});

type TmdbMovie = { id: number; title?: string; original_title?: string; release_date?: string; poster_path?: string | null; popularity?: number };

const yearOf = (movie: TmdbMovie) => {
    const year = Number(movie.release_date?.slice(0, 4));
    return Number.isFinite(year) && year > 0 ? year : undefined;
};

const toPosterResult = (movie: TmdbMovie, imdbCode?: string): PosterResult | null => (
    movie.poster_path
        ? { poster: `${TMDB_POSTER_BASE}${movie.poster_path}`, title: movie.title || movie.original_title || '', year: yearOf(movie), imdbCode }
        : null
);

/**
 * The search result that is this movie: same title (or original title), and the same year when
 * it is known. Failing that, with a year: TMDB's best result of that exact year when it has most
 * of the title's words (another country's title, a misspelling), or when it is the only one (a
 * translated title: "Die Besucher" is "Les Visiteurs"; TMDB matched it on its other titles).
 * fromYearSearch: the results are TMDB's search for that year (not the search without one).
 */
const pickSearchResult = (results: TmdbMovie[], title: string, year?: number, requirePoster = true, fromYearSearch = false) => {
    const wanted = normalizeTitle(title);
    const candidates = requirePoster ? results.filter((movie) => movie.poster_path) : results;
    const sameTitle = candidates.filter((movie) => (
        normalizeTitle(movie.title || '') === wanted || normalizeTitle(movie.original_title || '') === wanted
    ));
    if (year) {
        // Release dates differ by country: a year either side still counts
        const exact = sameTitle.find((movie) => yearOf(movie) === year)
            || sameTitle.find((movie) => Math.abs((yearOf(movie) ?? 0) - year) <= 1);
        if (exact) return exact;

        const sameYear = candidates.filter((movie) => yearOf(movie) === year);
        const best = sameYear[0];
        if (!best) return null;
        if (wordOverlap(wanted, best) >= CLOSE_TITLE_OVERLAP) return best;
        return fromYearSearch && results.length === 1 ? best : null;
    }
    // No year: only a title that leaves no doubt (one match, or by far the best known)
    return sameTitle.length === 1 ? sameTitle[0] : (sameTitle.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0))[0] ?? null);
};

const posterCache = new Map<string, PosterResult | null>();

/**
 * GET /api/movies/poster?imdb=tt0111161 or ?title=Neuilly sa mère&year=2009
 * A movie's poster from TMDB: found by IMDb code when there is one, else by title and year
 * (TMDB knows films YTS doesn't have). Answers { poster, title, year, imdbCode? }, or 404.
 */
export const getPoster = async (req: Request, res: Response): Promise<Response | void> => {
    if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) {
        return res.status(503).json({ error: "TMDB service not configured" });
    }

    const imdb = typeof req.query.imdb === 'string' && /^tt\d+$/.test(req.query.imdb) ? req.query.imdb : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 200) : '';
    const yearParam = Number(req.query.year);
    const year = Number.isInteger(yearParam) && yearParam > 1870 && yearParam < 2100 ? yearParam : undefined;
    if (!imdb && title.length < 2) return res.status(400).json({ error: "An IMDb code or a title is required" });

    const key = imdb || `${normalizeTitle(title)}|${year ?? ''}`;
    if (posterCache.has(key)) {
        const cached = posterCache.get(key);
        return cached ? res.status(200).json(cached) : res.status(404).json({ error: "Poster not found" });
    }

    try {
        let result: PosterResult | null = null;

        if (imdb) {
            const { data } = await tmdbGet<{ movie_results?: TmdbMovie[] }>(`/find/${imdb}`, { external_source: 'imdb_id', language: 'en-US' });
            const movie = data.movie_results?.[0];
            result = movie ? toPosterResult(movie, imdb) : null;
        }

        if (!result && title) {
            const search = (withYear?: number) => tmdbGet<{ results?: TmdbMovie[] }>('/search/movie', {
                query: title,
                year: withYear,
                include_adult: 'false',
                language: 'en-US',
            });
            let { data } = await search(year);
            let movie = pickSearchResult(data.results ?? [], title, year, true, !!year);
            // The year in a release name is sometimes off by one (a festival or local release)
            if (!movie && year) {
                ({ data } = await search());
                movie = pickSearchResult(data.results ?? [], title, year);
            }
            result = movie ? toPosterResult(movie) : null;
        }

        posterCache.set(key, result);
        return result ? res.status(200).json(result) : res.status(404).json({ error: "Poster not found" });
    } catch (error) {
        // Not remembered: TMDB may just be unreachable for now
        console.error("TMDB poster error:", error instanceof Error ? error.message : error);
        return res.status(502).json({ error: "Poster lookup failed" });
    }
};

type MovieIdentity = { imdbCode: string; title: string; year?: number; poster?: string };

const identityCache = new Map<string, MovieIdentity | null>();

/**
 * GET /api/movies/identify?title=Neuilly sa mère&year=2009
 * Which movie a title (and year) is, from TMDB: { imdbCode, title, year, poster? }, or 404.
 * For movies that aren't in the catalogue (a magnet link, a file): the IMDb code finds their
 * subtitles, and the title and year name the subtitle file.
 */
export const identifyMovie = async (req: Request, res: Response): Promise<Response | void> => {
    if (!TMDB_BASE || !TMDB_READ_ACCESS_TOKEN) {
        return res.status(503).json({ error: "TMDB service not configured" });
    }

    const title = typeof req.query.title === 'string' ? req.query.title.trim().slice(0, 200) : '';
    const yearParam = Number(req.query.year);
    const year = Number.isInteger(yearParam) && yearParam > 1870 && yearParam < 2100 ? yearParam : undefined;
    if (title.length < 2) return res.status(400).json({ error: "A title is required" });

    const key = `${normalizeTitle(title)}|${year ?? ''}`;
    if (identityCache.has(key)) {
        const cached = identityCache.get(key);
        return cached ? res.status(200).json(cached) : res.status(404).json({ error: "Movie not found" });
    }

    try {
        const search = (withYear?: number) => tmdbGet<{ results?: TmdbMovie[] }>('/search/movie', {
            query: title,
            year: withYear,
            include_adult: 'false',
            language: 'en-US',
        });
        let { data } = await search(year);
        let movie = pickSearchResult(data.results ?? [], title, year, false, !!year);
        if (!movie && year) {
            ({ data } = await search());
            movie = pickSearchResult(data.results ?? [], title, year, false);
        }

        let identity: MovieIdentity | null = null;
        if (movie) {
            const { data: ids } = await tmdbGet<{ imdb_id?: string | null }>(`/movie/${movie.id}/external_ids`);
            if (ids.imdb_id && /^tt\d+$/.test(ids.imdb_id)) {
                identity = {
                    imdbCode: ids.imdb_id,
                    title: movie.title || movie.original_title || title,
                    year: yearOf(movie),
                    poster: movie.poster_path ? `${TMDB_POSTER_BASE}${movie.poster_path}` : undefined,
                };
            }
        }

        identityCache.set(key, identity);
        return identity ? res.status(200).json(identity) : res.status(404).json({ error: "Movie not found" });
    } catch (error) {
        // Not remembered: TMDB may just be unreachable for now
        console.error("TMDB identify error:", error instanceof Error ? error.message : error);
        return res.status(502).json({ error: "Movie lookup failed" });
    }
};
