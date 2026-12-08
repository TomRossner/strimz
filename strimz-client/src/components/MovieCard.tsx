import React from 'react';
import { qualityTiers } from '../utils/qualities';
import QualityBadge from './QualityBadge';
import YearBadge from './YearBadge';
import { Torrent } from '../utils/types';
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { setSelectedMovie } from '../store/movies/movies.slice';
import Button from './Button';
import { selectFavorites } from '@/store/movies/movies.selectors';

export type Movie = {
  id: string;
  title: string;
  slug: string;
  year: number;
  rating?: number;
  runtime?: number;
  genres: string[];
  summary: string;
  yt_trailer_code: string;
  language: string;
  background_image: string;
  background_image_original: string;
  small_cover_image: string;
  medium_cover_image: string;
  large_cover_image: string;
  torrents: object[];
  description_full?: string;
  imdb_code: string;
  /** Showing in theatres (set by the server); such a movie may have no torrents yet */
  in_theatres?: boolean;
}

type Props = {
  movie: Movie;
  setOpen: () => void;
}

// A movie counts as new for this long after its newest torrent was uploaded
const NEW_FOR_MS = 14 * 24 * 60 * 60 * 1000;
// ...and only if it came out recently: this year or last year. An old film uploaded last week
// ("Recently added" has them) is newly added, not new.
const NEW_RELEASE_YEARS = 1;

const isRecentRelease = (year: unknown) => {
  const released = Number(year);
  return Number.isFinite(released) && released >= new Date().getFullYear() - NEW_RELEASE_YEARS;
};

/** When the movie's newest torrent was uploaded (ms), or 0 if unknown */
const newestUpload = (torrents: Torrent[]) => torrents.reduce((latest, t) => {
  const time = t.date_uploaded_unix
    ? t.date_uploaded_unix * 1000
    : Date.parse((t.date_uploaded || '').replace(' ', 'T'));
  return Number.isFinite(time) && time > latest ? time : latest;
}, 0);

const TAG_CLASS = 'select-none rounded-sm border bg-black/70 px-1.5 py-0.5 text-xs font-semibold uppercase leading-none tracking-wide backdrop-blur-sm';

const MovieCard = ({ movie, setOpen }: Props) => {
  const {
    id,
    title,
    large_cover_image,
    medium_cover_image,
    small_cover_image,
    torrents,
  } = movie;

  const dispatch = useAppDispatch();
  const favorites = useAppSelector(selectFavorites);

  const handleClick = () => {
    dispatch(setSelectedMovie(movie));
    setOpen();
  };

  const canStream = Array.isArray(torrents) && torrents.length > 0;
  // The best quality the movie comes in (the dialog lists them all)
  const bestTier = canStream ? qualityTiers((torrents as Torrent[]).map(t => t.quality))[0] : undefined;
  // In theatres and nothing to stream yet
  const isInTheatres = !!movie.in_theatres && !canStream;
  // A recent film that just became available to stream
  const uploadedAt = canStream ? newestUpload(torrents as Torrent[]) : 0;
  const isNew = uploadedAt > 0 && Date.now() - uploadedAt < NEW_FOR_MS && isRecentRelease(movie.year);

  return (
    <Button
      key={id}
      onClick={handleClick}
      className={`
        relative
        flex-col
        aspect-[2/3]
        min-w-[100px]
        max-w-[200px]
        md:min-w-[150px]
        md:max-w-[250px]
        w-full
        overflow-hidden
        max-h-[524px]
        duration-150
        hover:scale-[1.04]
        hover:border
        ${favorites?.has(movie.slug) && "border-2 border-yellow-300"}
        ${favorites?.has(movie.slug) ? "hover:border-yellow-300" : "hover:border-gray-300"}
        p-0
      `}
    >
      {isNew && (
        <span
          title={`Added ${new Date(uploadedAt).toLocaleDateString()}`}
          className={`absolute z-[5] top-1.5 left-1.5 border-emerald-400 text-emerald-300 ${TAG_CLASS}`}
        >
          New
        </span>
      )}
      {isInTheatres && (
        <span
          title="In theatres now, not available to stream yet"
          className={`absolute z-[5] top-1.5 right-1.5 border-stone-300 text-stone-100 ${TAG_CLASS}`}
        >
          In theatres
        </span>
      )}
      {bestTier && <QualityBadge quality={bestTier} className="absolute z-[5] top-1.5 right-1.5" />}
      <YearBadge year={movie.year} className="absolute z-[5] bottom-1.5 left-1.5" />
      {(large_cover_image || medium_cover_image || small_cover_image) && (
        <img
          src={large_cover_image || medium_cover_image || small_cover_image || undefined}
          alt={title}
          width={250}
          height={375}
          className="opacity-80 hover:opacity-100 transition-all w-full h-full object-cover"
          onError={(e) => {
            const target = e.target as HTMLImageElement;
            if (target.src !== medium_cover_image && medium_cover_image) {
              target.src = medium_cover_image;
            } else if (target.src !== small_cover_image && small_cover_image) {
              target.src = small_cover_image;
            }
          }}
        />
      )}
    </Button>
  )
}

export default MovieCard;