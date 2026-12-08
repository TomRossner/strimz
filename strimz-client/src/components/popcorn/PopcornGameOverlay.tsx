import React, { useEffect } from 'react';
import { RxCross2 } from 'react-icons/rx';
import { closePopcornGame, dismissPopcornNotice, usePopcornGame } from '@/utils/popcornGame';
import Button from '../Button';
import { IoVolumeHighOutline, IoVolumeMuteOutline } from 'react-icons/io5';
import PopcornCatch from './PopcornCatch';
import { sounds, togglePopcornMuted, usePopcornMuted } from './popcornSounds';

/**
 * Popcorn Catch over the whole app, opened from "Play while you wait". It stays open from the
 * loading screen to the player; when the movie is ready the game pauses and says so.
 */
const PopcornGameOverlay = () => {
    const { open, notice } = usePopcornGame();
    const isMuted = usePopcornMuted();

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

    if (!open) return null;

    return (
        <div
            role='dialog'
            aria-modal='true'
            aria-label='Popcorn Catch'
            className='fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm'
        >
            <div className='relative w-[min(92vw,calc((100vh-6rem)*640/420),900px)]'>
                <div className='mb-2 flex items-center justify-between text-sm text-stone-400'>
                    <span>Esc to close · your game is kept until you come back</span>
                    <div className='flex items-center gap-2'>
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
                    <PopcornCatch paused={!!notice} />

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
            </div>
        </div>
    );
};

export default PopcornGameOverlay;
