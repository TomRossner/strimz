import React from 'react';
import { twMerge } from 'tailwind-merge';
import { useAppSelector } from '@/store/hooks';
import { selectActiveDownloadsCount } from '@/store/downloads/downloads.selectors';

/** How many downloads are running, next to the Downloads links. Renders nothing when none are. */
const DownloadsCountBadge = ({ className }: { className?: string }) => {
    const count = useAppSelector(selectActiveDownloadsCount);
    if (!count) return null;

    const label = `${count} active download${count === 1 ? '' : 's'}`;
    // pb-0.5: digits have no descender, so centred by the line box they sit 1px low
    return (
        <span
            title={label}
            aria-label={label}
            className={twMerge('inline-flex h-4.5 min-w-4.5 shrink-0 items-center justify-center rounded-full bg-blue-600 px-1 pb-0.5 text-[11px] font-semibold leading-none tabular-nums text-white', className)}
        >
            {count > 99 ? '99+' : count}
        </span>
    );
};

export default DownloadsCountBadge;
