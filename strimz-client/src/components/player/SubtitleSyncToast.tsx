import React from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { RxCross2 } from 'react-icons/rx';
import { MdCheckCircle } from 'react-icons/md';
import { twMerge } from 'tailwind-merge';
import LoadingIcon from '../LoadingIcon';
import { SubtitleAutoSync } from './useSubtitleAutoSync';

interface SubtitleSyncToastProps {
    autoSync: SubtitleAutoSync;
}

/**
 * Auto-sync's progress and result over the video, in the player's notice style: grey while it
 * listens, green with Undo when it set the delay, amber with Try again when it couldn't tell.
 */
const SubtitleSyncToast = ({ autoSync }: SubtitleSyncToastProps) => {
    const { state, isToastShown } = autoSync;
    const isShown = isToastShown && state.status !== 'idle';

    const border = state.status === 'done'
        ? 'border-green-500/60'
        : state.status === 'failed'
            ? 'border-amber-500/60'
            : 'border-stone-600';

    return (
        <AnimatePresence>
            {isShown && (
                <motion.div
                    key='subtitle-sync'
                    role='status'
                    aria-live='polite'
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0, transition: { duration: 0.15 } }}
                    exit={{ opacity: 0, y: -8, transition: { duration: 0.2 } }}
                    className={twMerge(
                        'pointer-events-auto flex max-w-2xl items-center gap-3 px-3 py-2 rounded-md bg-stone-900/95 border text-sm text-white shadow-lg select-none transition-colors',
                        border,
                    )}
                >
                    {state.status === 'syncing' && (
                        <>
                            <LoadingIcon size={14} />
                            <span className='text-stone-200'>Syncing subtitles…</span>
                        </>
                    )}

                    {state.status === 'done' && (
                        <>
                            <MdCheckCircle className='shrink-0 text-base text-green-400' />
                            <span className='text-green-300'>{state.message}</span>
                            {autoSync.canUndo && (
                                <button
                                    type='button'
                                    onClick={autoSync.undo}
                                    className='shrink-0 text-blue-400 hover:text-blue-300 cursor-pointer'
                                >
                                    Undo
                                </button>
                            )}
                        </>
                    )}

                    {state.status === 'failed' && (
                        <>
                            <span className='text-amber-300'>{state.message}</span>
                            {state.canRetry && (
                                <button
                                    type='button'
                                    onClick={autoSync.sync}
                                    className='shrink-0 text-blue-400 hover:text-blue-300 cursor-pointer'
                                >
                                    Try again
                                </button>
                            )}
                        </>
                    )}

                    {state.status !== 'syncing' && (
                        <button
                            type='button'
                            aria-label='Dismiss'
                            onClick={autoSync.dismissToast}
                            className='shrink-0 text-stone-400 hover:text-white cursor-pointer'
                        >
                            <RxCross2 />
                        </button>
                    )}
                </motion.div>
            )}
        </AnimatePresence>
    );
};

export default SubtitleSyncToast;
