import React from 'react';
import { twMerge } from 'tailwind-merge';
import { WatchedSubtitle } from '@/services/library';
import { resolveCountryCode } from '@/utils/detectLanguage';
import { subtitleLanguageName } from '@/utils/languages';
import Flag from './Flag';
import WithTooltip from './WithTooltip';

/**
 * The subtitles a watched movie resumes with, on its card: the language's flag, or "CC" for a file
 * without a known language (or a language without a flag). Nothing when it was watched without.
 */
const SubtitleBadge = ({ subtitle, className }: { subtitle?: WatchedSubtitle | null; className?: string }) => {
    if (!subtitle) return null;

    const lang = subtitle.lang?.trim().toLowerCase() || '';
    const label = lang ? `${subtitleLanguageName(lang)} subtitles` : 'Subtitles';
    const country = lang ? resolveCountryCode(lang) : null;

    const text = (
        <WithTooltip label={label}>
            <span className='select-none rounded-[3px] border border-white/40 bg-black/75 px-1 py-px text-[10px] font-bold leading-none tracking-wide text-white'>
                {lang ? lang.toUpperCase() : 'CC'}
            </span>
        </WithTooltip>
    );

    return (
        <span className={twMerge('absolute z-10 bottom-2.5 left-1.5 flex', className)}>
            <Flag code={country} title={label} fallback={text} className='h-[14px] w-[21px] rounded-[2px] object-cover shadow-md ring-1 ring-black/50' />
        </span>
    );
};

export default SubtitleBadge;
