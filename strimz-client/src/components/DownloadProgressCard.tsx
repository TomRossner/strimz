import React from 'react';
import { motion } from 'framer-motion';
import { BsPause, BsPlay, BsX } from 'react-icons/bs';
import { twMerge } from 'tailwind-merge';
import Button from './Button';
import { formatBytes, formatBytesPerSecond } from '@/utils/bytes';
import { msToReadableTime } from '@/utils/formatTime';

interface DownloadProgressCardProps {
    /** 0 to 1 */
    progress: number;
    done?: boolean;
    paused?: boolean;
    /** Waiting for a download slot (shown instead of "Paused") */
    queued?: boolean;
    /** Shown after the status, e.g. the file being downloaded */
    label?: string;
    /** Bytes downloaded so far */
    downloaded?: number;
    /** Total size, already formatted (e.g. "1.4 GB") */
    totalSize?: string;
    /** Bytes per second */
    speed?: number;
    peers?: number | null;
    /** Milliseconds */
    timeRemaining?: number | null;
    /** Replaces the status (e.g. "Looking for peers" before the download starts) */
    status?: string;
    /** One more line of explanation under the bar */
    note?: string;
    onTogglePause?: () => void;
    /** Shows a cancel button */
    onCancel?: () => void;
    disabled?: boolean;
    className?: string;
}

/**
 * Progress of a torrent download: status, percentage with pause/resume, animated bar, size,
 * speed, peers and time left. Shared by the movie dialog and the Downloads page.
 */
const DownloadProgressCard = ({
    progress,
    done = false,
    paused = false,
    queued = false,
    label,
    downloaded = 0,
    totalSize,
    speed = 0,
    peers,
    timeRemaining,
    status: statusOverride,
    note,
    onTogglePause,
    onCancel,
    disabled = false,
    className,
}: DownloadProgressCardProps) => {
    const percent = Math.min(100, Math.max(0, (progress || 0) * 100));
    const status = statusOverride ?? (done ? 'Download complete' : queued ? 'Queued' : paused ? 'Paused' : 'Downloading');
    const isActive = !done && !paused;

    return (
        <div className={twMerge('rounded-sm bg-stone-900 px-2 py-2', className)}>
            <div className="flex items-center justify-between gap-2 text-xs text-white">
                <span className="truncate">
                    {status}
                    {label ? ` · ${label}` : ''}
                </span>
                <span className="flex shrink-0 items-center gap-1">
                    <span className="tabular-nums">{Math.round(percent)}%</span>
                    {!done && onTogglePause && (
                        <Button
                            title={paused ? 'Resume download' : 'Pause download'}
                            onClick={onTogglePause}
                            disabled={disabled}
                            className='aspect-square h-6 w-6 p-0 hover:bg-stone-700'
                        >
                            {paused ? <BsPlay /> : <BsPause />}
                        </Button>
                    )}
                    {!done && onCancel && (
                        <Button
                            title='Cancel download'
                            onClick={onCancel}
                            disabled={disabled}
                            className='aspect-square h-6 w-6 p-0 hover:bg-red-500/20 hover:text-red-400'
                        >
                            <BsX className='text-base' />
                        </Button>
                    )}
                </span>
            </div>
            <div className="relative mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-stone-800">
                <motion.div
                    className={`h-full ${done ? 'bg-green-400' : paused ? 'bg-blue-300' : 'bg-blue-500'}`}
                    initial={{ width: 0 }}
                    animate={{ width: `${percent}%` }}
                    transition={{ type: 'spring', stiffness: 140, damping: 22 }}
                />
                {isActive && (
                    <motion.div
                        className="absolute inset-y-0 w-1/4 bg-gradient-to-r from-transparent via-white/50 to-transparent"
                        initial={{ x: '-120%' }}
                        animate={{ x: '420%' }}
                        transition={{ repeat: Infinity, duration: 1.35, ease: 'linear' }}
                    />
                )}
            </div>
            <div className="mt-1.5 flex justify-between gap-2 text-xs text-stone-400">
                <span>
                    {formatBytes(downloaded)}
                    {totalSize ? ` / ${totalSize}` : ''}
                </span>
                <span>
                    {done ? 'Done' : queued ? 'Queued' : paused ? 'Paused' : formatBytesPerSecond(speed)}
                </span>
            </div>
            {note && <p className="text-xs text-stone-400">{note}</p>}
            <p className="text-xs text-stone-500">
                {/* Everyone the download is connected to, seeds included (not the torrent list's "downloading") */}
                Connected to {peers || 0} {peers === 1 ? 'peer' : 'peers'}
                {timeRemaining && timeRemaining > 0 && isActive
                    ? ` · ${msToReadableTime(timeRemaining)} left`
                    : ''}
            </p>
        </div>
    );
};

export default DownloadProgressCard;
