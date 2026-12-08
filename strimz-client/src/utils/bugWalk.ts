import { animate, AnimationPlaybackControls, MotionValue } from 'framer-motion';

/**
 * The walking bug's ways (the menu's "Report a bug" and the bug report page): walking stretch by
 * stretch with stops, passing under letters (lifting them) or over them (pressing them down).
 */

/** Walking speed (px/s) */
export const BUG_SPEED = 90;
/** The chance the bug climbs over a letter rather than squeezing under it */
const OVER_CHANCE = 0.35;
/** The chance it stops for a moment at a point of its way, and for how long (s) */
const STOP_CHANCE = 0.12;
const STOP_MIN = 0.3;
const STOP_MAX = 1.3;
/** How long it takes to turn to a new heading (s) */
const TURN = 0.12;
/** How far a letter is lifted by the bug passing under it (px) and tilted away (deg) */
const LIFT = 4;
const TILT = 10;
/** How far a letter is pressed down by the bug walking over it (px), and squashed (share) */
const PRESS = 1.5;
const SQUASH = 0.12;
/** Letters feel the bug this far beyond their own half width (px) */
const REACH = 7;

export type Point = { x: number; y: number };

export type BugLetter = {
    el: HTMLElement;
    /** Its middle, and the glyphs' top, in the walk's own pixels */
    x: number;
    y: number;
    top: number;
    half: number;
    height: number;
    /** The bug climbs over it this time (rather than under) */
    isOver: boolean;
};

export const random = (min: number, max: number) => min + Math.random() * (max - min);

export const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** The heading from one point to the next (the bug's head is at its icon's top), the shortest way round from the last */
export const headingTo = (from: Point, to: Point, previous: number) => {
    let angle = (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI + 90;
    while (angle - previous > 180) angle -= 360;
    while (angle - previous < -180) angle += 360;
    return angle;
};

/** The letters among these elements (spaces aside), placed from `origin`'s top left corner */
export const measureLetters = (elements: HTMLElement[], origin: DOMRect): BugLetter[] =>
    elements.flatMap((el) => {
        if (!el.textContent?.trim()) return [];
        const box = el.getBoundingClientRect();
        if (!box.width) return [];
        return [{
            el,
            x: box.left + box.width / 2 - origin.left,
            y: box.top + box.height / 2 - origin.top,
            // Roughly the glyphs' top: the box is the whole line's height
            top: box.top + box.height * 0.22 - origin.top,
            half: box.width / 2,
            height: box.height,
            isOver: false,
        }];
    });

/** Through a run of letters, in order: under most of them, over some (decided afresh each time) */
export const letterRoute = (letters: BugLetter[]): Point[] => {
    const points: Point[] = [];
    for (const letter of letters) {
        letter.isOver = Math.random() < OVER_CHANCE;
        if (letter.isOver) {
            // Up its near side, over its top, down the far side
            points.push(
                { x: letter.x - letter.half, y: letter.y },
                { x: letter.x, y: letter.top + random(0, 2) },
                { x: letter.x + letter.half, y: letter.y },
            );
        } else {
            points.push({ x: letter.x + random(-1, 1), y: letter.y + random(-2, 2) });
        }
    }
    return points;
};

/**
 * Moves the letters for the bug at (x, y): the one it's under is lifted and tilted away, the one
 * it's on is pressed down. True when it's on top of one.
 */
export const pushLetters = (letters: BugLetter[], x: number, y: number) => {
    let isOnTop = false;
    for (const letter of letters) {
        const dx = x - letter.x;
        const near = Math.abs(y - letter.y) < letter.height / 2
            ? Math.max(0, 1 - Math.abs(dx) / (letter.half + REACH))
            : 0;
        if (letter.isOver) {
            if (near > 0.3) isOnTop = true;
            letter.el.style.transform = near ? `translateY(${near * PRESS}px) scaleY(${1 - near * SQUASH})` : '';
        } else {
            letter.el.style.transform = near ? `translateY(${-near * LIFT}px) rotate(${-Math.sign(dx) * near * TILT}deg)` : '';
        }
    }
    return isOnTop;
};

export const settleLetters = (letters: BugLetter[]) => {
    for (const letter of letters) letter.el.style.transform = '';
};

export type BugMotion = { x: MotionValue<number>; y: MotionValue<number>; rotate: MotionValue<number> };

/** A walk that can be called off: stops the stretch under way */
export type BugWalk = {
    isStopped: boolean;
    controls: AnimationPlaybackControls[];
    /** Its legs going (walking) or still (stopped for a moment) */
    onMoving: (isMoving: boolean) => void;
};

export const stopWalk = (walk: BugWalk) => {
    walk.isStopped = true;
    walk.controls.forEach((control) => control.stop());
};

/**
 * Walks the bug along the points, stretch by stretch: it turns, walks, and now and then stops a
 * moment before going on. `offset` turns a point into the bug's motion values (its own origin).
 */
export const walkAlong = async (
    walk: BugWalk,
    motion: BugMotion,
    points: Point[],
    offset: Point = { x: 0, y: 0 },
    { canStop = true, speed = BUG_SPEED }: { canStop?: boolean; speed?: number } = {},
) => {
    let from = { x: motion.x.get() + offset.x, y: motion.y.get() + offset.y };
    for (let i = 0; i < points.length && !walk.isStopped; i++) {
        const to = points[i];
        const length = Math.hypot(to.x - from.x, to.y - from.y);
        if (length < 0.5) continue;
        const duration = length / speed;
        walk.controls = [
            animate(motion.rotate, headingTo(from, to, motion.rotate.get()), { duration: Math.min(TURN, duration) }),
            animate(motion.x, to.x - offset.x, { duration, ease: 'linear' }),
            animate(motion.y, to.y - offset.y, { duration, ease: 'linear' }),
        ];
        await Promise.all(walk.controls);
        from = to;
        if (walk.isStopped) return;
        if (canStop && i < points.length - 1 && Math.random() < STOP_CHANCE) {
            walk.onMoving(false);
            await wait(random(STOP_MIN, STOP_MAX));
            if (walk.isStopped) return;
            walk.onMoving(true);
        }
    }
};
