import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BsArrowCounterclockwise, BsInfoCircle, BsPlayCircleFill, BsPlayFill, BsStars } from 'react-icons/bs';
import { MdHistory, MdNewReleases } from 'react-icons/md';
import SubtitleBadge from './SubtitleBadge';
import YearBadge from './YearBadge';
import { FaFire } from 'react-icons/fa';
import { BiChevronLeft, BiChevronRight } from 'react-icons/bi';
import { HORIZONTAL_SCROLLER_CLASS, useHorizontalDragScroll } from './useHorizontalDragScroll';
import { Movie } from './MovieCard';
import MovieCarousel from './MovieCarousel';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectQuery } from '@/store/movies/movies.selectors';
import { openModal } from '@/store/modals/modals.slice';
import { getLibrarySnapshot, isMostlyWatched, recordWatchProgress, subscribeLibrary, WatchHistoryItem } from '@/services/library';
import { getMovieSuggestions } from '@/services/suggestions';
import { getMoviesByIds, getTrendingMovies } from '@/services/movies';
import axios from 'axios';
import { API_URL } from '@/utils/constants';
import { posterForWatch } from '@/utils/downloadsCache';
import QualityBadge from './QualityBadge';
import { watchedQuality } from '@/utils/qualities';
import { matchRelease, releaseTitle } from '@/utils/downloadPoster';
import { useNavigate } from 'react-router-dom';
import { formatTime } from '@/utils/formatTime';
import { setSelectedMovie } from '@/store/movies/movies.slice';
import { resumeItem } from '@/utils/resumeWatch';
import { useMissingPosters } from './useMissingPosters';
import PosterPlaceholder from './PosterPlaceholder';
import WithTooltip from './WithTooltip';

/** A watched item's title: the movie's, or the one in its release name ("Fight Club" for "Fight.Club.1999.1080p...") */
const displayTitleOf = (item: WatchHistoryItem) => (
    item.kind === 'episode'
        ? item.title
        : (item.movie?.title || releaseTitle(item.title).title || item.title)
);

const toMovie = (movie: Record<string, unknown>): Movie => ({
    id: String(movie.id),
    title: String(movie.title || ''),
    slug: String(movie.slug || ''),
    year: Number(movie.year) || 0,
    rating: Number(movie.rating) || undefined,
    runtime: Number(movie.runtime) || undefined,
    genres: (movie.genres as string[]) ?? [],
    summary: String(movie.summary || ''),
    yt_trailer_code: String(movie.yt_trailer_code || ''),
    language: String(movie.language || ''),
    background_image: String(movie.background_image || ''),
    background_image_original: String(movie.background_image_original || ''),
    small_cover_image: String(movie.small_cover_image || ''),
    medium_cover_image: String(movie.medium_cover_image || ''),
    large_cover_image: String(movie.large_cover_image || ''),
    torrents: (movie.torrents as object[]) ?? [],
    imdb_code: String(movie.imdb_code || ''),
    in_theatres: movie.in_theatres === true,
});

const fetchRail = async (sortBy: string) => {
    const { data } = await axios.get(`${API_URL}/movies`, {
        params: {
            limit: 20,
            page: 1,
            quality: 'All',
            sort_by: sortBy,
            order_by: 'desc',
            minimum_rating: 0,
            genre: '',
            query_term: '',
        },
    });
    const movies = data?.data?.movies || data?.movies || [];
    return (movies as Record<string, unknown>[]).map(toMovie);
};

