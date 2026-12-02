import React from 'react';
import Dialog from './Dialog';
import Button from './Button';
import { BsInfoCircle } from 'react-icons/bs';
import { twMerge } from 'tailwind-merge';

export interface ErrorDialogAction {
  label: string;
  onClick: () => void;
  /** The suggested way out, e.g. "Try again" */
  primary?: boolean;
  disabled?: boolean;
}

interface ErrorDialogProps {
  isOpen: boolean;
  message: string;
  title?: string;
  /** What the user can do about this error, in display order */
  actions: ErrorDialogAction[];
}

const ErrorDialog = ({ isOpen, message, title = 'Whoops!', actions }: ErrorDialogProps) => {
  const isGeoBlocked = message.includes('403');

  return (
    <Dialog
      isOpen={isOpen}
      size="small"
      title={title}
      className="flex-col px-2 justify-between grow"
    >
      <p className="self-start text-white">{message}</p>

      {isGeoBlocked && (
        <p className="mt-2 flex gap-2 text-stone-500">
          <BsInfoCircle className="text-[22px]" />
          <span className="text-sm italic">
            Some VPN locations are blocked. Try switching to a different region and try again.
          </span>
        </p>
      )}

      <div className="w-full flex justify-end gap-2 py-2">
        {actions.map(({ label, onClick, primary, disabled }) => (
          <Button
            key={label}
            onClick={onClick}
            disabled={disabled}
            className={twMerge(
              'border',
              primary ? 'border-blue-500 bg-blue-600 hover:bg-blue-500' : 'border-stone-300'
            )}
          >
            {label}
          </Button>
        ))}
      </div>
    </Dialog>
  )
}

export default ErrorDialog;
