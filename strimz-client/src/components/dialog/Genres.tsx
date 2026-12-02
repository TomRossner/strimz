import React from 'react';

interface GenresProps {
  genres: string[];
}

/** Shared with the loading placeholders in Metadata, so both line up */
export const GENRE_PILL_CLASS = 'inline-flex items-center rounded-full border border-stone-700 bg-stone-900/60 px-2.5 py-0.5 text-xs leading-5';

// Quiet neutral pills: the coloured tags are for quality, genres just describe the movie
const Genres = ({genres = []}: GenresProps) => {
  if (!genres.length) return null;

  return (
    <ul className='mb-3 flex flex-wrap items-center gap-1.5' aria-label='Genres'>
      {genres.map(genre => (
        <li key={genre} className={`${GENRE_PILL_CLASS} select-none text-stone-300`}>
          {genre}
        </li>
      ))}
    </ul>
  )
}

export default Genres;