export const ContinueWatching = () => {
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const currentQuery = useAppSelector(selectQuery);
    const [history, setHistory] = useState<WatchHistoryItem[]>(() => getLibrarySnapshot().history);
    const titleLookupRef = useRef(new Set<string>());

    useEffect(() => subscribeLibrary(() => setHistory(getLibrarySnapshot().history)), []);
    // Movies without a poster (from a magnet link or a file) get one looked up
    useMissingPosters(history);

    useEffect(() => {
        const pending = history.filter((item) => {
            if (item.kind === 'episode' || item.movie?.title || titleLookupRef.current.has(item.key)) return false;
            const parsed = releaseTitle(item.title).title;
            return parsed.length > 1 && parsed !== item.title;
        });
        if (!pending.length) return;
        let cancelled = false;
        pending.forEach((item) => titleLookupRef.current.add(item.key));

        pending.forEach((item) => {
            matchRelease(item.title).then((match) => {
                if (cancelled || !match || match.title === item.title) return;
                recordWatchProgress({
                    ...item,
                    title: match.title,
                    year: match.year ?? item.year,
                    poster: item.poster || match.poster,
                });
            }).catch((error) => console.error(error));
        });

        return () => {
            cancelled = true;
        };
    }, [history]);

    useEffect(() => {
        const missing = history.filter((item) => item.position > 5 && !(item.duration > 0) && item.fileName);
        if (!missing.length) return;
        let cancelled = false;
        const videos: HTMLVideoElement[] = [];

        missing.forEach((item) => {
            const video = document.createElement('video');
            video.preload = 'metadata';
            video.src = `${API_URL}/stream/file/stream?path=${encodeURIComponent(item.fileName || '')}`;
            videos.push(video);
            video.onloadedmetadata = () => {
                if (cancelled || !Number.isFinite(video.duration) || video.duration <= 0) return;
                recordWatchProgress({ ...item, duration: video.duration });
                video.removeAttribute('src');
                video.load();
            };
        });

        return () => {
            cancelled = true;
            videos.forEach((video) => {
                video.onloadedmetadata = null;
                video.removeAttribute('src');
                video.load();
            });
        };
    }, [history]);

    const items = history.filter((item) => !isMostlyWatched(item) && item.position > 5 && (item.kind === 'movie' || item.kind === 'episode'));
    // Click and drag to scroll, like the other carousels; a drag doesn't open the card it started on
    const {
        scrollerRef,
        canScrollLeft,
        canScrollRight,
        scrollByPage,
        onDragPointerDown,
        onDragPointerMove,
        onDragPointerEnd,
        onDragClickCapture,
    } = useHorizontalDragScroll(`${items.length}:${currentQuery}`);
    if (currentQuery || items.length === 0) return null;

    return (
        <section className='relative z-0 mb-4 w-full min-w-0 overflow-hidden rounded-md bg-stone-950' aria-label='Continue watching'>
            <div className='relative py-3'>
                <h2 className='px-2 mb-2 flex items-center gap-2 text-xl font-semibold text-white'><BsPlayCircleFill className='shrink-0 text-blue-400' />Continue watching</h2>
                {/* items-start: the row would otherwise stretch every card to the tallest one,
                    and a button centers its content vertically, shifting cards with short titles */}
                <div className='relative'>
                {canScrollLeft && (
                    <button
                        type='button'
                        aria-label='Scroll Continue watching left'
                        onClick={() => scrollByPage(-1)}
                        className='absolute left-1 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white hover:bg-black'
                    >
                        <BiChevronLeft className='text-3xl' />
                    </button>
                )}
                <div
                    ref={scrollerRef}
                    onPointerDown={onDragPointerDown}
                    onPointerMove={onDragPointerMove}
                    onPointerUp={onDragPointerEnd}
                    onPointerCancel={onDragPointerEnd}
                    onClickCapture={onDragClickCapture}
                    onDragStart={(event) => event.preventDefault()}
                    className={`${HORIZONTAL_SCROLLER_CLASS} items-start`}
                >
                    {items.map((item) => {
                        const progress = item.duration > 0 ? Math.min(100, (item.position / item.duration) * 100) : 0;
                        const isEpisode = item.kind === 'episode';
                        const poster = posterForWatch(item);
                        const quality = watchedQuality(item);
                        const displayTitle = displayTitleOf(item);
                        return (
                            <button
                                key={item.key}
                                type='button'
                                onClick={() => resumeItem(item, dispatch, navigate)}
                                aria-label={`Continue ${displayTitle}`}
                                className={`group flex shrink-0 cursor-pointer active:cursor-grabbing flex-col justify-start text-left ${isEpisode ? 'w-[220px] sm:w-[260px]' : 'w-[120px] sm:w-[140px] md:w-[160px]'}`}
                            >
                                <span className={`relative block overflow-hidden rounded-sm bg-stone-800 ${isEpisode ? 'aspect-video' : 'aspect-[2/3]'}`}>
                                    {poster ? (
                                        <img src={poster} alt='' className='h-full w-full object-cover' />
                                    ) : (
                                        <PosterPlaceholder className='aspect-auto h-full w-full rounded-none' />
                                    )}
                                    {quality && <QualityBadge quality={quality} className='absolute z-10 top-1.5 right-1.5' />}
                                    {/* The release year (movies only), then the subtitles resuming brings back */}
                                    <span className='absolute z-10 bottom-2.5 left-1.5 flex items-center gap-1'>
                                        {!isEpisode && <YearBadge year={item.year || item.movie?.year || releaseTitle(item.title).year} className='px-1 text-[10px]' />}
                                        <SubtitleBadge subtitle={item.subtitle} className='static' />
                                    </span>
                                    <span className='absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100'>
                                        {/* The tooltip is on the play icon */}
                                        <WithTooltip label={item.position > 0 ? `Continue ${displayTitle} from ${formatTime(item.position)}` : `Continue ${displayTitle}`}>
                                            <span className='flex h-12 w-12 items-center justify-center rounded-full bg-white text-black shadow-lg'>
                                                <BsPlayFill className='ml-0.5 text-3xl' />
                                            </span>
                                        </WithTooltip>
                                    </span>
                                    {item.duration > 0 && (
                                        <span className='absolute bottom-0 left-0 right-0 z-10 h-1 bg-black/60'>
                                            <span className='block h-full bg-blue-500' style={{ width: `${progress}%` }} />
                                        </span>
                                    )}
                                </span>
                                {/* Always two lines tall, so the time below lines up on every card */}
                                <span className='mt-1 block min-h-10 text-sm leading-5 text-white line-clamp-2'>{displayTitle}</span>
                                <span className='block text-xs text-stone-400'>
                                    {item.duration > 0
                                        ? `${formatTime(item.position)} / ${formatTime(item.duration)}`
                                        : `${formatTime(item.position)} in`}
                                </span>
                            </button>
                        );
                    })}
                </div>
                {canScrollRight && (
                    <button
                        type='button'
                        aria-label='Scroll Continue watching right'
                        onClick={() => scrollByPage(1)}
                        className='absolute right-1 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white hover:bg-black'
                    >
                        <BiChevronRight className='text-3xl' />
                    </button>
                )}
                </div>
            </div>
        </section>
    );
};

