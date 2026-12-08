import { motion, TargetAndTransition, useReducedMotion } from 'framer-motion';
import React, { useRef } from 'react';
import { useParentHover } from '@/utils/useParentHover';

/** What an icon does while its menu row is hovered, each fitting what it shows */
const ANIMATIONS = {
    /** A house: hops */
    hop: { y: [0, -4, 0, -1.5, 0], transition: { duration: 0.55, ease: 'easeOut' } },
    /** A star: spins once and twinkles bigger */
    twinkle: { rotate: [0, 144], scale: [1, 1.3, 1.1], transition: { duration: 0.5, ease: 'backOut' } },
    /** A clock: rings like an alarm */
    ring: { rotate: [0, -16, 14, -12, 10, -6, 0], transition: { duration: 0.6, repeat: Infinity, repeatDelay: 0.5 } },
    /** A download arrow: drops into the tray */
    drop: { y: [0, 3, -1, 0], transition: { duration: 0.6, ease: 'easeInOut', repeat: Infinity, repeatDelay: 0.25 } },
    /** History: turns back once, like rewinding */
    rewind: { rotate: [0, -360], transition: { duration: 0.6, ease: 'easeInOut' } },
    /** A list: its lines nudge along */
    nudge: { x: [0, 2.5, 0], scaleX: [1, 1.1, 1], transition: { duration: 0.5, ease: 'easeInOut', repeat: Infinity, repeatDelay: 0.3 } },
    /** A gear: turns while hovered */
    spin: { rotate: [0, 360], transition: { duration: 2.2, ease: 'linear', repeat: Infinity } },
    /** News: pulses, like a badge calling for attention */
    pulse: { scale: [1, 1.25, 1], rotate: [0, 12, 0], transition: { duration: 0.6, ease: 'easeInOut', repeat: Infinity, repeatDelay: 0.3 } },
} satisfies Record<string, TargetAndTransition>;

export type IconAnimation = keyof typeof ANIMATIONS;

const REST: TargetAndTransition = { x: 0, y: 0, rotate: 0, scale: 1, scaleX: 1, transition: { duration: 0.25, ease: 'easeOut' } };

/** An icon that comes alive while the link or button holding it is hovered (or focused) */
const HoverAnimatedIcon = ({ animation, children }: { animation: IconAnimation; children: React.ReactNode }) => {
    const ref = useRef<HTMLSpanElement>(null);
    const isActive = useParentHover(ref);
    const isReducedMotion = useReducedMotion();

    return (
        <motion.span
            ref={ref}
            aria-hidden
            className='inline-flex shrink-0'
            animate={isActive && !isReducedMotion ? ANIMATIONS[animation] : REST}
        >
            {children}
        </motion.span>
    );
};

export default HoverAnimatedIcon;
