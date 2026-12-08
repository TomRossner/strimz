import React, { KeyboardEvent, useEffect, useRef, useState } from 'react';
import WithTooltip from '../WithTooltip';

export const SUBTITLE_DELAY_STEP = 0.5;
// Holding an arrow: wait this long, then step every HOLD_REPEAT_MS
const HOLD_DELAY_MS = 400;
const HOLD_REPEAT_MS = 80;

// Partial input accepted while typing: "", "-", "2.", "-0.", "-2.6"...
const PARTIAL_NUMBER = /^-?\d*\.?\d*$/;

// Avoids floating point noise such as 0.30000000000000004 after stepping
const round = (value: number) => Math.round(value * 1000) / 1000;

const parseDelay = (text: string): number | null => {
    if (!text || text === '-' || text === '.' || text === '-.') return null;
    const value = Number(text);
    return Number.isFinite(value) ? round(value) : null;
};

interface SubtitleDelayInputProps {
    value: number;
    onChange: (value: number) => void;
}

/**
 * Subtitle delay field between two step buttons. They (and the arrow keys) step by 0.5s from the
 * current value (0.3 -> 0.8, not snapped to 0.5), while any exact value such as 0.3 or -2.6 can be
 * typed in.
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
        const next = round(currentRef.current + direction * SUBTITLE_DELAY_STEP);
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

    // The subtitle shown at movie time t is the one timed at t + delay: more delay, earlier lines
    const stepButtonClass = 'flex h-full w-12 shrink-0 items-center justify-center rounded-sm bg-stone-700 text-xs font-semibold tabular-nums text-stone-200 hover:bg-stone-600 hover:text-white active:bg-stone-500 cursor-pointer select-none outline-none focus-visible:ring-1 focus-visible:ring-blue-500 touch-none';

    return (
        <div className='flex h-8 w-full items-stretch gap-1 select-none'>
            <WithTooltip label={`Subtitles ${SUBTITLE_DELAY_STEP}s later (hold to repeat)`}>
                <button
                    type='button'
                    aria-label={`Show subtitles ${SUBTITLE_DELAY_STEP}s later`}
                    {...holdHandlers(-1)}
                    className={stepButtonClass}
                >
                    −{SUBTITLE_DELAY_STEP}
                </button>
            </WithTooltip>

            <WithTooltip label={<>Type any value, e.g. 0.3 or -2.6.<br />Positive shows the subtitles earlier, negative later. Arrow keys step by {SUBTITLE_DELAY_STEP}s.</>}>
                <label className='flex min-w-0 grow cursor-text items-center justify-center gap-1 rounded-sm border border-stone-600 bg-stone-900/60 px-2 focus-within:border-blue-500'>
                    <input
                        type='text'
                        inputMode='decimal'
                        aria-label='Subtitle delay in seconds'
                        value={draft}
                        placeholder='0'
                        onFocus={(e) => {
                            isEditingRef.current = true;
                            e.currentTarget.select();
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
                        className='field-sizing-content min-w-[1ch] max-w-full select-text bg-transparent text-center text-base font-medium tabular-nums text-white outline-none'
                    />
                    <span className='shrink-0 text-sm text-stone-400'>s</span>
                </label>
            </WithTooltip>

            <WithTooltip label={`Subtitles ${SUBTITLE_DELAY_STEP}s earlier (hold to repeat)`}>
                <button
                    type='button'
                    aria-label={`Show subtitles ${SUBTITLE_DELAY_STEP}s earlier`}
                    {...holdHandlers(1)}
                    className={stepButtonClass}
                >
                    +{SUBTITLE_DELAY_STEP}
                </button>
            </WithTooltip>
        </div>
    );
};

export default SubtitleDelayInput;
