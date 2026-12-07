import { EventEmitter } from "events";
import WebTorrent from "webtorrent";

/**
 * What a torrent is doing before its download starts, sent to the app so it can show it:
 * - starting: being added to the client
 * - finding-peers: asking trackers and the DHT who shares it
 * - connecting: connected to peers, waiting for one to send the torrent's details (metadata)
 * - metadata: details received (name, files); files are being prepared/checked
 * - identifying: looking the movie up (magnet links only)
 * - ready: the download is starting
 */
export type TorrentStage = 'starting' | 'finding-peers' | 'connecting' | 'metadata' | 'identifying' | 'ready';

export type TorrentStatus = {
    stage: TorrentStage;
    peers?: number;
    name?: string;
    /** Trackers/DHT answered but nobody shares it (yet) */
    noPeersYet?: boolean;
};

/** Why a torrent couldn't be started */
export type TorrentFailureReason = 'not-found' | 'timeout' | 'invalid' | 'no-video' | 'error' | 'cancelled';

export const TORRENT_NOT_FOUND_MESSAGE = "No one is sharing this torrent right now: no peers were found. Try again later or choose another source.";
export const TORRENT_TIMEOUT_MESSAGE = "Peers were found, but none sent the torrent's details in time. Try again.";

/** How long to wait for a torrent's details before giving up */
export const METADATA_TIMEOUT_MS = 45000;

/**
 * Reports a torrent's progress until its metadata arrives: peers found, then the details.
 * `peersSeen` tells a dead torrent (never any peer) from a slow one when giving up.
 */
export const watchTorrentStatus = (torrent: WebTorrent.Torrent, report: (status: TorrentStatus) => void) => {
    // These events exist in WebTorrent but not in its type definitions
    const events = torrent as unknown as EventEmitter;
    let stopped = false;
    let gotMetadata = false;
    let peersSeen = 0;
    let lastPeers = -1;

    const onWire = () => {
        peersSeen = Math.max(peersSeen, torrent.numPeers);
        if (stopped || gotMetadata || torrent.numPeers === lastPeers) return;
        lastPeers = torrent.numPeers;
        report({ stage: 'connecting', peers: torrent.numPeers });
    };

    const onNoPeers = () => {
        if (stopped || gotMetadata || torrent.numPeers > 0) return;
        report({ stage: 'finding-peers', peers: 0, noPeersYet: true });
    };

    const onMetadata = () => {
        gotMetadata = true;
        if (stopped) return;
        report({ stage: 'metadata', name: torrent.name, peers: torrent.numPeers });
    };

    events.on('wire', onWire);
    events.on('noPeers', onNoPeers);
    events.once('metadata', onMetadata);
    report({ stage: 'finding-peers', peers: 0 });

    return {
        stop: () => {
            stopped = true;
            events.off('wire', onWire);
            events.off('noPeers', onNoPeers);
            events.off('metadata', onMetadata);
        },
        peersSeen: () => Math.max(peersSeen, torrent.numPeers || 0),
    };
};
