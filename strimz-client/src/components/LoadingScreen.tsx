import React, { useCallback, useEffect, useState } from 'react';
import Popcorn from "../assets/popcornBucket.png";
import { useAppDispatch, useAppSelector } from '../store/hooks';
import { closeModal } from '../store/modals/modals.slice';
import { useNavigate } from 'react-router-dom';
import BackButton from './BackButton';
import Button from './Button';
import { pauseDownload } from '@/services/movies';
import Progress from './Progress';
import TorrentSteps from './TorrentSteps';
import { selectSocket } from '@/store/socket/socket.selectors';
import {
  describeStatus,
  failureTitle,
  STREAM_STEPS,
  streamStepOf,
  TorrentErrorEvent,
  TorrentFailureReason,
  TorrentStatus,
  TorrentStatusEvent,
} from '@/utils/torrentStatus';

interface LoadingScreenProps {
  hash: string;
  /** Starts the torrent again after a failure */
  onRetry?: () => Promise<unknown> | void;
}

// Still looking for peers after this long: say that it can take a while
const SLOW_HINT_AFTER_MS = 15000;

const LoadingScreen = ({hash, onRetry}: LoadingScreenProps) => {
  const navigate = useNavigate();
  const dispatch = useAppDispatch();
  const socket = useAppSelector(selectSocket);
  const [status, setStatus] = useState<TorrentStatus | null>(null);
  const [error, setError] = useState<{ reason?: TorrentFailureReason; message: string } | null>(null);
  const [startedAt, setStartedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!socket) return;

    const isThisTorrent = (eventHash?: string) => eventHash?.toLowerCase() === hash.toLowerCase();

    const handleStatus = (data: TorrentStatusEvent) => {
      if (!isThisTorrent(data.hash)) return;
      setStatus(data);
    };

    const handleTorrentError = (data: TorrentErrorEvent) => {
      if (!isThisTorrent(data.hash)) return;
      setError({
        reason: data.reason,
        message: data.message || 'No peers responded with this torrent\'s details. Go back and try another source.',
      });
    };

    socket.on('torrentStatus', handleStatus);
    socket.on('torrentError', handleTorrentError);
    return () => {
      socket.off('torrentStatus', handleStatus);
      socket.off('torrentError', handleTorrentError);
    };
  }, [socket, hash]);

  // Elapsed time, while still waiting
  useEffect(() => {
    if (error) return;
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, [error]);

  const handleClose = async () => {
    try {
      await pauseDownload(hash);
    } catch (error) {
      console.error('Failed to pause download:', error);
    }
    dispatch(closeModal('movie'));
    navigate(-1);
  }

  const handleRetry = useCallback(async () => {
    setError(null);
    setStatus(null);
    setStartedAt(Date.now());
    setNow(Date.now());
    try {
      await onRetry?.();
    } catch (retryError) {
      console.error('Failed to start the torrent again:', retryError);
      setError({ reason: 'error', message: "The torrent couldn't be started. Check your connection and try again." });
    }
  }, [onRetry]);

  const elapsedSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const currentStep = status ? streamStepOf(status.stage) : 0;
  const isStillSearching = !error && (!status || status.stage === 'finding-peers') && now - startedAt > SLOW_HINT_AFTER_MS;
  const isDownloadStarting = status?.stage === 'ready';

  return (
    <section className='relative w-full h-[100vh] flex items-center justify-center flex-col'>
      <BackButton cb={handleClose} className='absolute top-1 left-1' />

      <img
        src={Popcorn}
        width={480}
        height={180}
        className='animate-pulse aspect-auto m-auto -z-10 fixed top-0 bottom-0 left-0 right-0 -rotate-[10deg]'
        alt=''
      />

      <div
        role='status'
        aria-live='polite'
        className='absolute bottom-8 flex w-[min(92vw,30rem)] flex-col gap-3 rounded-lg border border-stone-700/70 bg-stone-950/85 px-5 py-4 text-white shadow-2xl backdrop-blur-sm'
      >
        <TorrentSteps steps={STREAM_STEPS} current={currentStep} failed={!!error} />

        {error ? (
          <div className='flex flex-col gap-3 border-t border-stone-800 pt-3'>
            <div>
              <p className='font-semibold text-red-300'>{failureTitle(error.reason)}</p>
              <p className='text-sm text-stone-300'>{error.message}</p>
            </div>
            <div className='flex justify-end gap-2'>
              <Button onClick={handleClose} className='border border-stone-600 bg-transparent hover:bg-stone-800'>
                Go back
              </Button>
              {onRetry && error.reason !== 'no-video' && (
                <Button onClick={handleRetry} className='bg-blue-600 hover:bg-blue-500'>
                  Try again
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className='flex flex-col gap-1 border-t border-stone-800 pt-3'>
            {isDownloadStarting ? (
              <Progress hash={hash} className='mt-0 text-base' withDownloadSpeed />
            ) : (
              <p className='text-sm text-stone-200'>{describeStatus(status, 'stream')}</p>
            )}
            <p className='flex justify-between gap-2 text-xs text-stone-500'>
              <span>
                {isStillSearching
                  ? 'Less popular movies can take a while to find peers.'
                  : status?.peers
                    ? `${status.peers} ${status.peers === 1 ? 'peer' : 'peers'} connected`
                    : ''}
              </span>
              <span className='tabular-nums'>{elapsedSeconds}s</span>
            </p>
          </div>
        )}
      </div>
    </section>
  );
}

export default LoadingScreen;
