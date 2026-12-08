import React, { forwardRef } from 'react';
import { twMerge } from 'tailwind-merge';

/** Above the walking bug passing under the text, below it walking over (see utils/bugWalk) */
const Z_LETTERS = 20;

/**
 * Text the walking bug can walk through: each letter its own box, which the bug lifts or presses
 * as it passes (utils/bugWalk). Read as one phrase by screen readers.
 */
const BugText = forwardRef<HTMLSpanElement, { text: string; className?: string }>(({ text, className }, ref) => (
    <span ref={ref} data-bug-text className={twMerge('inline', className)}>
        <span className='sr-only'>{text}</span>
        <span aria-hidden>
            {[...text].map((letter, index) => (
                <span
                    key={index}
                    data-bug-letter
                    className='relative inline-block origin-bottom whitespace-pre transition-transform duration-100 ease-out'
                    style={{ zIndex: Z_LETTERS }}
                >
                    {letter}
                </span>
            ))}
        </span>
    </span>
));

BugText.displayName = 'BugText';

export default BugText;
