import { MdCastConnected } from 'react-icons/md';
import type { CastStatus } from '@/services/cast';

const STATE_TEXT: Record<CastStatus['state'], string> = {
    connecting: 'Connecting to the TV…',
    loading: 'Starting the movie on the TV…',
    buffering: 'Loading…',
    playing: 'Playing',
    paused: 'Paused',
    ended: 'The movie ended',
    stopped: '',
    error: '',
};

const stateText = (status: CastStatus) => (status.converted && status.state === 'loading'
    ? 'Converting the movie for the TV…'
    : STATE_TEXT[status.state]);

interface CastingScreenProps {
    status: CastStatus;
    /** The movie's backdrop or poster, shown in place of the video */
    image?: string;
    title?: string;
    onStop: () => void;
}

/** Shown in place of the video while it plays on a TV */
const CastingScreen = ({ status, image, title, onStop }: CastingScreenProps) => (
    <div className='absolute inset-0 flex items-center justify-center overflow-hidden bg-black select-none'>
        {image && (
            <img
                src={image}
                alt=''
                className='absolute inset-0 h-full w-full object-cover opacity-30 blur-sm scale-105'
            />
        )}
        <div className='relative flex flex-col items-center gap-3 px-6 text-center text-white'>
            <MdCastConnected className='text-6xl text-blue-400' />
            {title && <p className='max-w-xl text-2xl font-semibold'>{title}</p>}
            <p className='text-lg text-stone-200'>Casting to {status.deviceName || 'your TV'}</p>
            {stateText(status) && <p className='text-sm text-stone-400'>{stateText(status)}</p>}
            {status.converted && status.state !== 'loading' && (
                <p className='text-xs text-stone-500'>Converted for the TV as it plays</p>
            )}
            <button
                type='button'
                onClick={(event) => {
                    event.stopPropagation();
                    onStop();
                }}
                className='mt-2 cursor-pointer rounded-sm bg-stone-800/90 px-4 py-2 text-sm font-medium text-blue-400 hover:bg-stone-700 hover:text-blue-300'
            >
                Stop casting
            </button>
        </div>
    </div>
);

export default CastingScreen;
