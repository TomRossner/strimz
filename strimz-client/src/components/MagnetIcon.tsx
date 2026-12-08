import { SVGProps } from 'react';

/** Horseshoe magnet in its classic colors: red body, white poles. A little over 1em, since the tilt leaves the corners empty. */
const MagnetIcon = (props: SVGProps<SVGSVGElement>) => (
    <svg viewBox='0 0 24 24' width='1.25em' height='1.25em' aria-hidden='true' {...props}>
        {/* Tilted so the poles point up and to the right, scaled down so the tilt fits the box, then
            moved so the tilted shape's middle is the box's middle (tilted, it sits up and to the right) */}
        <g transform='translate(-2.13 2.15) rotate(45 12 12) translate(12 12) scale(0.85) translate(-12 -12)'>
            <path d='M7.5 6.5V12a4.5 4.5 0 0 0 9 0V6.5' fill='none' stroke='#dc2626' strokeWidth='5' />
            <rect x='5' y='2' width='5' height='4.5' rx='0.6' fill='#ffffff' />
            <rect x='14' y='2' width='5' height='4.5' rx='0.6' fill='#ffffff' />
        </g>
    </svg>
);

export default MagnetIcon;
