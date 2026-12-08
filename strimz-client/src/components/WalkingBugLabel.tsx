import { animate, motion, useMotionValue, useReducedMotion } from 'framer-motion';
import React, { useEffect, useRef, useState } from 'react';
import { MdBugReport } from 'react-icons/md';
import { useParentHover } from '@/utils/useParentHover';
import { BugWalk, letterRoute, measureLetters, pushLetters, settleLetters, stopWalk, walkAlong } from '@/utils/bugWalk';
import BugText from './BugText';

/** How far inside the row's edges it walks round (px) */
const EDGE_INSET = 6;
/** Above the letters for the bug walking over them, under them otherwise */
const Z_OVER = 30;
const Z_UNDER = 10;

/**
 * "Report a bug", whose bug walks about the row while it's hovered (or focused): behind the
 * label, nudging each letter up and aside as it squeezes under it, now and then climbing over one
 * (pressing it down), stopping a moment here and there, then round the row's edge and home, a new
 * way each round. Let go, it runs home and the letters settle.
 */
const WalkingBugLabel = ({ text, iconClassName }: { text: string; iconClassName?: string }) => {
    const rootRef = useRef<HTMLSpanElement>(null);
    const slotRef = useRef<HTMLSpanElement>(null);
    const bugRef = useRef<HTMLSpanElement>(null);
    const textRef = useRef<HTMLSpanElement>(null);
    const isActive = useParentHover(rootRef);
    const isReducedMotion = useReducedMotion();
    const isWalking = isActive && !isReducedMotion;
    /** Walking (legs going), not stopped or home */
    const [isMoving, setIsMoving] = useState(false);

    const x = useMotionValue(0);
    const y = useMotionValue(0);
    const rotate = useMotionValue(0);

    useEffect(() => {
        const slot = slotRef.current;
        const row = rootRef.current?.closest('a, button');
        if (!isWalking || !slot || !row || !textRef.current) return;

        const origin = slot.getBoundingClientRect();
        // The motion values move the bug from its own spot: points are from the slot's corner
        const home = { x: origin.width / 2, y: origin.height / 2 };
        const letters = measureLetters([...textRef.current.querySelectorAll<HTMLElement>('[data-bug-letter]')], origin);
        const walk: BugWalk = { isStopped: false, controls: [], onMoving: setIsMoving };

        const react = () => {
            const isOnTop = pushLetters(letters, home.x + x.get(), home.y + y.get());
            if (bugRef.current) bugRef.current.style.zIndex = String(isOnTop ? Z_OVER : Z_UNDER);
        };
        const unsubscribe = [x.on('change', react), y.on('change', react)];

        const walkRounds = async () => {
            while (!walk.isStopped) {
                const rowBox = row.getBoundingClientRect();
                const right = rowBox.right - origin.left - EDGE_INSET;
                const left = rowBox.left - origin.left + EDGE_INSET;
                const top = rowBox.top - origin.top + EDGE_INSET / 2;
                const bottom = rowBox.bottom - origin.top - EDGE_INSET / 2;
                // Across the label, round the row's far end, back along its bottom, up its near side and home
                await walkAlong(walk, { x, y, rotate }, [
                    ...letterRoute(letters),
                    { x: right, y: home.y }, { x: right, y: bottom }, { x: left, y: bottom }, { x: left, y: top }, home,
                ], home);
            }
        };

        setIsMoving(true);
        walkRounds();

        return () => {
            stopWalk(walk);
            unsubscribe.forEach((off) => off());
            setIsMoving(false);
            settleLetters(letters);
            // Home, and the letters settle
            for (const value of [x, y, rotate]) animate(value, 0, { duration: 0.35, ease: 'easeOut' });
        };
    }, [isWalking, x, y, rotate]);

    return (
        <span ref={rootRef} className='flex items-center gap-2'>
            <span ref={slotRef} aria-hidden className='relative inline-flex shrink-0'>
                {/* Keeps the bug's place in the row while it's away */}
                <MdBugReport className='invisible' />
                <motion.span
                    ref={bugRef}
                    className='pointer-events-none absolute inset-0 flex'
                    style={{ x, y, rotate, zIndex: Z_UNDER }}
                >
                    <BugLegs isMoving={isMoving}><MdBugReport className={iconClassName} /></BugLegs>
                </motion.span>
            </span>
            <BugText ref={textRef} text={text} />
        </span>
    );
};

/** The bug's waddle while it walks, quicker running */
export const BugLegs = ({ isMoving, isRunning = false, children }: { isMoving: boolean; isRunning?: boolean; children: React.ReactNode }) => (
    <motion.span
        className='flex drop-shadow-[0_1px_1px_rgba(0,0,0,0.6)]'
        animate={isMoving ? { rotate: [-9, 9] } : { rotate: 0 }}
        transition={isMoving ? { duration: isRunning ? 0.06 : 0.14, repeat: Infinity, repeatType: 'mirror' } : { duration: 0.2 }}
    >
        {children}
    </motion.span>
);

export default WalkingBugLabel;
