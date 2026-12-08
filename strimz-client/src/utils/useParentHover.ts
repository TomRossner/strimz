import { RefObject, useEffect, useState } from 'react';

/**
 * Whether the link or button holding the element is hovered, or focused from the keyboard: lets
 * an icon animate with its whole menu row, without the row passing anything down.
 */
export const useParentHover = (ref: RefObject<HTMLElement | null>) => {
    const [isActive, setIsActive] = useState(false);

    useEffect(() => {
        const parent = ref.current?.closest('a, button');
        if (!parent) return;
        const start = () => setIsActive(true);
        const stop = () => setIsActive(false);
        const onFocus = () => { if (parent.matches(':focus-visible')) start(); };
        parent.addEventListener('mouseenter', start);
        parent.addEventListener('mouseleave', stop);
        parent.addEventListener('focus', onFocus);
        parent.addEventListener('blur', stop);
        return () => {
            parent.removeEventListener('mouseenter', start);
            parent.removeEventListener('mouseleave', stop);
            parent.removeEventListener('focus', onFocus);
            parent.removeEventListener('blur', stop);
        };
    }, [ref]);

    return isActive;
};
