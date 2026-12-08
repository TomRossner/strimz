import React, { useEffect, useState } from 'react';
import { twMerge } from 'tailwind-merge';
import { useAppSelector } from '@/store/hooks';
import { selectSettings } from '@/store/settings/settings.selectors';
import { openPopcornGame, PopcornOrigin } from '@/utils/popcornGame';
import Button from '../Button';

interface PlayWhileWaitingButtonProps {
    origin: PopcornOrigin;
    /** Shows only once the wait has lasted this long: a short wait doesn't need a game */
    delayMs?: number;
    className?: string;
}

/** Opens Popcorn Catch. Nothing when the game is turned off in Settings. */
const PlayWhileWaitingButton = ({ origin, delayMs = 3000, className }: PlayWhileWaitingButtonProps) => {
    const { popcornGame } = useAppSelector(selectSettings);
    const [isShown, setIsShown] = useState(delayMs <= 0);

    useEffect(() => {
        if (delayMs <= 0) return;
        const timer = setTimeout(() => setIsShown(true), delayMs);
        return () => clearTimeout(timer);
    }, [delayMs]);

    if (!popcornGame || !isShown) return null;

    return (
        <Button
            onClick={() => openPopcornGame(origin)}
            className={twMerge('gap-2 border border-amber-400/50 bg-amber-400/10 px-3 text-sm text-amber-200 hover:bg-amber-400/20 animate-in fade-in', className)}
        >
            <span aria-hidden>🍿</span>
            Play while you wait
        </Button>
    );
};

export default PlayWhileWaitingButton;
