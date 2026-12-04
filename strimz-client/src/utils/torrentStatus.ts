/** Mirrors strimz-backend/src/utils/torrentStatus.ts: what a torrent does before downloading */
export type TorrentStage = 'starting' | 'finding-peers' | 'connecting' | 'metadata' | 'identifying' | 'ready';

export type TorrentStatus = {
    stage: TorrentStage;
    peers?: number;
    name?: string;
    noPeersYet?: boolean;
};

export type TorrentFailureReason = 'not-found' | 'timeout' | 'invalid' | 'no-video' | 'error' | 'cancelled';

/** 'torrentStatus' socket event, while a movie is being started */
export type TorrentStatusEvent = TorrentStatus & { hash: string };
/** 'magnetStatus' socket event, while a magnet link's details are fetched */
export type MagnetStatusEvent = TorrentStatus & { requestId: string };
/** 'torrentError' socket event */
export type TorrentErrorEvent = { hash?: string; reason?: TorrentFailureReason; message?: string };

/** Starting a movie: the steps until it plays. The last one runs in the player, while the start of the movie downloads */
export const STREAM_STEPS = ['Starting', 'Finding peers', 'Getting torrent details', 'Preparing files', 'Starting download', 'Buffering'];
export const BUFFERING_STEP = STREAM_STEPS.length - 1;
/** Play from magnet: the steps until the movie can be played */
export const MAGNET_STEPS = ['Starting', 'Finding peers', 'Getting torrent details', 'Identifying the movie'];

const STREAM_STEP_OF: Record<TorrentStage, number> = {
    starting: 0,
    'finding-peers': 1,
    connecting: 2,
    metadata: 3,
    identifying: 3,
    ready: 4,
};

const MAGNET_STEP_OF: Record<TorrentStage, number> = {
    starting: 0,
    'finding-peers': 1,
    connecting: 2,
    metadata: 2,
    identifying: 3,
    ready: 3,
};

export const streamStepOf = (stage: TorrentStage) => STREAM_STEP_OF[stage] ?? 0;
export const magnetStepOf = (stage: TorrentStage) => MAGNET_STEP_OF[stage] ?? 0;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** One line explaining the current stage in plain words */
export const describeStatus = (status: TorrentStatus | null, kind: 'stream' | 'magnet'): string => {
    if (!status) return 'Starting...';
    switch (status.stage) {
        case 'starting':
            return 'Adding the torrent...';
        case 'finding-peers':
            return status.noPeersYet
                ? 'No one sharing this torrent was found yet. Still searching...'
                : 'Looking for people sharing this torrent...';
        case 'connecting':
            return `Connected to ${plural(status.peers || 0, 'peer')}. Asking for the torrent's details...`;
        case 'metadata':
            return kind === 'stream'
                ? `Found ${status.name ? `"${status.name}"` : 'the torrent'}. Preparing the files...`
                : `Found ${status.name ? `"${status.name}"` : 'the torrent'}.`;
        case 'identifying':
            return `Found ${status.name ? `"${status.name}"` : 'the torrent'}. Looking up the movie...`;
        case 'ready':
            return `Starting the download${status.peers ? ` from ${plural(status.peers, 'peer')}` : ''}...`;
        default:
            return 'Starting...';
    }
};

/** Title for a failure, by reason */
export const failureTitle = (reason?: TorrentFailureReason) => {
    switch (reason) {
        case 'not-found': return 'Torrent not found';
        case 'timeout': return 'This is taking too long';
        case 'invalid': return "This link couldn't be read";
        case 'no-video': return 'No video in this torrent';
        default: return 'Something went wrong';
    }
};