const RECENTLY_WATCHED_LIMIT = 20;

/** Movies watched to the end, most recent first: open their details, or play them again */
export const LastWatched = () => {
    const dispatch = useAppDispatch();
    const navigate = useNavigate();
    const currentQuery = useAppSelector(selectQuery);
    const [history, setHistory] = useState<WatchHistoryItem[]>(() => getLibrarySnapshot().history);

    useEffect(() => subscribeLibrary(() => setHistory(getLibrarySnapshot().history)), []);

    const items = useMemo(
        () => history.filter((entry) => entry.kind === 'movie' && isMostlyWatched(entry)).slice(0, RECENTLY_WATCHED_LIMIT),
        [history],
    );
    useMissingPosters(items);
    const {
        scrollerRef,
        canScrollLeft,
        canScrollRight,
        scrollByPage,
        onDragPointerDown,
        onDragPointerMove,
        onDragPointerEnd,
        onDragClickCapture,
    } = useHorizontalDragScroll(`${items.length}:${currentQuery}`);
    if (currentQuery || items.length === 0) return null;

    // A catalogue movie opens its details (play it again, similar movies...); any other
    // (a magnet link, a file) has nowhere else to go and plays again from the start
    const open = (item: WatchHistoryItem) => {
        if (item.movie) {
            dispatch(setSelectedMovie(item.movie));
            dispatch(openModal('movie'));
            return;
        }
        resumeItem(item, dispatch, navigate, { fromStart: true });
    };

    return (
        <section className='relative z-0 mb-4 w-full min-w-0 overflow-hidden rounded-md bg-stone-950' aria-label='Recently watched'>
            <div className='relative py-3'>
                <h2 className='px-2 mb-2 flex items-center gap-2 text-xl font-semibold text-white'><MdHistory className='shrink-0 text-violet-400' />Recently watched</h2>
                <div className='relative'>
                {canScrollLeft && (
                    <button
                        type='button'
                        aria-label='Scroll Recently watched left'
                        onClick={() => scrollByPage(-1)}
                        className='absolute left-1 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white hover:bg-black'
                    >
                        <BiChevronLeft className='text-3xl' />
                    </button>
                )}
                <div
                    ref={scrollerRef}
                    onPointerDown={onDragPointerDown}
                    onPointerMove={onDragPointerMove}
                    onPointerUp={onDragPointerEnd}
                    onPointerCancel={onDragPointerEnd}
                    onClickCapture={onDragClickCapture}
                    onDragStart={(event) => event.preventDefault()}
                    className={`${HORIZONTAL_SCROLLER_CLASS} items-start`}
                >
                    {items.map((item) => {
                        const poster = posterForWatch(item);
                        const quality = watchedQuality(item);
                        const displayTitle = displayTitleOf(item);
                        const year = item.year || item.movie?.year || releaseTitle(item.title).year;
                        const actionLabel = item.movie ? `Details of ${displayTitle}` : `Watch ${displayTitle} again`;
                        return (
                            <button
                                key={item.key}
                                type='button'
                                onClick={() => open(item)}
                                aria-label={actionLabel}
                                className='group flex w-[120px] shrink-0 cursor-pointer active:cursor-grabbing flex-col justify-start text-left sm:w-[140px] md:w-[160px]'
                            >
                                <span className='relative block aspect-[2/3] overflow-hidden rounded-sm bg-stone-800'>
                                    {poster ? (
                                        <img src={poster} alt='' className='h-full w-full object-cover' />
                                    ) : (
                                        <PosterPlaceholder className='aspect-auto h-full w-full rounded-none' />
                                    )}
                                    {quality && <QualityBadge quality={quality} className='absolute z-10 top-1.5 right-1.5' />}
                                    <YearBadge year={year} className='absolute z-10 bottom-1.5 left-1.5 px-1 text-[10px]' />
                                    <span className='absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100'>
                                        {/* The tooltip is on the icon, as in Continue watching */}
                                        <WithTooltip label={actionLabel}>
                                            <span className='flex h-12 w-12 items-center justify-center rounded-full bg-white text-black shadow-lg'>
                                                {item.movie
                                                    ? <BsInfoCircle className='text-2xl' />
                                                    : <BsArrowCounterclockwise className='text-2xl' />}
                                            </span>
                                        </WithTooltip>
                                    </span>
                                </span>
                                {/* Always two lines tall, so the line below lines up on every card */}
                                <span className='mt-1 block min-h-10 text-sm leading-5 text-white line-clamp-2'>{displayTitle}</span>
                                {/* The year is on the poster */}
                                <span className='block text-xs text-stone-400'>Watched</span>
                            </button>
                        );
                    })}
                </div>
                {canScrollRight && (
                    <button
                        type='button'
                        aria-label='Scroll Recently watched right'
                        onClick={() => scrollByPage(1)}
                        className='absolute right-1 top-1/2 z-20 flex h-9 w-9 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full bg-black/70 text-white hover:bg-black'
                    >
                        <BiChevronRight className='text-3xl' />
                    </button>
                )}
                </div>
            </div>
        </section>
    );
};

