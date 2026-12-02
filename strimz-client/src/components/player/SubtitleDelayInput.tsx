import React, { KeyboardEvent, useEffect, useRef, useState } from 'react';
import { BsChevronDown, BsChevronUp } from 'react-icons/bs';
import WithTooltip from '../WithTooltip';

export const SUBTITLE_DELAY_STEP = 0.5;
const MIN_DELAY = -60;
const MAX_DELAY = 60;
// Holding an arrow: wait this long, then step every HOLD_REPEAT_MS
const HOLD_DELAY_MS = 400;
const HOLD_REPEAT_MS = 80;

// Partial input accepted while typing: "", "-", "2.", "-0.", "-2.6"...
const PARTIAL_NUMBER = /^-?\d*\.?\d*$/;

const clamp = (value: number) => Math.min(MAX_DELAY, Math.max(MIN_DELAY, value));
// Avoids floating point noise such as 0.30000000000000004 after stepping
const round = (value: number) => Math.round(value * 1000) / 1000;

const parseDelay = (text: string): number | null => {
    if (!text || text === '-' || text === '.' || text === '-.') return null;
    const value = Number(text);
    return Number.isFinite(value) ? round(clamp(value)) : null;
};

interface SubtitleDelayInputProps {
    value: number;
    onChange: (value: number) => void;
}

/**
 * Subtitle delay field. The arrows/buttons step by 0.5s from the current value (0.3 -> 0.8,
 * not snapped to 0.5), while any exact value such as 0.3 or -2.6 can be typed in.
 */
const SubtitleDelayInput = ({ value, onChange }: SubtitleDelayInputProps) => {
    const [draft, setDraft] = useState(String(value));
    const isEditingRef = useRef(false);

    // Follow outside changes (reset, file switch) unless the user is typing
    useEffect(() => {
        if (!isEditingRef.current) setDraft(String(value));
    }, [value]);

    // The value steps start from. Kept in a ref so the press-and-hold repeat, which runs from
    // timers, keeps counting from its own last step instead of a stale render's value.
    const currentRef = useRef(value);
    currentRef.current = parseDelay(draft) ?? value;
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;

    const stepBy = (direction: 1 | -1) => {
        const next = round(clamp(currentRef.current + direction * SUBTITLE_DELAY_STEP));
        currentRef.current = next;
        setDraft(String(next));
        onChangeRef.current(next);
    };

    // Press-and-hold on an arrow: one step right away, then repeated steps after a short pause
    const holdTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const holdIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

    const stopHold = () => {
        if (holdTimeoutRef.current) clearTimeout(holdTimeoutRef.current);
        if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
        holdTimeoutRef.current = null;
        holdIntervalRef.current = null;
    };

    const startHold = (e: React.PointerEvent<HTMLButtonElement>, direction: 1 | -1) => {
        if (e.button !== 0) return;
        // No focus change and no text selection from (repeated) presses
        e.preventDefault();
        stopHold();
        stepBy(direction);
        holdTimeoutRef.current = setTimeout(() => {
            holdIntervalRef.current = setInterval(() => stepBy(direction), HOLD_REPEAT_MS);
        }, HOLD_DELAY_MS);
    };

    // Released outside the button, window lost focus, or the panel closed mid-press
    useEffect(() => {
        window.addEventListener('pointerup', stopHold);
        window.addEventListener('blur', stopHold);
        return () => {
            window.removeEventListener('pointerup', stopHold);
            window.removeEventListener('blur', stopHold);
            stopHold();
        };
    }, []);

    const holdHandlers = (direction: 1 | -1) => ({
        onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => startHold(e, direction),
        onPointerUp: stopHold,
        onPointerLeave: stopHold,
        onPointerCancel: stopHold,
        onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
        onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    });

    const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            stepBy(e.key === 'ArrowUp' ? 1 : -1);
        } else if (e.key === 'Enter') {
            e.currentTarget.blur();
        }
    };

    const stepButtonClass = 'flex items-center justify-center h-1/2 px-1 text-[10px] text-stone-300 hover:bg-stone-600 hover:text-white active:bg-stone-500 cursor-pointer select-none outline-none focus:outline-none touch-none';

    return (
        <div className='flex items-stretch h-7 bg-stone-700 border border-stone-600 rounded focus-within:border-blue-500 overflow-hidden select-none'>
            <WithTooltip label={<>Arrow keys change the delay by {SUBTITLE_DELAY_STEP}s.<br />Any value can be typed, e.g. 0.3 or -2.6.</>}>
            <input
                type='text'
                inputMode='decimal'
                aria-label='Subtitle delay in seconds'
                value={draft}
                placeholder='0.0'
                onFocus={() => {
                    isEditingRef.current = true;
                }}
                onChange={(e) => {
                    const text = e.target.value.replace(',', '.').trim();
                    if (!PARTIAL_NUMBER.test(text)) return;
                    setDraft(text);
                    const parsed = parseDelay(text);
                    // Incomplete input ("-", "2.") is kept on screen without changing the delay
                    if (parsed !== null) onChange(parsed);
                }}
                onBlur={() => {
                    isEditingRef.current = false;
                    const parsed = parseDelay(draft) ?? 0;
                    setDraft(String(parsed));
                    if (parsed !== value) onChange(parsed);
                }}
                onKeyDown={handleKeyDown}
                className='w-14 pl-2 select-text text-base font-medium text-stone-300 bg-transparent outline-none'
            />
            </WithTooltip>
            <div className='flex flex-col border-l border-stone-600'>
                <WithTooltip label={`+${SUBTITLE_DELAY_STEP}s`} side='right'>
                    <button
                        type='button'
                        tabIndex={-1}
                        aria-label={`Increase delay by ${SUBTITLE_DELAY_STEP}s`}
                        {...holdHandlers(1)}
                        className={stepButtonClass}
                    >
                        <BsChevronUp />
                    </button>
                </WithTooltip>
                <WithTooltip label={`-${SUBTITLE_DELAY_STEP}s`} side='right'>
                    <button
                        type='button'
                        tabIndex={-1}
                        aria-label={`Decrease delay by ${SUBTITLE_DELAY_STEP}s`}
                        {...holdHandlers(-1)}
                        className={stepButtonClass}
                    >
                        <BsChevronDown />
                    </button>
                </WithTooltip>
            </div>
        </div>
    );
};

export default SubtitleDelayInput;
