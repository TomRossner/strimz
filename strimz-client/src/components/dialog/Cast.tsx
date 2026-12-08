import React, { useEffect, useState } from 'react';
import { Movie } from '../MovieCard';
import { getMovieCast, CastMember, DirectorMember, WriterMember } from '@/services/movies';
import Button from '../Button';

interface CastProps {
  movie: Movie;
}

/** How many of the cast, in billing order, get a portrait: the rest are listed */
const TOP_BILLED = 4;

/**
 * A dark shadow hugging the letters, for text at the top of the panel, where the movie's backdrop
 * shows through: light text then reads on it whether the backdrop is light or dark
 */
const ON_BACKDROP = '[text-shadow:0_0_2px_rgb(0_0_0/0.9),0_1px_3px_rgb(0_0_0/0.9),0_0_10px_rgb(0_0_0/0.6)]';
/** The credit labels ("Directed by", "Starring") */
const LABEL_CLASS = `text-xs font-medium text-stone-200 ${ON_BACKDROP}`;

const tmdbImage = (path: string, size: 'w92' | 'w185') => `https://image.tmdb.org/t/p/${size}${path}`;

const initialsOf = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part.charAt(0).toUpperCase()).join('');

/** A photo, or the person's initials when there's none (or it fails to load) */
const Photo = ({ name, path, size, className }: { name: string; path?: string; size: 'w92' | 'w185'; className: string }) => {
  const [failed, setFailed] = useState(false);
  const src = path && !failed ? tmdbImage(path, size) : null;

  return (
    <span className={`flex shrink-0 items-center justify-center overflow-hidden bg-stone-800 font-medium text-stone-400 ${className}`}>
      {src ? (
        <img src={src} alt='' loading='lazy' onError={() => setFailed(true)} className='h-full w-full object-cover' />
      ) : (
        <span aria-hidden>{initialsOf(name)}</span>
      )}
    </span>
  );
};

/** "Directed by" and its people, like a title card */
const CreditLine = ({ label, people }: { label: string; people: { name: string; profile_path?: string }[] }) => (
  <div className='flex flex-col gap-1.5 @md:flex-row @md:gap-4'>
    <dt className={`shrink-0 @md:w-24 @md:pt-1.5 ${LABEL_CLASS}`}>{label}</dt>
    <dd className='flex flex-wrap gap-x-5 gap-y-2'>
      {people.map((person, index) => (
        <span key={`${person.name}-${index}`} className='flex items-center gap-2'>
          <Photo name={person.name} path={person.profile_path} size='w92' className='size-7 rounded-full text-[10px]' />
          <span className={`text-sm text-stone-100 ${ON_BACKDROP}`}>{person.name}</span>
        </span>
      ))}
    </dd>
  </div>
);

