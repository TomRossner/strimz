import { QUALITIES } from '../../utils/qualities';
import QualityBadge from '../QualityBadge';
import { Torrent } from '../../utils/types';
import React from 'react';
import { BsInfoCircle } from 'react-icons/bs';
import { MdOutlineHighQuality } from 'react-icons/md';
import { twMerge } from 'tailwind-merge';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip';

const getMovieQualities = (torrents: Torrent[]): string[] => {
    const qualities = new Set<string>();

    if (!torrents || !Array.isArray(torrents)) {
        return [];
    }

    for (const torrent of torrents) {
        if (torrent && torrent.quality) {
            if (!qualities.has(torrent.quality)) {
                qualities.add(torrent.quality);
            }
        }
    }

    return Array.from(qualities);
}

interface QualitySelectorProps {
    torrents: object[];
    handleSelect: (quality: string) => void;
    selected: string;
    idPrefix?: string;
}

const QualitySelector = ({torrents, handleSelect, selected, idPrefix = ''}: QualitySelectorProps) => {
  return (
    <div className='flex flex-col gap-2 w-full'>
        <p className='text-white flex items-center gap-1'>
            <MdOutlineHighQuality className='text-2xl' />
            <span className='flex items-center gap-2'>
                Quality
                <Tooltip delayDuration={200}>
                    <TooltipTrigger className='text-blue-500'>
                        <BsInfoCircle />
                    </TooltipTrigger>
                    <TooltipContent>Higher quality torrents may take more time to load.</TooltipContent>
                </Tooltip>
            </span>
        </p>

        <div className='min-w-fit p-1 w-full rounded-sm text-white flex items-center gap-1'>
            {Array.from(Object.values(QUALITIES))
                .map(q => {
                    const availableQualities = getMovieQualities((torrents || []) as Torrent[]);
                    const isAvailable: boolean = availableQualities.some(qual => qual === q);
                    return (
                        <div key={q} className='flex gap-2 items-center w-fit rounded-md'>
                            <input
                                hidden
                                type="radio"
                                name={`${idPrefix}qualities`}
                                id={`${idPrefix}${q}`}
                                onChange={(ev) => isAvailable ? handleSelect(ev.target.value) : undefined}
                                value={q}
                            />

                            <label
                                htmlFor={`${idPrefix}${q}`}
                                title={isAvailable ? undefined : 'Not available for this movie'}
                                className={twMerge(
                                    'flex cursor-pointer rounded-sm p-0.5 ring-2 ring-transparent transition',
                                    q === selected ? 'ring-white' : 'hover:ring-stone-500',
                                    !isAvailable && 'pointer-events-none opacity-30 grayscale'
                                )}
                            >
                                <QualityBadge quality={q} className='px-2.5 py-1 text-sm' />
                            </label>
                        </div>
                    )
                })
            }
        </div>
    </div>
  )
}

export default QualitySelector;