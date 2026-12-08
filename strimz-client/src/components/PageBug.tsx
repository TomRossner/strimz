import { animate, motion, useMotionValue, useReducedMotion } from 'framer-motion';
import React, { useEffect, useRef, useState } from 'react';
import { MdBugReport } from 'react-icons/md';
import { BugLetter, BugWalk, letterRoute, measureLetters, Point, pushLetters, random, settleLetters, stopWalk, wait, walkAlong } from '@/utils/bugWalk';
import { BugLegs } from './WalkingBugLabel';

/** Under the page's content (hidden by what it walks behind), or over everything */
const Z_UNDER = 0;
const Z_OVER = 30;
/** What the bug walks through, besides text: the page's boxes (fields, buttons, panels) */
const ELEMENTS = 'textarea, input:not([hidden]), button, label, [data-bug-area]';
/** The chance it walks on top of a box rather than behind it */
const OVER_ELEMENT_CHANCE = 0.45;
/** How far from the page's edges it keeps (px) */
const MARGIN = 10;
/** Running away when clicked: how fast (px/s), and how far it gets from the pointer (px) */
const FLEE_SPEED = 480;
const FLEE_DISTANCE = 260;
/** A hiding place must be at least this big (px) to cover the bug */
const HIDEOUT_MIN_SIZE = 26;
/** Creeping up to peek out (px/s) */
const PEEK_SPEED = 35;

type Box = { left: number; top: number; right: number; bottom: number };

const boxIn = (el: Element, origin: DOMRect): Box => {
    const box = el.getBoundingClientRect();
    return { left: box.left - origin.left, top: box.top - origin.top, right: box.right - origin.left, bottom: box.bottom - origin.top };
};

const isInside = (point: Point, box: Box) =>
    point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;

/**
 * A bug that roams the page it's in: through its text letter by letter (under most letters,
 * lifting them, over some, pressing them down), across its fields and buttons (behind them, out
 * of sight, or on top), and about the page in between, stopping now and then. Put it first in a
 * positioned container whose other children sit above it (z-index): it walks "behind" them.
 * Clicked (when it's in sight), it runs off and hides behind a box away from the pointer, waits,
 * peeks out from an edge (now and then ducking back for a second look), then comes out and roams on.
 */