const Cast = ({ movie }: CastProps) => {
  const [cast, setCast] = useState<CastMember[]>([]);
  const [directors, setDirectors] = useState<DirectorMember[]>([]);
  const [writers, setWriters] = useState<WriterMember[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [hasFailed, setHasFailed] = useState(false);
  // Bumped by "Try again"
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!movie?.imdb_code) {
      setCast([]);
      setDirectors([]);
      setWriters([]);
      setIsLoading(false);
      return;
    }

    let cancelled = false;

    const fetchCast = async () => {
      setIsLoading(true);
      setHasFailed(false);
      try {
        const data = await getMovieCast(movie.imdb_code);
        if (cancelled) return;
        setCast(Array.isArray(data?.cast) ? data.cast.filter((member) => member?.name) : []);
        setDirectors(Array.isArray(data?.directors) ? data.directors.filter((member) => member?.name) : []);
        setWriters(Array.isArray(data?.writers) ? data.writers.filter((member) => member?.name) : []);
      } catch {
        if (cancelled) return;
        setHasFailed(true);
        setCast([]);
        setDirectors([]);
        setWriters([]);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    fetchCast();
    return () => {
      cancelled = true;
    };
  }, [movie?.imdb_code, attempt]);

  if (isLoading) return <CastSkeleton />;

  if (hasFailed) {
    return (
      <div className='flex flex-col items-start gap-3 px-1 py-4'>
        <p className='text-sm text-stone-300'>The cast couldn&apos;t be loaded. Check your connection and try again.</p>
        <Button onClick={() => setAttempt((count) => count + 1)} className='bg-stone-800 px-3 text-sm hover:bg-stone-700'>
          Try again
        </Button>
      </div>
    );
  }

  const hasCrew = directors.length > 0 || writers.length > 0;
  if (!cast.length && !hasCrew) {
    return <p className='px-1 py-4 text-sm text-stone-400'>No cast or crew is listed for this movie.</p>;
  }

  const topBilled = cast.slice(0, TOP_BILLED);
  const supporting = cast.slice(TOP_BILLED);

  return (
    // Laid out by the panel's width (a container), not the window's: the dialog's panel is narrower
    <div className='@container h-full min-h-0 overflow-y-auto overflow-x-hidden px-1 py-2'>
      {hasCrew && (
        <dl className={`flex flex-col gap-3 ${cast.length ? 'mb-5 border-b border-stone-800 pb-5' : ''}`}>
          {directors.length > 0 && <CreditLine label='Directed by' people={directors} />}
          {writers.length > 0 && <CreditLine label='Written by' people={writers} />}
        </dl>
      )}

      {cast.length > 0 && (
        <section aria-labelledby='cast-heading'>
          <h3 id='cast-heading' className={`mb-3 ${LABEL_CLASS}`}>Starring</h3>

          {/* Top billing: portraits */}
          <ul className='grid grid-cols-2 gap-x-3 gap-y-4 @xs:grid-cols-4'>
            {topBilled.map((member, index) => (
              <li key={`${member.name}-${index}`} className='flex min-w-0 flex-col'>
                <Photo name={member.name} path={member.profile_path} size='w185' className='aspect-[2/3] w-full rounded-md text-2xl' />
                <span className='mt-2 text-sm font-medium leading-snug text-white line-clamp-2'>{member.name}</span>
                {member.character_name && (
                  <span className='mt-0.5 text-xs leading-snug text-stone-400 line-clamp-2'>{member.character_name}</span>
                )}
              </li>
            ))}
          </ul>

          {/* The rest of the cast, in billing order */}
          {supporting.length > 0 && (
            <ul className='mt-5 grid gap-x-6 gap-y-3 @md:grid-cols-2'>
              {supporting.map((member, index) => (
                <li key={`${member.name}-${index}`} className='flex min-w-0 items-center gap-3'>
                  <Photo name={member.name} path={member.profile_path} size='w92' className='size-10 rounded-full text-xs' />
                  <span className='flex min-w-0 flex-col'>
                    <span className='truncate text-sm text-stone-100'>{member.name}</span>
                    {member.character_name && (
                      <span className='truncate text-xs text-stone-400'>{member.character_name}</span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
};

/** The tab's shape while it loads */
const CastSkeleton = () => (
  <div role='status' aria-label='Loading the cast' className='@container flex flex-col gap-5 px-1 py-2 motion-safe:animate-pulse'>
    <div className='flex flex-col gap-3 border-b border-stone-800 pb-5'>
      {[0, 1].map((row) => (
        <div key={row} className='flex items-center gap-4'>
          <span className='h-3 w-20 rounded-sm bg-stone-800' />
          <span className='size-7 rounded-full bg-stone-800' />
          <span className='h-3 w-32 rounded-sm bg-stone-800' />
        </div>
      ))}
    </div>
    <div className='grid grid-cols-2 gap-3 @xs:grid-cols-4'>
      {Array.from({ length: TOP_BILLED }, (_, index) => (
        <div key={index} className='flex flex-col gap-2'>
          <span className='aspect-[2/3] w-full rounded-md bg-stone-800' />
          <span className='h-3 w-3/4 rounded-sm bg-stone-800' />
          <span className='h-2.5 w-1/2 rounded-sm bg-stone-800/70' />
        </div>
      ))}
    </div>
  </div>
);

export default Cast;
