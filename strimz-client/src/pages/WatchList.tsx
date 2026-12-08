import Container from '../components/Container';
import Page from '../components/Page';
import PageTitle from '../components/PageTitle';
import React from 'react';
import BackButton from '@/components/BackButton';
import PageDescription from '@/components/PageDescription';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectWatchList } from '@/store/movies/movies.selectors';
import { twMerge } from 'tailwind-merge';
import MovieCard from '@/components/MovieCard';
import MoviesListSkeleton from '@/components/MoviesListSkeleton';
import { openModal } from '@/store/modals/modals.slice';
import { useNavigate } from 'react-router-dom';

const WatchListPage = () => {
  const dispatch = useAppDispatch();
  const watchList = useAppSelector(selectWatchList);
  const navigate = useNavigate();
  return (
    <Page>
      <Container id='watchListPage' className='grow'>
        <PageTitle>
          <BackButton cb={() => navigate(-1)} />
          <span className='grow -mt-1'>Watch later</span>
        </PageTitle>

        <PageDescription>Save movies you plan to watch later.</PageDescription>

        {watchList.size
          ? (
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
              {watchList.size
                ? (
                  <>
                    {Array.from(watchList.values()).map(movie => {
                      return <MovieCard key={movie.id} movie={movie} setOpen={() => dispatch(openModal('movie'))} />
                    })}
                  </>
                )
                : <MoviesListSkeleton />
              }
            </div>
          ) : (
            <p className='text-xl font-semibold text-stone-700 text-center mt-10'>Nothing to watch later yet</p>
          )
        }
      </Container>
    </Page>
  )
}

export default WatchListPage;