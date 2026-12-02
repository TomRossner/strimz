import React from 'react';
import { twMerge } from 'tailwind-merge';
import { QualityTier, qualityTier } from '@/utils/qualities';

// Outlined: a coloured border and text on a dark see-through fill, readable over posters
// and on coloured rows alike. 4K, the best, is gold.
const TIER_COLORS: Record<QualityTier, string> = {
    '4K': 'border-amber-400 text-amber-300',
    '1080p': 'border-violet-400 text-violet-300',
    '720p': 'border-sky-400 text-sky-300',
    '480p': 'border-stone-400 text-stone-300',
    '3D': 'border-rose-400 text-rose-300',
};

type Props = {
    /** A torrent quality as YTS gives it ("2160p", "1080p.x265", "720p"...) or a tier ("4K") */
    quality: string;
    className?: string;
};

const QualityBadge = ({ quality, className = '' }: Props) => {
    const tier = qualityTier(quality);
    return (
        <span
            className={twMerge(
                'inline-block shrink-0 select-none rounded-sm border bg-black/70 px-1.5 py-0.5 text-xs font-semibold leading-none tracking-wide backdrop-blur-sm',
                tier ? TIER_COLORS[tier] : 'border-stone-500 text-stone-300',
                className
            )}
        >
            {tier ?? quality}
        </span>
    );
};

export default QualityBadge;
