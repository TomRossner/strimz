import React, { useCallback, useEffect, useMemo } from 'react';
import MovieCard from './MovieCard';
import { twMerge } from 'tailwind-merge';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { fetchMoviesAsync, setFilters, setLastFetchParams } from '../store/movies/movies.slice';
import { selectCurrentPage, selectError, selectFilters, selectIsLoading, selectLastFetchParams, selectLoadMoreError, selectMoviesMap, selectNextPage, selectQuery } from '../store/movies/movies.selectors';
import { DEFAULT_PARAMS } from '../utils/constants';
import { hasActiveFilters } from '../utils/filters';
import MoviesListSkeleton from './MoviesListSkeleton';
import { DEFAULT_FETCH_LIMIT, DEFAULT_GENRE, DEFAULT_QUALITY, DEFAULT_RATING } from '../utils/constants';
import { OrderBy, SortBy } from '../services/movies';
import { openModal } from '../store/modals/modals.slice';
import { selectMovieModal } from '../store/modals/modals.selectors';
import { Filters } from '../utils/types';
import { selectSettings } from '../store/settings/settings.selectors';
import Button from './Button';

const MoviesList = () => {
  const dispatch = useAppDispatch();
  const moviesMap = useAppSelector(selectMoviesMap);
  const isLoading = useAppSelector(selectIsLoading);

  const currentPage = useAppSelector(selectCurrentPage);
  const nextPage = useAppSelector(selectNextPage);
  const filters = useAppSelector(selectFilters);
  const error = useAppSelector(selectError);
  const loadMoreError = useAppSelector(selectLoadMoreError);
  const currentQuery = useAppSelector(selectQuery);

  const settings = useAppSelector(selectSettings);
  const isMovieDialogOpen = useAppSelector(selectMovieModal);

  const lastFetchParams = useAppSelector(selectLastFetchParams);

  const hasNextPage = useMemo(() => {
    return nextPage > currentPage;
  }, [nextPage, currentPage]);

  const params: Filters = useMemo(() => {
    return {
      genre: filters.genre ?? DEFAULT_GENRE,
      limit: filters.limit ?? DEFAULT_FETCH_LIMIT,
      minimum_rating: filters.minimum_rating ?? DEFAULT_RATING,
      order_by: filters.order_by ?? OrderBy.DESC,
      page: filters.page,
      quality: filters.quality ?? DEFAULT_QUALITY,
      query_term: filters.query_term === currentQuery ? filters.query_term : currentQuery,
      sort_by: filters.sort_by ?? SortBy.DOWNLOAD_COUNT,
    }
  }, [filters, currentQuery]);


  const handleLoadMore = useCallback(() => {
    if (!isLoading) {
      dispatch(setFilters({
        ...params,
        page: nextPage
      }));
    }
  }, [params, nextPage, dispatch, isLoading]);

  useEffect(() => {
    const shouldFetch: boolean = !lastFetchParams || (JSON.stringify(params) !== JSON.stringify(lastFetchParams));
  
    if (shouldFetch) {
      dispatch(fetchMoviesAsync(params));
      dispatch(setLastFetchParams(params));
    }
  }, [params, dispatch]);

  // Repeats the request that failed (same filters and page)
  const retryFetch = useCallback(() => {
    dispatch(fetchMoviesAsync(lastFetchParams ?? params));
  }, [dispatch, lastFetchParams, params]);

  const canResetFilters = hasActiveFilters(params);
  const resetFilters = () => dispatch(setFilters(DEFAULT_PARAMS));
  const showEmptyState = !isLoading && !error && !moviesMap.size && !!lastFetchParams;
  const showErrorState = !isLoading && !!error && !moviesMap.size;

  const handleScroll = useCallback(() => {
    if (isMovieDialogOpen) return;

    if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight) {
      handleLoadMore();
    }
  }, [handleLoadMore, isMovieDialogOpen]);

  useEffect(() => {
    if (hasNextPage && settings.loadOnScroll && !isMovieDialogOpen) {
      window.addEventListener('scroll', handleScroll);
    }

    return () => {
      window.removeEventListener('scroll', handleScroll);
    }

  }, [hasNextPage, settings.loadOnScroll, handleScroll, isMovieDialogOpen]);

  return (
    <div
      className={twMerge(`
        grid
        grid-cols-3
        xs:grid-cols-4
        sm:grid-cols-3
        md:grid-cols-4
        lg:grid-cols-5
        xl:grid-cols-7
        2xl:grid-cols-8
        gap-3
        w-full
        p-2
        min-h-auto
        transition-opacity
        duration-100
      `)}
    >
      {!!moviesMap.size
        && (
          <>
            {Array.from(moviesMap.values()).map(m => (
              <MovieCard
                movie={m}
                key={m.id}
                setOpen={() => dispatch(openModal('movie'))}
              />
            ))}
          </>
        )
      }

      {(showEmptyState || showErrorState) && (
        <div className='col-span-full flex flex-col items-center gap-3 py-16 text-center select-none'>
          <p className='text-lg text-white'>
            {showErrorState
              ? "Couldn't load movies."
              : params.query_term
                ? `No movies found for "${params.query_term}".`
                : 'No movies match these filters.'}
          </p>
          <div className='flex gap-2'>
            {showErrorState && (
              <Button onClick={retryFetch} className='bg-blue-600 hover:bg-blue-500'>Try again</Button>
            )}
            {canResetFilters && (
              <Button onClick={resetFilters} className='border border-stone-500'>Reset filters</Button>
            )}
          </div>
        </div>
      )}

      {loadMoreError && !isLoading && (
        <div className='col-span-full flex items-center justify-center gap-3 py-3 text-sm text-stone-400 select-none'>
          <span>Couldn't load more movies.</span>
          <Button onClick={retryFetch} className='py-0.5 bg-transparent text-blue-500 hover:text-blue-400 hover:bg-stone-800'>
            Retry
          </Button>
        </div>
      )}

      {hasNextPage && !error && !loadMoreError && !settings.loadOnScroll && (
        <Button
          onClick={handleLoadMore}
          disabled={isLoading}
          hidden={isLoading}
          className={`
            col-span-full
            text-slate-400
            self-center
            py-2
            bg-stone-700
            hover:bg-stone-600
            w-full
            disabled:hover:text-white
          `}
        >
          {isLoading ? "Loading..." : "Load more..."}
        </Button>
      )}

      {isLoading && <MoviesListSkeleton />}
    </div>
  )
}

export default MoviesList;