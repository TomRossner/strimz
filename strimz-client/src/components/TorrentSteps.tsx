import React from 'react';
import { BsCheckLg, BsXLg } from 'react-icons/bs';
import { twMerge } from 'tailwind-merge';
import LoadingIcon from './LoadingIcon';

interface TorrentStepsProps {
    steps: string[];
    /** Index of the step in progress */
    current: number;
    /** The current step failed */
    failed?: boolean;
    className?: string;
}

/** Checklist of the steps to start a torrent: done, in progress (or failed), still to come */
const TorrentSteps = ({ steps, current, failed = false, className }: TorrentStepsProps) => (
    <ol className={twMerge('flex flex-col gap-1.5 text-sm', className)}>
        {steps.map((label, index) => {
            const isDone = index < current;
            const isCurrent = index === current;

            return (
                <li
                    key={label}
                    aria-current={isCurrent ? 'step' : undefined}
                    className={twMerge(
                        'flex items-center gap-2.5 transition-colors duration-200',
                        isDone && 'text-stone-300',
                        isCurrent && (failed ? 'text-red-400' : 'text-white font-medium'),
                        !isDone && !isCurrent && 'text-stone-500'
                    )}
                >
                    <span className='flex h-5 w-5 shrink-0 items-center justify-center'>
                        {isDone ? (
                            <span className='flex h-4 w-4 items-center justify-center rounded-full bg-green-500 text-[10px] text-white'>
                                <BsCheckLg />
                            </span>
                        ) : isCurrent ? (
                            failed ? (
                                <span className='flex h-4 w-4 items-center justify-center rounded-full bg-red-500 text-[9px] text-white'>
                                    <BsXLg />
                                </span>
                            ) : (
                                <LoadingIcon size={16} />
                            )
                        ) : (
                            <span className='h-3 w-3 rounded-full border border-stone-500' />
                        )}
                    </span>
                    {label}
                </li>
            );
        })}
    </ol>
);

export default TorrentSteps;
