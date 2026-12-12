// The parts of castv2-client (Google Cast protocol) the app uses. The package has no types.
declare module 'castv2-client' {
    import { EventEmitter } from 'events';

    export type ReceiverVolume = { level?: number; muted?: boolean };

    export type ReceiverStatus = {
        volume?: ReceiverVolume;
        applications?: { appId: string; sessionId: string; displayName?: string; transportId?: string }[];
    };

    export type MediaStatus = {
        mediaSessionId: number;
        playerState: 'IDLE' | 'PLAYING' | 'PAUSED' | 'BUFFERING';
        idleReason?: 'CANCELLED' | 'INTERRUPTED' | 'FINISHED' | 'ERROR';
        currentTime: number;
        playbackRate?: number;
        volume?: ReceiverVolume;
        media?: { duration?: number; contentId?: string };
    };

    type Callback<T = unknown> = (error: Error | null, result?: T) => void;

    export class Client extends EventEmitter {
        connect(options: string | { host: string; port?: number }, callback: () => void): void;
        close(): void;
        getStatus(callback: Callback<ReceiverStatus>): void;
        launch<T>(application: { APP_ID: string; prototype: T }, callback: Callback<T>): void;
        stop(application: unknown, callback: Callback): void;
        setVolume(volume: ReceiverVolume, callback: Callback<ReceiverVolume>): void;
    }

    export type LoadOptions = {
        autoplay?: boolean;
        currentTime?: number;
        activeTrackIds?: number[];
    };

    export class DefaultMediaReceiver extends EventEmitter {
        static APP_ID: string;
        session: { sessionId: string } | null;
        /** The media channel: any request about the current movie (EDIT_TRACKS_INFO...) */
        media: { sessionRequest(data: Record<string, unknown>, callback: Callback<MediaStatus>): void };
        load(media: Record<string, unknown>, options: LoadOptions, callback: Callback<MediaStatus>): void;
        play(callback?: Callback<MediaStatus>): void;
        pause(callback?: Callback<MediaStatus>): void;
        stop(callback?: Callback<MediaStatus>): void;
        seek(currentTime: number, callback?: Callback<MediaStatus>): void;
        getStatus(callback: Callback<MediaStatus>): void;
        close(): void;
    }
}
