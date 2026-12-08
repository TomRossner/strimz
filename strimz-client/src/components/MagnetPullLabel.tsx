import { motion, useReducedMotion } from 'framer-motion';
import React, { useRef } from 'react';
import MagnetIcon from './MagnetIcon';
import { useParentHover } from '@/utils/useParentHover';

/** How far the nearest letter is pulled toward the magnet (px): less than the gap, so it never touches it */
const PULL = 5;
/** The farthest letter is pulled this much less (a share of PULL): the word stretches toward the magnet */
const FALLOFF = 0.6;
/** Between one letter starting to move and the next (s): the nearest letters go first */
const STAGGER = 0.018;

/**
 * A magnet and its label, for a button: while the button is hovered (or focused from the
 * keyboard), the magnet turns its poles to the label and buzzes, and pulls the letters in, the
 * nearest first, leaning toward it. Let go, they spring back. Listens to its own button.
 */
const MagnetPullLabel = ({ text, iconSize = '1.5em' }: { text: string; iconSize?: string }) => {
    const ref = useRef<HTMLSpanElement>(null);
    const isActive = useParentHover(ref);
    const isReducedMotion = useReducedMotion();
    const isPulling = isActive && !isReducedMotion;


    const letters = [...text];

    return (
        <span ref={ref} className='flex items-center gap-2'>
            <motion.span
                className='flex shrink-0'
                // Its poles point up and to the right: a quarter turn more points them at the label
                animate={isPulling ? { rotate: 40, x: [0, -0.6, 0.6, -0.6, 0] } : { rotate: 0, x: 0 }}
                transition={isPulling
                    ? { rotate: { type: 'spring', stiffness: 300, damping: 14 }, x: { duration: 0.18, repeat: Infinity, delay: 0.25 } }
                    : { type: 'spring', stiffness: 300, damping: 18 }}
            >
                <MagnetIcon width={iconSize} height={iconSize} />
            </motion.span>

            <span className='sr-only'>{text}</span>
            <span aria-hidden className='flex whitespace-pre'>
                {letters.map((letter, index) => (
                    <motion.span
                        key={index}
                        className='inline-block origin-bottom-left'
                        animate={isPulling
                            ? { x: -PULL * (1 - FALLOFF * index / Math.max(1, letters.length - 1)), skewX: 10 }
                            : { x: 0, skewX: 0 }}
                        transition={{
                            type: 'spring',
                            stiffness: isPulling ? 420 : 260,
                            damping: isPulling ? 16 : 9,
                            // Pulled: the nearest first. Let go: the farthest first, flung back
                            delay: (isPulling ? index : letters.length - 1 - index) * STAGGER,
                        }}
                    >
                        {letter}
                    </motion.span>
                ))}
            </span>
        </span>
    );
};

export default MagnetPullLabel;
