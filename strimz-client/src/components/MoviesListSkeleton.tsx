import { DEFAULT_FETCH_LIMIT } from '../utils/constants';
import PosterPlaceholder from './PosterPlaceholder';

/** Cards shown while movies load: the same placeholder as a download without a poster */
const MoviesListSkeleton = () => (
  <>
    {[...Array(DEFAULT_FETCH_LIMIT / 2)].map((_, idx: number) => (
      <PosterPlaceholder
        key={idx}
        loading
        className='w-full min-w-[100px] max-w-[200px] md:min-w-[150px] md:max-w-[250px] max-h-[524px] text-4xl'
      />
    ))}
  </>
);

export default MoviesListSkeleton;