const PageBug = ({ className }: { className?: string }) => {
    const bugRef = useRef<HTMLSpanElement>(null);
    const isReducedMotion = useReducedMotion();
    const [isMoving, setIsMoving] = useState(false);
    const [isRunning, setIsRunning] = useState(false);
    /** Set by the effect: makes the bug run off from a point (the click) */
    const fleeRef = useRef<(from: Point) => void>(() => {});

    const x = useMotionValue(0);
    const y = useMotionValue(0);
    const rotate = useMotionValue(0);

    useEffect(() => {
        // The page: the bug's clipping layer is in it
        const page = bugRef.current?.parentElement?.parentElement;
        if (isReducedMotion || !page) return;

        let walk: BugWalk = { isStopped: false, controls: [], onMoving: setIsMoving };
        // What the bug is crossing now: the letters it moves, or the box it's over or under
        let letters: BugLetter[] = [];
        let crossing: { box: Box; isOver: boolean } | null = null;

        const react = () => {
            const at = { x: x.get(), y: y.get() };
            let isOnTop = pushLetters(letters, at.x, at.y);
            if (crossing && isInside(at, crossing.box)) isOnTop = crossing.isOver;
            if (bugRef.current) bugRef.current.style.zIndex = String(isOnTop ? Z_OVER : Z_UNDER);
        };
        const unsubscribe = [x.on('change', react), y.on('change', react)];

        const somewhere = (): Point => {
            const box = page.getBoundingClientRect();
            return { x: random(MARGIN, box.width - MARGIN), y: random(MARGIN, box.height - MARGIN) };
        };

        /** Through a text, letter by letter, from either end */
        const throughText = async (walk: BugWalk, text: Element) => {
            const origin = page.getBoundingClientRect();
            const found = measureLetters([...text.querySelectorAll<HTMLElement>('[data-bug-letter]')], origin);
            if (!found.length) return;
            if (Math.random() < 0.4) found.reverse();
            const route = letterRoute(found);
            await walkAlong(walk, { x, y, rotate }, [route[0]]);
            letters = found;
            await walkAlong(walk, { x, y, rotate }, route);
            settleLetters(letters);
            letters = [];
        };

        /** Across a box, in at one side and out at the other, behind it or on top */
        const acrossElement = async (walk: BugWalk, el: Element) => {
            const box = boxIn(el, page.getBoundingClientRect());
            if (box.right - box.left < 4) return;
            const isLeftToRight = Math.random() < 0.5;
            const y1 = random(box.top, box.bottom);
            const y2 = random(box.top, box.bottom);
            const start = { x: isLeftToRight ? box.left - 8 : box.right + 8, y: y1 };
            const end = { x: isLeftToRight ? box.right + 8 : box.left - 8, y: y2 };
            await walkAlong(walk, { x, y, rotate }, [start]);
            crossing = { box, isOver: Math.random() < OVER_ELEMENT_CHANCE };
            await walkAlong(walk, { x, y, rotate }, [
                { x: (start.x + end.x) / 2 + random(-20, 20), y: random(box.top, box.bottom) },
                end,
            ]);
            crossing = null;
        };

        // On and on: a text, a box, or a wander, chosen at random. Ends when its walk is called off
        const roam = async (walk: BugWalk) => {
            setIsMoving(true);
            while (!walk.isStopped) {
                const texts = [...page.querySelectorAll('[data-bug-text]')];
                const elements = [...page.querySelectorAll(ELEMENTS)].filter((el) => !bugRef.current?.contains(el));
                const choice = Math.random();
                if (choice < 0.5 && texts.length) {
                    await throughText(walk, texts[Math.floor(Math.random() * texts.length)]);
                } else if (choice < 0.8 && elements.length) {
                    await acrossElement(walk, elements[Math.floor(Math.random() * elements.length)]);
                } else {
                    await walkAlong(walk, { x, y, rotate }, [somewhere()]);
                }
                if (walk.isStopped) break;
                // A breather between one thing and the next, now and then
                if (Math.random() < 0.3) {
                    setIsMoving(false);
                    await wait(random(0.4, 1.6));
                    if (walk.isStopped) break;
                    setIsMoving(true);
                }
            }
        };

        const isSolid = (el: Element) => {
            const color = getComputedStyle(el).backgroundColor;
            // Fully see-through: 'transparent', or an alpha of 0 ('rgba(0, 0, 0, 0)')
            return color !== 'transparent' && !/^rgba\(.*,\s*0\)$/.test(color);
        };

        /** Whether something solid on the page covers this point (the bug there would be hidden) */
        const isCovered = (point: Point) => {
            const origin = page.getBoundingClientRect();
            for (let el = document.elementFromPoint(origin.left + point.x, origin.top + point.y); el && el !== page; el = el.parentElement) {
                if (bugRef.current?.contains(el)) continue;
                if (isSolid(el)) return true;
            }
            return false;
        };

        /**
         * Solid boxes big enough to cover the bug, on the page: places to hide behind. Not one inside
         * another (a button on a bar): peeking out of it, it would still be behind the bar.
         */
        const hideouts = (): Box[] => {
            const origin = page.getBoundingClientRect();
            const solid = [...page.querySelectorAll(ELEMENTS)].filter((el) => !bugRef.current?.contains(el) && isSolid(el));
            return solid
                .filter((el) => !solid.some((other) => other !== el && other.contains(el)))
                .map((el) => boxIn(el, origin))
                .filter((box) => box.right - box.left >= HIDEOUT_MIN_SIZE && box.bottom - box.top >= HIDEOUT_MIN_SIZE
                    && box.top >= 0 && box.left >= 0 && box.bottom <= origin.height && box.right <= origin.width);
        };

        /**
         * Behind the box: creeps to an edge until its head shows, looks a moment (maybe ducks back and
         * looks again), then walks out. Facing out the whole time it peeks.
         */
        const peekOut = async (runner: BugWalk, box: Box) => {
            const middle = { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
            // Near where it is along the edge, not to the far end of a long box
            const near = (from: number, to: number, at: number) => Math.min(Math.max(at + random(-30, 30), from + 8), Math.max(from + 8, to - 8));
            // Each side: on the edge (its head out), hidden just inside it, and well out of it
            const sides = [
                { edge: { x: box.left - 2, y: middle.y }, inside: { x: box.left + 12, y: middle.y }, out: { x: box.left - 40, y: middle.y } },
                { edge: { x: box.right + 2, y: middle.y }, inside: { x: box.right - 12, y: middle.y }, out: { x: box.right + 40, y: middle.y } },
                { edge: { x: middle.x, y: box.top - 2 }, inside: { x: middle.x, y: box.top + 12 }, out: { x: middle.x, y: box.top - 40 } },
                { edge: { x: middle.x, y: box.bottom + 2 }, inside: { x: middle.x, y: box.bottom - 12 }, out: { x: middle.x, y: box.bottom + 40 } },
            ].map((side, i) => {
                // A spot along that side near the middle, a little to either side
                const shift = i < 2
                    ? { y: near(box.top, box.bottom, middle.y) }
                    : { x: near(box.left, box.right, middle.x) };
                return {
                    edge: { ...side.edge, ...shift },
                    inside: { ...side.inside, ...shift },
                    out: { ...side.out, ...shift },
                };
            }).sort((a, b) => Math.hypot(a.inside.x - middle.x, a.inside.y - middle.y) - Math.hypot(b.inside.x - middle.x, b.inside.y - middle.y));
            // Not a side facing the page's edge: it would come out off the page
            const pageBox = page.getBoundingClientRect();
            // Nor one where something solid covers the edge: its head wouldn't show
            const onPage = sides.filter(({ edge, out }) => out.x >= MARGIN && out.x <= pageBox.width - MARGIN && out.y >= MARGIN && out.y <= pageBox.height - MARGIN
                && !isCovered({ x: (edge.x * 2 + out.x) / 3, y: (edge.y * 2 + out.y) / 3 }));
            const choices = onPage.length ? onPage : sides;
            // The nearest side mostly, the next one now and then
            const { edge, inside, out } = choices[choices.length > 1 && Math.random() < 0.3 ? 1 : 0];
            const motion = { x, y, rotate };
            await walkAlong(runner, motion, [middle, inside], undefined, { canStop: false });
            await walkAlong(runner, motion, [edge], undefined, { canStop: false, speed: PEEK_SPEED });
            if (runner.isStopped) return;
            setIsMoving(false);
            await wait(random(0.7, 1.4));
            if (runner.isStopped) return;
            // A second look: back in (still facing out), then out again
            if (Math.random() < 0.5) {
                setIsMoving(true);
                runner.controls = [
                    animate(motion.x, inside.x, { duration: 0.25, ease: 'easeOut' }),
                    animate(motion.y, inside.y, { duration: 0.25, ease: 'easeOut' }),
                ];
                await Promise.all(runner.controls);
                if (runner.isStopped) return;
                setIsMoving(false);
                await wait(random(0.5, 1.2));
                if (runner.isStopped) return;
                await walkAlong(runner, motion, [edge], undefined, { canStop: false, speed: PEEK_SPEED });
                if (runner.isStopped) return;
                setIsMoving(false);
                await wait(random(0.4, 0.9));
                if (runner.isStopped) return;
            }
            setIsMoving(true);
            await walkAlong(runner, motion, [out], undefined, { canStop: false });
        };

        /** Off at a run, away from the pointer, to hide; then a peek, and back to roaming */
        fleeRef.current = async (from: Point) => {
            stopWalk(walk);
            settleLetters(letters);
            letters = [];
            crossing = null;
            const runner: BugWalk = { isStopped: false, controls: [], onMoving: setIsMoving };
            walk = runner;

            const box = page.getBoundingClientRect();
            const clamp = (point: Point) => ({
                x: Math.min(Math.max(point.x, MARGIN), box.width - MARGIN),
                y: Math.min(Math.max(point.y, MARGIN), box.height - MARGIN),
            });
            const at = { x: x.get(), y: y.get() };
            // Clicked right on its middle there is no "away": any way will do
            let angle = Math.hypot(at.x - from.x, at.y - from.y) < 6
                ? random(0, Math.PI * 2)
                : Math.atan2(at.y - from.y, at.x - from.x);
            // Cornered (nowhere to go that way): it runs the other way, past the pointer
            const away = clamp({ x: at.x + Math.cos(angle) * FLEE_DISTANCE, y: at.y + Math.sin(angle) * FLEE_DISTANCE });
            if (Math.hypot(away.x - at.x, away.y - at.y) < FLEE_DISTANCE / 3) angle += Math.PI;
            const zig = clamp({ x: at.x + Math.cos(angle + random(-0.6, 0.6)) * FLEE_DISTANCE * 0.45, y: at.y + Math.sin(angle + random(-0.6, 0.6)) * FLEE_DISTANCE * 0.45 });
            const end = clamp({ x: at.x + Math.cos(angle + random(-0.3, 0.3)) * FLEE_DISTANCE, y: at.y + Math.sin(angle + random(-0.3, 0.3)) * FLEE_DISTANCE });

            // The hiding place: one of the farthest boxes from the pointer (not the nearest, not always the same)
            const places = hideouts()
                .map((place) => ({ place, distance: Math.hypot((place.left + place.right) / 2 - from.x, (place.top + place.bottom) / 2 - from.y) }))
                .filter(({ distance }) => distance > 60)
                .sort((a, b) => b.distance - a.distance)
                .slice(0, 3);
            const hideout = places.length ? places[Math.floor(Math.random() * places.length)].place : null;

            setIsRunning(true);
            setIsMoving(true);
            if (hideout) {
                const center = { x: (hideout.left + hideout.right) / 2, y: (hideout.top + hideout.bottom) / 2 };
                await walkAlong(runner, { x, y, rotate }, [zig, center], undefined, { canStop: false, speed: FLEE_SPEED });
            } else {
                await walkAlong(runner, { x, y, rotate }, [zig, end], undefined, { canStop: false, speed: FLEE_SPEED });
            }
            setIsRunning(false);
            if (runner.isStopped) return;
            // Hidden (or, with nowhere to hide, catching its breath)
            setIsMoving(false);
            await wait(hideout ? random(1.2, 2.5) : random(0.6, 1.2));
            if (runner.isStopped) return;
            if (hideout) {
                setIsMoving(true);
                await peekOut(runner, hideout);
                if (runner.isStopped) return;
            }
            roam(runner);
        };

        // A click on the bug, wherever it is in sight: on top, or under the page's plain parts (the form's
        // empty space, text). Behind a control (the text box, a button) the control has the click
        const onPointerDown = (event: PointerEvent) => {
            const bug = bugRef.current?.getBoundingClientRect();
            if (!bug || event.clientX < bug.left || event.clientX > bug.right || event.clientY < bug.top || event.clientY > bug.bottom) return;
            const top = document.elementFromPoint(event.clientX, event.clientY);
            if (top && !bugRef.current?.contains(top) && top.closest(ELEMENTS)) return;
            const box = page.getBoundingClientRect();
            fleeRef.current({ x: event.clientX - box.left, y: event.clientY - box.top });
        };
        page.addEventListener('pointerdown', onPointerDown, true);

        // In from a random spot, then roaming
        const start = somewhere();
        x.set(start.x);
        y.set(start.y);
        roam(walk);

        return () => {
            fleeRef.current = () => {};
            page.removeEventListener('pointerdown', onPointerDown, true);
            stopWalk(walk);
            unsubscribe.forEach((off) => off());
            settleLetters(letters);
        };
    }, [isReducedMotion, x, y, rotate]);

    if (isReducedMotion) return null;

    return (
        // The page's size exactly, clipping the bug at its edges: a bug past the bottom would make the
        // page taller (and scroll). Inline styles: the page may give its children a position and a
        // z-index (*:relative *:z-10), and a z-index here would lift the bug over the whole page.
        // No stacking context of its own, so the bug's z-index still places it among the page's content
        <span
            aria-hidden
            className='pointer-events-none overflow-hidden'
            style={{ position: 'absolute', inset: 0, zIndex: 'auto' }}
        >
            <motion.span
                ref={bugRef}
                data-page-bug
                // Its middle on the point it walks to
                // A little padding: easier to catch (clicks are caught by the page, see onPointerDown)
                className='pointer-events-auto left-0 top-0 -ml-[calc(0.6em+4px)] -mt-[calc(0.6em+4px)] flex cursor-pointer p-1 text-[1.2rem]'
                style={{ x, y, rotate, position: 'absolute', zIndex: Z_UNDER }}
            >
                <BugLegs isMoving={isMoving} isRunning={isRunning}><MdBugReport className={className} /></BugLegs>
            </motion.span>
        </span>
    );
};

export default PageBug;
