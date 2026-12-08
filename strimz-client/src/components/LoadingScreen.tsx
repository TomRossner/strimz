import React, { useCallback, useEffect, useState } from 'react';
import Popcorn from "../assets/popcornBucket.png";
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { closeModal } from '../store/modals/modals.slice';
import { useNavigate } from 'react-router-dom';
import BackButton from './BackButton';
import Button from './Button';
import { pauseDownload } from '@/services/movies';
import { selectSocket } from '@/store/socket/socket.selectors';
import { formatBytesPerSecond } from '@/utils/bytes';
import { DownloadProgressData } from '@/utils/types';
import throttle from 'lodash.throttle';
import { usePopcornWait } from '@/utils/popcornGame';
import PlayWhileWaitingButton from './popcorn/PlayWhileWaitingButton';
import {
  BUFFERING_STEP,
  failureTitle,
  STREAM_STEPS,
  streamStepOf,
  TorrentErrorEvent,
  TorrentFailureReason,
  TorrentStatus,
  TorrentStatusEvent,
} from '@/utils/torrentStatus';

interface LoadingScreenProps {
  /** The torrent being started. Without one (a file from disk), only the image and a short line show. */
  hash?: string | null;
  /**
   * connecting: the torrent is being started (watch page).
   * buffering: it is downloading, and the player waits for enough of the movie to play.
   */
  phase?: 'connecting' | 'buffering';
  /** Starts the torrent again after a failure */
  onRetry?: () => Promise<unknown> | void;
  /** Replaces the default back action (pause the download, go back) */
  onBack?: () => Promise<unknown> | void;
  /** The player couldn't play what was downloaded */
  playbackError?: string;
}

// Still looking for peers after this long: say that it can take a while
const SLOW_HINT_AFTER_MS = 15000;
// Still buffering after this long: say why it may take longer
const SLOW_BUFFERING_AFTER_MS = 30000;

