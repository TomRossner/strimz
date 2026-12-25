import { useEffect, useRef, useState } from 'react';
import { twMerge } from 'tailwind-merge';
import { MdCast, MdCastConnected, MdRefresh } from 'react-icons/md';
import Button from '../Button';
import LoadingIcon from '../LoadingIcon';
import type { CastSession } from './useCastSession';

/** How long the search runs before the list says nothing was found */
const NOTHING_FOUND_AFTER_MS = 8000;

interface CastMenuProps {
    cast: CastSession;
    /** The panel opened or closed: the controls lift above the subtitles while it is open */
    onOpenChange?: (open: boolean) => void;
    /** Another panel of the controls opened: this one closes */
    closeSignal?: number;
}

/** The Cast button of the player's controls, and its list of TVs */
const CastMenu = ({ cast, onOpenChange, closeSignal }: CastMenuProps) => {
    const [isOpen, setIsOpen] = useState(false);
    const [searchedLong, setSearchedLong] = useState(false);
    /** Each retry gives the search its time again */
    const [retries, setRetries] = useState(0);
    /** The list shrinks away from the mouse on a retry: it stays open until the retry is over */
    const isRetrying = retries > 0 && !searchedLong;
    const closeTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
    const { devices, status, isCasting, isStarting, listDevices, retrySearch, startCast, stopCast } = cast;

    const setOpen = (open: boolean) => {
        setIsOpen(open);
        onOpenChange?.(open);
    };

    useEffect(() => {
        if (closeSignal) {
            setIsOpen(false);
            onOpenChange?.(false);
        }
        // Only when another panel opens
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [closeSignal]);

    // The list stays fresh while it shows
    useEffect(() => {
        listDevices(isOpen);
        if (!isOpen) return;
        return () => listDevices(false);
    }, [isOpen, listDevices]);

    useEffect(() => {
        if (!isOpen) {
            setRetries(0);
            return;
        }
        setSearchedLong(false);
        const timer = setTimeout(() => setSearchedLong(true), NOTHING_FOUND_AFTER_MS);
        return () => clearTimeout(timer);
    }, [isOpen, retries]);

    useEffect(() => () => {
        if (closeTimeout.current) clearTimeout(closeTimeout.current);
    }, []);

    const stop = (event: React.SyntheticEvent) => event.stopPropagation();

    return (
        <>
            <Button
                title={isCasting ? `Casting to ${status?.deviceName || 'a TV'}` : 'Cast to a TV'}
                onClick={(event) => {
                    stop(event);
                    setOpen(!isOpen);
                }}
                className='w-9 h-9 bg-transparent aspect-square justify-center p-0 text-white hover:bg-stone-800'
            >
                {isCasting
                    ? <MdCastConnected className='text-xl text-blue-400' />
                    : <MdCast className='text-xl' />}
            </Button>

            <div
                onClick={stop}
                onMouseEnter={() => {
                    if (closeTimeout.current) clearTimeout(closeTimeout.current);
                    closeTimeout.current = null;
                }}
                onMouseLeave={() => {
                    if (isRetrying) return;
                    closeTimeout.current = setTimeout(() => {
                        setOpen(false);
                        closeTimeout.current = null;
                    }, 2500);
                }}
                className={twMerge(`
                    absolute
                    w-[300px]
                    flex
                    flex-col
                    gap-2
                    py-2
                    px-3
                    z-50
                    right-0
                    bottom-[120%]
                    rounded-sm
                    bg-stone-800
                    border
                    border-stone-600
                    shadow-2xl
                    shadow-black
                    text-white
                    transition-all
                    duration-150
                    ${isOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'}
                `)}
            >
                <div className='flex items-center justify-between gap-2'>
                    <p className='text-start text-base'>Cast to a TV</p>
                    {/* Still looking: more TVs may show up */}
                    {isOpen && !searchedLong && devices.length > 0 && (
                        <span title='Looking for more TVs' className='flex'>
                            <LoadingIcon size={14} />
                        </span>
                    )}
                    {searchedLong && (
                        <button
                            type='button'
                            title='Look for TVs again'
                            aria-label='Look for TVs again'
                            onClick={() => {
                                setSearchedLong(false);
                                setRetries((count) => count + 1);
                                retrySearch();
                            }}
                            className='shrink-0 cursor-pointer rounded-sm p-1 text-stone-300 hover:bg-stone-700 hover:text-white'
                        >
                            <MdRefresh className='text-lg' />
                        </button>
                    )}
                </div>

                {isCasting && (
                    <div className='flex items-center justify-between gap-2 rounded-sm bg-stone-900/60 px-2 py-1.5 text-sm'>
                        <span className='truncate text-stone-200'>Playing on {status?.deviceName}</span>
                        <button
                            type='button'
                            onClick={() => void stopCast()}
                            className='shrink-0 cursor-pointer rounded-sm bg-stone-700 px-2 py-1 text-xs font-medium text-blue-400 hover:bg-stone-600 hover:text-blue-300'
                        >
                            Stop casting
                        </button>
                    </div>
                )}

                <div className='flex flex-col gap-1'>
                    {devices.map((device) => {
                        const isCurrent = isCasting && status?.deviceId === device.id;
                        return (
                            <button
                                key={device.id}
                                type='button'
                                disabled={isStarting || isCurrent}
                                onClick={() => void startCast(device)}
                                className={twMerge(`
                                    flex items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm cursor-pointer
                                    bg-stone-700 hover:bg-stone-600 disabled:cursor-default disabled:hover:bg-stone-700
                                    ${isCurrent ? 'text-blue-400' : 'text-stone-100'}
                                `)}
                            >
                                {isCurrent ? <MdCastConnected className='shrink-0' /> : <MdCast className='shrink-0' />}
                                <span className='flex min-w-0 flex-col'>
                                    <span className='truncate'>{device.name}</span>
                                    <span className='truncate text-xs text-stone-400'>{device.model}</span>
                                </span>
                            </button>
                        );
                    })}
                </div>

                {isStarting && (
                    <p className='flex items-center gap-2 text-sm text-stone-300'>
                        <LoadingIcon size={14} />
                        Connecting to the TV…
                    </p>
                )}

                {!devices.length && (
                    searchedLong ? (
                        <p className='text-start text-xs leading-relaxed text-stone-300'>
                            No TV found. Make sure it's turned on and connected to the same network as this
                            computer. If Windows asked whether to allow Strimz on your network, allow it on
                            private networks. A VPN can also hide the TV.
                        </p>
                    ) : (
                        <p className='flex items-center gap-2 text-sm text-stone-300'>
                            <LoadingIcon size={14} />
                            Looking for TVs…
                        </p>
                    )
                )}
            </div>
        </>
    );
};

export default CastMenu;
