import React, { ReactNode, useEffect } from 'react';
import Dialog from './Dialog';
import Button from './Button';
import Overlay from './Overlay';
import { twMerge } from 'tailwind-merge';

interface ConfirmDialogProps {
  isOpen: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** The action can't be undone (deleting): the confirm button is red */
  destructive?: boolean;
  /** An optional third choice between Cancel and Confirm (Discard, next to Save) */
  secondaryLabel?: string;
  onSecondary?: () => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Asks before doing something. Escape, clicking outside or Cancel backs out. */
const ConfirmDialog = ({
  isOpen,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  secondaryLabel,
  onSecondary,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onCancel]);

  return (
    <>
      <Overlay active={isOpen} onClick={onCancel} />
      <Dialog isOpen={isOpen} size='small' title={title} className='flex-col px-2 justify-between grow'>
        <div role='alertdialog' aria-label={title} className='flex w-full flex-col'>
          <div className='self-start text-white'>{message}</div>

          <div className='w-full flex justify-end gap-2 py-2 mt-3'>
            <Button onClick={onCancel} className='border border-stone-300'>
              {cancelLabel}
            </Button>
            {secondaryLabel && onSecondary && (
              <Button onClick={onSecondary} className='border border-red-500 text-red-300 hover:bg-red-600 hover:text-white'>
                {secondaryLabel}
              </Button>
            )}
            <Button
              onClick={onConfirm}
              className={twMerge(
                'border',
                destructive ? 'border-red-500 bg-red-600 hover:bg-red-500' : 'border-blue-500 bg-blue-600 hover:bg-blue-500'
              )}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
};

export default ConfirmDialog;