type Download = Pick<DownloadProgressData, 'progress' | 'speed' | 'peers'>;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The wait from "Play" until the movie plays: the popcorn bucket, and the steps under it */
const LoadingScreen = ({ hash, phase = 'connecting', onRetry, onBack, playbackError }: LoadingScreenProps) => {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const socket = useAppSelector(selectSocket);
  const [status, setStatus] = useState<TorrentStatus | null>(null);
  const [download, setDownload] = useState<Download | null>(null);
  const [torrentError, setTorrentError] = useState<{ reason?: TorrentFailureReason; message: string } | null>(null);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  const isBuffering = phase === 'buffering';
  const error = playbackError
    ? { reason: 'no-video' as TorrentFailureReason, title: "This movie couldn't be played", message: playbackError }
    : torrentError && { ...torrentError, title: failureTitle(torrentError.reason) };

  useEffect(() => {
    if (!socket || !hash) return;

    const isThisTorrent = (eventHash?: string) => eventHash?.toLowerCase() === hash.toLowerCase();

    const handleStatus = (data: TorrentStatusEvent) => {
      if (!isThisTorrent(data.hash)) return;
      setStatus(data);
    };

    const handleTorrentError = (data: TorrentErrorEvent) => {
      if (!isThisTorrent(data.hash)) return;
      setTorrentError({
        reason: data.reason,
        message: data.message || 'No peers responded with this torrent\'s details. Go back and try another source.',
      });
    };

    // At most twice a second, like the download speed everywhere else in the app
    const updateDownload = throttle((data: DownloadProgressData) => {
      setDownload({ progress: data.progress ?? 0, speed: data.speed ?? 0, peers: data.peers ?? 0 });
    }, 500);

    const handleProgress = (data: DownloadProgressData) => {
      if (!isThisTorrent(data.hash)) return;
      updateDownload(data);
    };

    socket.on('torrentStatus', handleStatus);
    socket.on('torrentError', handleTorrentError);
    socket.on('downloadProgress', handleProgress);
    return () => {
      socket.off('torrentStatus', handleStatus);
      socket.off('torrentError', handleTorrentError);
      socket.off('downloadProgress', handleProgress);
      updateDownload.cancel();
    };
  }, [socket, hash]);

  // Elapsed time, while still waiting
  const hasError = !!error;
  useEffect(() => {
    if (hasError) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [hasError]);

  const handleClose = async () => {
    if (onBack) {
      await onBack();
      return;
    }
    if (hash) {
      try {
        await pauseDownload(hash);
      } catch (error) {
        console.error('Failed to pause download:', error);
      }
    }
    dispatch(closeModal('movie'));
    navigate(-1);
  }

  const handleRetry = useCallback(async () => {
    setTorrentError(null);
    setStatus(null);
    setStartedAt(Date.now());
    setNow(Date.now());
    try {
      await onRetry?.();
    } catch (retryError) {
      console.error('Failed to start the torrent again:', retryError);
      setTorrentError({ reason: 'error', message: "The torrent couldn't be started. Check your connection and try again." });
    }
  }, [onRetry]);

  // An open Popcorn Catch says when this wait is over, or that it failed. A failure still counts as
  // waiting: the movie isn't ready, the screen only shows the error until "Try again" or "Go back".
  usePopcornWait(!!hash, { failed: !!error });

  const elapsed = now - startedAt;
  const currentStep = isBuffering ? BUFFERING_STEP : status ? streamStepOf(status.stage) : 0;
  const peers = download?.peers || status?.peers || 0;

  const headline = error
    ? error.title
    : isBuffering ? 'Starting soon' : 'Getting your movie ready';

  // One short line: the step in progress, then what's useful to know about it
  const statusLine = [
    `${STREAM_STEPS[currentStep]}...`,
    isBuffering && !!download?.speed && formatBytesPerSecond(download.speed),
    peers > 0 && plural(peers, 'peer'),
  ].filter(Boolean).join('  ·  ');

  // Only once it's slow
  const hint = isBuffering
    ? elapsed > SLOW_BUFFERING_AFTER_MS && 'Few people are sharing this one, so it may take a minute.'
    : (!status || status.stage === 'finding-peers') && elapsed > SLOW_HINT_AFTER_MS && 'Less popular movies take longer to find peers.';

  return (
    <section className='relative flex h-[100vh] w-full flex-col items-center justify-center overflow-hidden px-4 py-8'>
      <BackButton cb={handleClose} className='absolute top-1 left-1 z-10' />

      {/* The loading indicator: as big as the window allows, with the status kept short under it */}
      <img
        src={Popcorn}
        alt=''
        draggable={false}
        className={`h-[min(58vh,560px)] w-auto shrink-0 -rotate-[10deg] select-none ${error ? 'opacity-50 grayscale' : 'animate-pulse'}`}
      />

      <div role='status' aria-live='polite' className='relative mt-3 flex w-[min(92vw,28rem)] flex-col items-center gap-3 text-center text-white'>
        <h2 className={`text-2xl font-semibold ${error ? 'text-red-300' : ''}`}>{headline}</h2>

        {error ? (
          <>
            <p className='text-sm text-stone-300'>{error.message}</p>
            <div className='mt-1 flex justify-center gap-2'>
              <Button onClick={handleClose} className='border border-stone-600 bg-transparent hover:bg-stone-800'>
                Go back
              </Button>
              {onRetry && error.reason !== 'no-video' && (
                <Button onClick={handleRetry} className='bg-blue-600 hover:bg-blue-500'>
                  Try again
                </Button>
              )}
            </div>
          </>
        ) : hash ? (
          <>
            {/* The steps as a row of segments: done, in progress, still to come */}
            <ol className='flex w-56 gap-1.5' aria-label={`Step ${currentStep + 1} of ${STREAM_STEPS.length}`}>
              {STREAM_STEPS.map((step, index) => (
                <li
                  key={step}
                  title={step}
                  aria-current={index === currentStep ? 'step' : undefined}
                  className={`h-1 flex-1 rounded-full transition-colors duration-300 ${
                    index < currentStep ? 'bg-stone-200' : index === currentStep ? 'animate-pulse bg-blue-500' : 'bg-stone-700'
                  }`}
                >
                  <span className='sr-only'>{step}</span>
                </li>
              ))}
            </ol>
            <p className='max-w-full truncate text-sm text-stone-300' title={statusLine}>{statusLine}</p>
            {/* Out of the flow, under the status: what shows up later doesn't move the page */}
            <div className='absolute inset-x-0 top-full mt-3 flex flex-col items-center gap-3'>
              {hint && <p className='text-xs text-stone-500'>{hint}</p>}
              <PlayWhileWaitingButton origin='player' />
            </div>
          </>
        ) : (
          <p className='text-sm text-stone-300'>Opening the file...</p>
        )}
      </div>
    </section>
  );
}

export default LoadingScreen;
