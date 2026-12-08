import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import React, { useEffect, useRef, useState } from 'react';
import { twMerge } from 'tailwind-merge';
import { useParentHover } from '@/utils/useParentHover';

type Kernel = {
    id: number;
    /** Where it lands, sideways from the bucket (px) */
    x: number;
    /** How high it pops before falling (px) */
    peak: number;
    /** How far below the bucket's top it falls (px) */
    fall: number;
    rotate: number;
    size: number;
    duration: number;
};

const POP_EVERY_MS = 160;
/** Kernels popped at once when the pointer arrives */
const FIRST_BURST = 3;
const MAX_KERNELS = 14;

let nextId = 0;
const random = (min: number, max: number) => min + Math.random() * (max - min);

const makeKernel = (): Kernel => ({
    id: nextId++,
    x: random(-34, 34),
    peak: random(22, 46),
    fall: random(10, 26),
    rotate: random(-280, 280),
    size: random(7, 11),
    duration: random(0.75, 1.05),
});

/** One popped kernel: a cream puff with a buttery shade */
const KernelShape = ({ size }: { size: number }) => (
    <svg width={size} height={size} viewBox='0 0 20 20' aria-hidden>
        <circle cx='7' cy='8' r='5' fill='#fde68a' />
        <circle cx='13' cy='7' r='5' fill='#fffbeb' />
        <circle cx='10' cy='13' r='5.5' fill='#fff7e0' />
        <circle cx='6' cy='12' r='3.5' fill='#fffbeb' />
        <circle cx='14' cy='12' r='3.5' fill='#fef3c7' />
    </svg>
);

/**
 * The 🍿 icon of a button: while the button is hovered (or focused from the keyboard), popcorn
 * pops out of the bucket and falls around it. Listens to its own button, so any button can use it.
 */
const PoppingPopcornIcon = ({ className }: { className?: string }) => {
    const ref = useRef<HTMLSpanElement>(null);
    const isActive = useParentHover(ref);
    const [kernels, setKernels] = useState<Kernel[]>([]);
    const isReducedMotion = useReducedMotion();


    useEffect(() => {
        if (!isActive || isReducedMotion) return;
        const pop = (count: number) => setKernels((current) =>
            [...current, ...Array.from({ length: count }, makeKernel)].slice(-MAX_KERNELS));
        pop(FIRST_BURST);
        const timer = setInterval(() => pop(1), POP_EVERY_MS);
        return () => clearInterval(timer);
    }, [isActive, isReducedMotion]);

    const remove = (id: number) => setKernels((current) => current.filter((kernel) => kernel.id !== id));

    return (
        <span
            ref={ref}
            aria-hidden
            className={twMerge('relative flex size-[1.5em] shrink-0 items-center justify-center text-[1.2em] leading-none', className)}
        >
            <motion.span
                className='inline-block origin-bottom'
                animate={isActive && !isReducedMotion ? { rotate: [0, -8, 8, -5, 5, 0], scale: 1.12 } : { rotate: 0, scale: 1 }}
                transition={isActive ? { rotate: { duration: 0.5, repeat: Infinity, repeatDelay: 0.4 }, scale: { duration: 0.15 } } : { duration: 0.15 }}
            >
                🍿
            </motion.span>

            {/* From the bucket's top: up in an arc, then down, spinning and fading */}
            <span className='pointer-events-none absolute left-1/2 top-[0.15em] z-10'>
                <AnimatePresence>
                    {kernels.map((kernel) => (
                        <motion.span
                            key={kernel.id}
                            className='absolute -translate-x-1/2 -translate-y-1/2 drop-shadow-[0_1px_1px_rgba(0,0,0,0.5)]'
                            initial={{ x: 0, y: 0, scale: 0.3, opacity: 0, rotate: 0 }}
                            animate={{
                                x: [0, kernel.x * 0.6, kernel.x],
                                y: [0, -kernel.peak, kernel.fall],
                                scale: [0.3, 1, 0.9],
                                opacity: [0, 1, 1, 0],
                                rotate: kernel.rotate,
                            }}
                            transition={{
                                duration: kernel.duration,
                                ease: 'linear',
                                x: { duration: kernel.duration, ease: 'linear' },
                                y: { duration: kernel.duration, times: [0, 0.4, 1], ease: ['easeOut', 'easeIn'] },
                                opacity: { duration: kernel.duration, times: [0, 0.1, 0.75, 1] },
                            }}
                            onAnimationComplete={() => remove(kernel.id)}
                        >
                            <KernelShape size={kernel.size} />
                        </motion.span>
                    ))}
                </AnimatePresence>
            </span>
        </span>
    );
};

export default PoppingPopcornIcon;
