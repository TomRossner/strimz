import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { RxCross2 } from 'react-icons/rx';
import { closePopcornGame, dismissPopcornNotice, getPopcornGame, usePopcornGame } from '@/utils/popcornGame';
import Button from '../Button';
import { IoPause, IoPlay, IoVolumeHighOutline, IoVolumeMuteOutline } from 'react-icons/io5';
import PopcornCatch from './PopcornCatch';
import { togglePopcornPause, usePopcornPhase } from './popcornControls';
import { sounds, togglePopcornMuted, usePopcornMuted } from './popcornSounds';

/**
 * Popcorn Catch over the whole app, opened from "Play while you wait". It stays open from the
 * loading screen to the player; when the movie is ready the game pauses and says so.
 */
/** The element shown fullscreen (the player's), or null: only what is inside it can be seen */
const useFullscreenElement = () => {
    const [element, setElement] = useState<Element | null>(() => document.fullscreenElement);
    useEffect(() => {
        const handleChange = () => setElement(document.fullscreenElement);
        document.addEventListener('fullscreenchange', handleChange);
        return () => document.removeEventListener('fullscreenchange', handleChange);
    }, []);
    return element;
};

const PopcornGameOverlay = () => {
    const { open, notice } = usePopcornGame();
    // In fullscreen the game goes inside the fullscreen element, or it would be hidden behind it.
    // Moving it there remounts the game, which keeps its round (paused) like on a close.
    const fullscreenElement = useFullscreenElement();
    const isMuted = usePopcornMuted();
    const phase = usePopcornPhase();
    const pauseLabel = phase === 'playing' ? 'Pause (P)'
        : phase === 'paused' ? 'Keep playing (Space)'
        : phase === 'over' ? 'Play again (Space)'
        : 'Start (Space)';

    // The game's canvas comes in once the dialog has opened: the first one the app shows takes
    // the browser a moment to set up, and during the animation that would make it stutter
    const [isGameShown, setIsGameShown] = useState(false);
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (!open) setIsGameShown(false);
    }

    // The wait is over: heard as well, in case the game has all the attention
    useEffect(() => {
        if (!open || !notice) return;
        if (notice.kind === 'ready') sounds.ready();
        else sounds.failed();
    }, [open, notice]);

    // Escape closes it, before the page under it gets the key (the player would leave fullscreen)
    useEffect(() => {
        if (!open) return;
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopImmediatePropagation();
            closePopcornGame();
        };
        window.addEventListener('keydown', handleKeyDown, true);
        return () => window.removeEventListener('keydown', handleKeyDown, true);
    }, [open]);

    // Opens and closes like the app's other dialogs (see Dialog): it scales up from 80% as it fades
    // in, and back down as it fades out; the backdrop fades with it
    return createPortal(
        <AnimatePresence>
            {open && (
                <motion.div
                    key='popcorn-catch'
                    role='dialog'
                    aria-modal='true'
                    aria-label='Popcorn Catch'
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1, transition: { duration: 0.15 } }}
                    exit={{ opacity: 0, transition: { duration: 0.15 } }}
                    // No cursor while a round is played (the bucket shows where the mouse is); the
                    // buttons show theirs
                    className={`fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm ${phase === 'playing' && !notice ? 'cursor-none' : ''}`}
                >
                    <motion.div
                        initial={{ scale: 0.8, opacity: 0 }}
                        animate={{ scale: 1, opacity: 1, transition: { duration: 0.1 } }}
                        exit={{ scale: 0.8, opacity: 0, transition: { duration: 0.1 } }}
                        onAnimationComplete={() => {
                            if (getPopcornGame().open) setIsGameShown(true);
                        }}
                        className='relative w-[min(92vw,calc((100vh-6rem)*640/420),900px)]'
                    >
                        <div className='mb-2 flex items-center justify-between text-sm text-stone-400'>
                            <span className='flex items-center gap-1.5'>
                                {/* A keycap, like the ones drawn in the game */}
                                <kbd className='inline-flex h-6 min-w-6 items-center justify-center rounded-[5px] border border-white/15 bg-gradient-to-b from-stone-600 to-stone-700 px-1.5 font-sans text-xs font-semibold text-stone-50 shadow-[0_3px_0_#0c0a09]'>
                                    Esc
                                </kbd>
                                to close · your game is kept until you come back
                            </span>
                            <div className='flex items-center gap-2'>
                                <Button
                                    onClick={togglePopcornPause}
                                    // Not focused by a click: Space stays the game's
                                    onMouseDown={(event) => event.preventDefault()}
                                    disabled={!isGameShown || !!notice}
                                    title={pauseLabel}
                                    aria-label={pauseLabel}
                                    className='h-8 w-8 bg-stone-800 p-0 text-lg text-stone-200 hover:bg-stone-700'
                                >
                                    {phase === 'playing' ? <IoPause /> : <IoPlay className='ml-0.5' />}
                                </Button>
                                <Button
                                    onClick={togglePopcornMuted}
                                    // Not focused by a click: Space stays the game's
                                    onMouseDown={(event) => event.preventDefault()}
                                    title={isMuted ? 'Turn the sound on (M)' : 'Mute (M)'}
                                    aria-label={isMuted ? 'Turn the sound on' : 'Mute'}
                                    aria-pressed={isMuted}
                                    className='h-8 w-8 bg-stone-800 p-0 text-lg text-stone-200 hover:bg-stone-700'
                                >
                                    {isMuted ? <IoVolumeMuteOutline /> : <IoVolumeHighOutline />}
                                </Button>
                                <Button
                                    onClick={closePopcornGame}
                                    title='Close the game'
                                    aria-label='Close the game'
                                    className='h-8 w-8 bg-stone-800 p-0 text-lg text-stone-200 hover:bg-stone-700'
                                >
                                    <RxCross2 />
                                </Button>
                            </div>
                        </div>

                        <div className='relative'>
                            {isGameShown ? (
                                <PopcornCatch paused={!!notice} />
                            ) : (
                                // The game's background, the same size, until it comes in
                                <div aria-hidden className='aspect-[640/420] w-full rounded-md bg-gradient-to-b from-stone-800 to-stone-950' />
                            )}

                            {notice && (
                                <div role='status' className='absolute inset-0 flex items-center justify-center rounded-md bg-stone-950/80'>
                                    <div className='flex flex-col items-center gap-4 rounded-md border border-stone-700 bg-stone-900 px-8 py-6 text-center shadow-xl'>
                                        <p className={`font-['Lilita_One',sans-serif] text-3xl tracking-wide ${notice.kind === 'failed' ? 'text-red-300' : 'text-white'}`}>
                                            {notice.message}
                                        </p>
                                        <div className='flex gap-2'>
                                            <Button onClick={dismissPopcornNotice} className='border border-stone-600 bg-transparent px-4 text-white hover:bg-stone-800'>
                                                Keep playing
                                            </Button>
                                            <Button autoFocus onClick={closePopcornGame} className='bg-blue-600 px-4 font-medium text-white hover:bg-blue-500'>
                                                {notice.kind === 'failed' ? 'See what happened' : 'Watch now'}
                                            </Button>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    </motion.div>
                </motion.div>
            )}
        </AnimatePresence>,
        fullscreenElement ?? document.body
    );
};

export default PopcornGameOverlay;
