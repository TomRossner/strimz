import { twMerge } from 'tailwind-merge';
import strimzIcon from '@/assets/strimz-icon.png';

interface PosterPlaceholderProps {
    /** A card that is still loading: lighter, with a moving shine */
    loading?: boolean;
    className?: string;
}

// The icon is black on transparent: used as a mask, it takes the text color
const ICON_MASK = {
    maskImage: `url(${strimzIcon})`,
    WebkitMaskImage: `url(${strimzIcon})`,
    maskSize: 'contain',
    WebkitMaskSize: 'contain',
    maskRepeat: 'no-repeat',
    WebkitMaskRepeat: 'no-repeat',
    maskPosition: 'center',
    WebkitMaskPosition: 'center',
};

/**
 * Stands in for a poster: a card with the Strimz icon. Used while movies load, and where a
 * download has no poster. The icon's size follows the font size (text-3xl, text-4xl...).
 */
const PosterPlaceholder = ({ loading = false, className }: PosterPlaceholderProps) => (
    <div
        aria-hidden
        className={twMerge(
            'relative flex aspect-[2/3] items-center justify-center overflow-hidden rounded-sm text-3xl',
            loading ? 'bg-stone-800 text-stone-600' : 'bg-stone-900 text-stone-600',
            className,
        )}
    >
        <span className='block h-[1.25em] w-[1.25em] bg-current' style={ICON_MASK} />
        {loading && (
            <span className='pointer-events-none absolute inset-0 animate-skeleton-shimmer bg-gradient-to-r from-transparent via-white/10 to-transparent motion-reduce:hidden' />
        )}
    </div>
);

export default PosterPlaceholder;
