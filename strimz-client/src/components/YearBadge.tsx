import React from 'react';
import { twMerge } from 'tailwind-merge';
import WithTooltip from './WithTooltip';

/**
 * A movie's release year on its card, so the films of a series can be told apart and watched in
 * order. Nothing without a year.
 */
const YearBadge = ({ year, className }: { year?: number | string | null; className?: string }) => {
    if (!(Number(year) > 0)) return null;

    return (
        <WithTooltip label={`Released in ${year}`}>
            <span
                className={twMerge(
                    'select-none rounded-sm border border-stone-400/60 bg-black/70 px-1.5 py-0.5 text-xs font-semibold leading-none tracking-wide text-stone-100 tabular-nums backdrop-blur-sm',
                    className,
                )}
            >
                {year}
            </span>
        </WithTooltip>
    );
};

export default YearBadge;
