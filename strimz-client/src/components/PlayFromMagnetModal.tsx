import React, { ChangeEvent, FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { isAxiosError, isCancel } from 'axios';
import Dialog from './Dialog';
import { useAppDispatch, useAppSelector } from '@/store/hooks';
import { selectPlayFromMagnetModal } from '@/store/modals/modals.selectors';
import CloseButton from './CloseButton';
import { closeModal, openModal } from '@/store/modals/modals.slice';
import Button from './Button';
import PageDescription from './PageDescription';
import { selectSettings } from '@/store/settings/settings.selectors';
import { selectSocket } from '@/store/socket/socket.selectors';
import { getTorrentData } from '@/services/movies';
import { setExternalTorrent, setPendingMagnet } from '@/store/movies/movies.slice';
import { selectPendingMagnet } from '@/store/movies/movies.selectors';
import LoadingIcon from './LoadingIcon';
import TorrentSteps from './TorrentSteps';
import { IoWarningOutline } from 'react-icons/io5';
import { MdContentPaste } from 'react-icons/md';
import { MAGNET_REGEX } from '@/utils/constants';
import {
    describeStatus,
    failureTitle,
    MAGNET_STEPS,
    magnetStepOf,
    MagnetStatusEvent,
    TorrentFailureReason,
    TorrentStatus,
} from '@/utils/torrentStatus';

// The server gives up after 45s and says why; this only covers a server that never answers
const CLIENT_TIMEOUT_MS = 60000;

type LookupError = { reason: TorrentFailureReason; message: string };

const newRequestId = () => (
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`
);

/** Turns a failed lookup into a reason and a message the user can act on */
const toLookupError = (error: unknown): LookupError => {
    if (isAxiosError(error)) {
        const data = error.response?.data as { error?: string; reason?: TorrentFailureReason } | undefined;
        if (data?.error) return { reason: data.reason || 'error', message: data.error };
        if (error.code === 'ECONNABORTED') {
            return { reason: 'timeout', message: 'The server took too long to answer. Try again.' };
        }
        if (!error.response) {
            return { reason: 'error', message: "Couldn't reach the Strimz server. Try again in a moment." };
        }
    }
    return { reason: 'error', message: 'An error occurred while fetching the torrent details. Try again.' };
};

const PlayFromMagnetModal = () => {
    const isOpen = useAppSelector(selectPlayFromMagnetModal);
    const dispatch = useAppDispatch();

    const settings = useAppSelector(selectSettings);
    const socket = useAppSelector(selectSocket);

    const inputRef = useRef<HTMLInputElement>(null);

    const pendingMagnet = useAppSelector(selectPendingMagnet);
    const [magnetLink, setMagnetLink] = useState<string>('');
    const [isLoading, setIsLoading] = useState<boolean>(false);
    const [status, setStatus] = useState<TorrentStatus | null>(null);
    const [error, setError] = useState<LookupError | null>(null);
    const [startedAt, setStartedAt] = useState(0);
    const [now, setNow] = useState(0);

    // The lookup in progress: its id (to match progress events) and a way to stop it
    const requestIdRef = useRef<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        if (isOpen && pendingMagnet) {
            setMagnetLink(pendingMagnet);
            dispatch(setPendingMagnet(''));
        }
    }, [isOpen, pendingMagnet, dispatch]);

    // Progress of the lookup, sent by the server as it finds peers and the torrent's details
    useEffect(() => {
        if (!socket) return;

        const handleStatus = (data: MagnetStatusEvent) => {
            if (data.requestId !== requestIdRef.current) return;
            setStatus(data);
        };

        socket.on('magnetStatus', handleStatus);
        return () => {
            socket.off('magnetStatus', handleStatus);
        };
    }, [socket]);

    // Elapsed time while looking
    useEffect(() => {
        if (!isLoading) return;
        const interval = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(interval);
    }, [isLoading]);

    const stopLookup = useCallback(() => {
        requestIdRef.current = null;
        abortRef.current?.abort();
        abortRef.current = null;
    }, []);

    const handleChange = (ev: ChangeEvent<HTMLInputElement>) => {
        setMagnetLink(ev.target.value);
        setError(null); // Clear error when user types
        setStatus(null);
    }

    // The input has no right-click menu: this pastes the clipboard's text in its place
    const handlePaste = async () => {
        try {
            // Through the main process; the web clipboard API if that fails (e.g. a main process
            // started before the handler existed)
            const raw = await window.electronAPI.readClipboardText().catch(() => navigator.clipboard.readText());
            const text = raw.trim();
            if (!text) return;
            setMagnetLink(text);
            setError(null);
            setStatus(null);
            inputRef.current?.focus();
        } catch (err) {
            console.error('Failed to read the clipboard', err);
        }
    }

    const fetchTorrentDetails = useCallback(async (link: string) => {
        if (!link) return;

        if (!settings.downloadsFolderPath) {
            setError({ reason: 'error', message: 'Choose a downloads folder in Settings first.' });
            return;
        }

        stopLookup();
        const requestId = newRequestId();
        const controller = new AbortController();
        requestIdRef.current = requestId;
        abortRef.current = controller;

        setIsLoading(true);
        setError(null);
        setStatus(null);
        setStartedAt(Date.now());
        setNow(Date.now());

        try {
            const { data: { hash, title, imdbCode } } = await getTorrentData(link, settings.downloadsFolderPath, {
                sid: socket?.id,
                requestId,
                signal: controller.signal,
                timeout: CLIENT_TIMEOUT_MS,
            });
            if (requestIdRef.current !== requestId) return;

            dispatch(setExternalTorrent({ hash, title, imdbCode }));
            dispatch(closeModal('playFromMagnet'));
            dispatch(openModal('playTorrentPrompt'));
        } catch (lookupError) {
            // Stopped by the user, or replaced by a newer lookup: nothing to report
            if (isCancel(lookupError) || requestIdRef.current !== requestId) return;
            console.error('Failed to fetch the torrent details:', lookupError);
            // Shown in this dialog, where the link can be corrected. Not the app-wide error,
            // which would cover the whole app for a bad link.
            setError(toLookupError(lookupError));
        } finally {
            if (requestIdRef.current === requestId) {
                requestIdRef.current = null;
                abortRef.current = null;
            }
            setIsLoading((loading) => (abortRef.current ? loading : false));
        }
    }, [settings.downloadsFolderPath, socket?.id, dispatch, stopLookup]);

    const handleSubmit = (ev: FormEvent<HTMLFormElement>) => {
        ev.preventDefault();
        fetchTorrentDetails(magnetLink);
    };

    const handleStop = () => {
        stopLookup();
        setIsLoading(false);
        setStatus(null);
    };

    const handleClose = () => {
        stopLookup();
        dispatch(closeModal('playFromMagnet'));
    };

    useEffect(() => {
        if (isOpen && inputRef.current) {
            inputRef.current.focus();
        }

        return () => {
            // Closing the dialog stops a lookup still running on the server
            stopLookup();
            setMagnetLink('');
            setIsLoading(false);
            setStatus(null);
            setError(null);
        }
    }, [isOpen, stopLookup]);

    const showProgress = isLoading || !!error;
    const elapsedSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
    const canRetry = !!error && error.reason !== 'invalid' && MAGNET_REGEX.test(magnetLink);

  return (
    <Dialog isOpen={isOpen} size='medium' title='Play from Magnet Link' className='flex-col px-2'>
        <CloseButton onClose={handleClose} className='md:flex absolute p-1 text-base' />
        <PageDescription className='self-start mb-1 text-stone-400'>A magnet link is a URL that lets you download files from peers using BitTorrent, based on a unique file hash.</PageDescription>

        <form onSubmit={handleSubmit} className='flex w-full items-center flex-col gap-3 py-3'>
            <label htmlFor="magnetLink" className='self-start text-white'>Enter magnet link:</label>
            <div className='flex w-full items-stretch'>
            <input
                type="text"
                name="magnetLink"
                id="magnetLink"
                readOnly={isLoading}
                disabled={isLoading}
                ref={inputRef}
                placeholder="Paste a magnet link (magnet:?xt=...)"
                value={magnetLink}
                onChange={handleChange}
                className='bg-white rounded-l-sm px-2 py-0.5 text-black w-full outline-none placeholder:text-sm placeholder:italic disabled:text-slate-400'
            />
            <Button
                type='button'
                title='Paste'
                aria-label='Paste magnet link'
                onClick={handlePaste}
                disabled={isLoading}
                className='bg-gray-50 hover:bg-blue-400 hover:text-white text-stone-800 p-1 text-xl rounded-l-none border-l border-stone-200 disabled:bg-gray-200'
            >
                <MdContentPaste />
            </Button>
            </div>

            {magnetLink && !MAGNET_REGEX.test(magnetLink) && (
                <p className='flex items-center gap-2 text-yellow-300 px-2 italic rounded-sm w-full text-sm font-normal'>
                    <IoWarningOutline className='text-lg' />
                    Invalid magnet link. Make sure it starts with "magnet:?xt=urn:btih:" and includes a valid hash.
                </p>
            )}

            {showProgress && (
                <div role='status' aria-live='polite' className='flex w-full flex-col gap-3 rounded-md border border-stone-700 bg-stone-950/60 p-3'>
                    <TorrentSteps
                        steps={MAGNET_STEPS}
                        current={status ? magnetStepOf(status.stage) : 0}
                        failed={!!error}
                    />

                    {error ? (
                        <div className='border-t border-stone-800 pt-2'>
                            <p className='font-semibold text-red-300'>{failureTitle(error.reason)}</p>
                            <p className='text-sm text-stone-300'>{error.message}</p>
                        </div>
                    ) : (
                        <div className='flex justify-between gap-3 border-t border-stone-800 pt-2 text-sm'>
                            <span className='text-stone-200'>{describeStatus(status, 'magnet')}</span>
                            <span className='shrink-0 tabular-nums text-xs text-stone-500'>{elapsedSeconds}s</span>
                        </div>
                    )}
                </div>
            )}

            <div className='flex w-full items-center justify-end gap-1'>
                {isLoading ? (
                    <>
                        <Button disabled className='gap-2 w-1/3 disabled:text-white disabled:bg-blue-300'>
                            <LoadingIcon size={20} /> Searching...
                        </Button>
                        <Button type='button' onClick={handleStop} className='hover:bg-stone-600'>
                            Stop
                        </Button>
                    </>
                ) : (
                    <>
                        {canRetry ? (
                            <Button
                                type='button'
                                onClick={() => fetchTorrentDetails(magnetLink)}
                                className='bg-blue-500 hover:bg-blue-400 w-1/3'
                            >
                                Try again
                            </Button>
                        ) : (
                            <Button
                                type='submit'
                                disabled={!MAGNET_REGEX.test(magnetLink)}
                                className='bg-blue-500 hover:bg-blue-400 w-1/3 disabled:text-white disabled:bg-blue-300 disabled:hover:bg-blue-300'
                            >
                                Submit
                            </Button>
                        )}
                        <Button type='button' onClick={handleClose} className='hover:bg-stone-600'>
                            Cancel
                        </Button>
                    </>
                )}
            </div>
        </form>
    </Dialog>
  )
}

export default PlayFromMagnetModal;