export const BecauseYouWatched = () => {
    const dispatch = useAppDispatch();
    const [history, setHistory] = useState<WatchHistoryItem[]>(() => getLibrarySnapshot().history);
    const [because, setBecause] = useState<Movie[]>([]);
    const [becauseTitle, setBecauseTitle] = useState('');

    useEffect(() => subscribeLibrary(() => setHistory(getLibrarySnapshot().history)), []);

    const loadBecause = useCallback(async (item?: WatchHistoryItem) => {
        if (!item?.movie?.id) {
            setBecause([]);
            setBecauseTitle('');
            return;
        }
        setBecauseTitle(item.title);
        try {
            const response = await getMovieSuggestions(item.movie.id);
            const movies = ((response.data?.data?.movies || response.data?.movies || []) as Record<string, unknown>[]).map(toMovie);
            setBecause(movies);
            // Suggestions are partial records with no large cover, which the movie dialog shows,
            // so swap in the full details the library uses
            if (!movies.length) return;
            const full = await getMoviesByIds(movies.map((movie) => movie.id)).catch((error) => {
                console.error(error);
                return null;
            });
            if (!full) return;
            const byId = new Map(((full.data?.movies ?? []) as Record<string, unknown>[]).map((movie) => [String(movie.id), toMovie(movie)]));
            setBecause(movies.map((movie) => {
                const match = byId.get(movie.id);
                return match ? { ...match, genres: match.genres.length ? match.genres : movie.genres } : movie;
            }));
        } catch (error) {
            console.error(error);
            setBecause([]);
        }
    }, []);

    useEffect(() => {
        const finished = history.find((item) => item.kind === 'movie' && isMostlyWatched(item) && item.movie?.id);
        const latest = history.find((item) => item.movie?.id);
        loadBecause(finished || latest);
    }, [history, loadBecause]);

    return (
        <MovieCarousel
            title={`Because you watched ${becauseTitle}`}
            icon={<BsStars className='shrink-0 text-amber-300' />}
            movies={because}
            onOpenMovie={() => dispatch(openModal('movie'))}
        />
    );
};

