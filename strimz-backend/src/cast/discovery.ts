import os from 'os';
import makeMdns from 'multicast-dns';
/** A DNS record as multicast-dns gives it (its types leave data out of some kinds) */
type Answer = { type: string; name: string; data?: unknown };

/** A Chromecast, or a TV with Chromecast built in, found on the network */
export type CastDevice = {
    /** The device's own id (stays the same when its address changes) */
    id: string;
    /** The name the user gave it ("Living Room TV") */
    name: string;
    /** Its model ("Chromecast", "TCL Google TV"...) */
    model: string;
    host: string;
    port: number;
    lastSeen: number;
};

const SERVICE = '_googlecast._tcp.local';
const QUERY_EVERY_MS = 4000;
/** Searching stops this long after the last time someone asked for the list */
const SEARCH_FOR_MS = 60000;
/** A device that stopped answering this long ago is dropped from the list */
const FORGET_AFTER_MS = 60000;

const devices = new Map<string, CastDevice>();
const listeners = new Set<(devices: CastDevice[]) => void>();

type Mdns = ReturnType<typeof makeMdns>;
let sockets: Mdns[] = [];
let queryTimer: NodeJS.Timeout | null = null;
let stopTimer: NodeJS.Timeout | null = null;

export const listDevices = () => [...devices.values()]
    .filter((device) => Date.now() - device.lastSeen < FORGET_AFTER_MS)
    .sort((a, b) => a.name.localeCompare(b.name));

export const getDevice = (id: string) => devices.get(id) ?? null;

/** Called with the whole list each time it changes */
export const onDevicesChange = (listener: (devices: CastDevice[]) => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
};

const notify = () => {
    const list = listDevices();
    for (const listener of listeners) listener(list);
};

/** TXT records come as "key=value" buffers */
const readTxt = (data: unknown) => {
    const values: Record<string, string> = {};
    const entries = Array.isArray(data) ? data : [data];
    for (const entry of entries) {
        const text = Buffer.isBuffer(entry) ? entry.toString('utf8') : String(entry ?? '');
        const split = text.indexOf('=');
        if (split > 0) values[text.slice(0, split)] = text.slice(split + 1);
    }
    return values;
};

/**
 * A response names the device's service (PTR), where it listens (SRV: port and host name), what
 * it is (TXT: id, name, model) and its address (A). They may come in the answers or in the
 * additional records, so both are read together.
 */
const handleResponse = (records: Answer[], fromAddress: string) => {
    const services = records
        .filter((record) => record.type === 'PTR' && record.name === SERVICE)
        .map((record) => String(record.data));
    if (!services.length) return;

    let changed = false;
    for (const service of services) {
        const srv = records.find((record) => record.type === 'SRV' && record.name === service);
        const txt = records.find((record) => record.type === 'TXT' && record.name === service);
        if (!srv || !txt) continue;
        const { port, target } = srv.data as { port: number; target: string };
        const a = records.find((record) => record.type === 'A' && record.name === target);
        const info = readTxt(txt.data);
        const id = info.id || service;
        const device: CastDevice = {
            id,
            name: info.fn || service.split('._googlecast')[0],
            model: info.md || 'Chromecast',
            host: a ? String(a.data) : fromAddress,
            port: port || 8009,
            lastSeen: Date.now(),
        };
        const known = devices.get(id);
        if (!known || known.name !== device.name || known.host !== device.host || known.port !== device.port) changed = true;
        devices.set(id, device);
    }
    if (changed) notify();
};

/** The computer's IPv4 addresses on real networks (not loopback) */
const networkAddresses = () => Object.values(os.networkInterfaces())
    .flat()
    .filter((entry): entry is os.NetworkInterfaceInfo => !!entry && entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address);

const query = () => {
    for (const socket of sockets) {
        socket.query([{ name: SERVICE, type: 'PTR' }], () => {});
    }
};

const close = () => {
    if (queryTimer) clearInterval(queryTimer);
    if (stopTimer) clearTimeout(stopTimer);
    queryTimer = null;
    stopTimer = null;
    for (const socket of sockets) {
        try {
            socket.destroy();
        } catch {
            // Already closed
        }
    }
    sockets = [];
};

/**
 * Looks for devices for the next minute (again each time it is called). One socket per network:
 * a query sent on the default one only would miss the TV when a VPN is the default route.
 */
export const searchDevices = () => {
    if (stopTimer) clearTimeout(stopTimer);
    stopTimer = setTimeout(close, SEARCH_FOR_MS);
    if (queryTimer) {
        query();
        return;
    }

    for (const address of networkAddresses()) {
        try {
            const socket = makeMdns({ interface: address, bind: '0.0.0.0', loopback: false });
            socket.on('response', (packet, rinfo) => {
                handleResponse([...(packet.answers || []), ...(packet.additionals || [])] as Answer[], rinfo.address);
            });
            socket.on('error', (error) => console.warn(`[cast] Searching on ${address} failed:`, error.message));
            socket.on('warning', () => {});
            sockets.push(socket);
        } catch (error) {
            console.warn(`[cast] Couldn't search on ${address}:`, error);
        }
    }
    query();
    queryTimer = setInterval(query, QUERY_EVERY_MS);
};

/** Stops looking for devices now (the backend is shutting down) */
export const stopSearching = close;
