import React from 'react';
import { twMerge } from 'tailwind-merge';
import { useAppSelector } from '@/store/hooks';
import { selectUpdateStatus } from '@/store/updates/updates.selectors';

/** Whether a new version is downloading or ready to install */
const useHasUpdate = () => {
    const status = useAppSelector(selectUpdateStatus);
    return { hasUpdate: status === 'available' || status === 'downloaded', isUpdateReady: status === 'downloaded' };
};

/**
 * A small circle that says a new version is available, for what leads to Settings (the menu
 * button, the menu's Settings link): blue while it downloads, green and pulsing once it's ready.
 * Renders nothing without an update. Position it with className.
 */
const UpdateDot = ({ className }: { className?: string }) => {
    const { hasUpdate, isUpdateReady } = useHasUpdate();
    if (!hasUpdate) return null;

    const color = isUpdateReady ? 'bg-green-400' : 'bg-blue-400';
    return (
        <span
            role='status'
            aria-label={isUpdateReady ? 'Update ready to install' : 'Update downloading'}
            className={twMerge('pointer-events-none flex size-2.5 shrink-0', className)}
        >
            {isUpdateReady && <span className={`absolute inline-flex size-2.5 animate-ping rounded-full opacity-75 ${color}`} />}
            <span className={`relative inline-flex size-2.5 rounded-full ring-2 ring-stone-900 ${color}`} />
        </span>
    );
};

export default UpdateDot;