const HomeRails = () => {
    const dispatch = useAppDispatch();
    const [recent, setRecent] = useState<Movie[]>([]);
    const [trending, setTrending] = useState<Movie[]>([]);
    // Each row shows when it's ready: Trending can take a while the first time
    const [isLoadingRecent, setIsLoadingRecent] = useState(true);
    const [isLoadingTrending, setIsLoadingTrending] = useState(true);

    useEffect(() => {
        fetchRail('date_added')
            .then(setRecent)
            .catch((error) => console.error(error))
            .finally(() => setIsLoadingRecent(false));
        // Not the all-time top rated (always the same classics): what people watch this week
        getTrendingMovies()
            .then(({ data }) => setTrending((data?.movies || []).map(toMovie)))
            .catch((error) => console.error(error))
            .finally(() => setIsLoadingTrending(false));
    }, []);

    return (
        <div className='w-full mb-6'>
            <MovieCarousel
                title="Recently added"
                icon={<MdNewReleases className='shrink-0 text-emerald-400' />}
                movies={recent}
                isLoading={isLoadingRecent}
                collapsible
                onOpenMovie={() => dispatch(openModal('movie'))}
            />

            {(isLoadingTrending || trending.length > 0) && (
                <MovieCarousel
                    title="Trending this week"
                    icon={<FaFire className='shrink-0 text-orange-400' />}
                    movies={trending}
                    isLoading={isLoadingTrending}
                    collapsible
                    onOpenMovie={() => dispatch(openModal('movie'))}
                />
            )}
        </div>
    );
};

export default HomeRails;
