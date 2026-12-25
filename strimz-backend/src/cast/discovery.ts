import os from 'os';
import makeMdns from 'multicast-dns';
import { ScannedDevice, scanNetwork } from './scan.js';

/** A DNS record as multicast-dns gives it (its types leave data out of some kinds) */
type Answer = { type: string; name: string; ttl?: number; data?: unknown };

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
/** Devices get this long to answer before the network's addresses are asked one by one */
const SCAN_AFTER_MS = 1500;
/** While searching, that is done again this often (a TV may be turned on meanwhile) */
const SCAN_EVERY_MS = 30000;

const devices = new Map<string, CastDevice>();
const listeners = new Set<(devices: CastDevice[]) => void>();

type Mdns = ReturnType<typeof makeMdns>;
let sockets: Mdns[] = [];
let queryTimer: NodeJS.Timeout | null = null;
let stopTimer: NodeJS.Timeout | null = null;
let scanTimer: NodeJS.Timeout | null = null;
let scanning = false;
/** A scan was due while another ran (the search was restarted): it follows at once */
let scanAgain = false;
/** What devices said about themselves ("SRV name" -> data): it may come over several responses */
const heard = new Map<string, unknown>();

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

const addDevice = (device: CastDevice) => {
    const known = devices.get(device.id);
    // The same TV under another id (found by its address first): one entry is enough
    const doubles = [...devices.values()]
        .filter((other) => other.id !== device.id && other.host === device.host && other.port === device.port);
    for (const double of doubles) devices.delete(double.id);
    devices.set(device.id, device);
    if (doubles.length || !known || known.name !== device.name || known.host !== device.host || known.port !== device.port
        || device.lastSeen - known.lastSeen >= FORGET_AFTER_MS) notify();
};

/** DNS names are the same whatever their case */
const recordKey = (type: string, name: string) => `${type} ${name.toLowerCase()}`;

/**
 * A response names the device's service (PTR), where it listens (SRV: port and host name), what
 * it is (TXT: id, name, model) and its address (A). They may come in the answers or in the
 * additional records, so both are read together. Some TVs only send the PTR: the rest is then
 * asked for, and comes in a response of its own.
 */
const handleResponse = (records: Answer[], fromAddress: string, ask: (questions: { name: string; type: 'SRV' | 'TXT' }[]) => void) => {
    const services = new Set<string>();
    for (const record of records) {
        // Time to live 0: the device says it is leaving
        if (record.ttl === 0) continue;
        const name = record.name.toLowerCase();
        if (record.type === 'PTR' && name === SERVICE) services.add(String(record.data));
        else if ((record.type === 'SRV' || record.type === 'TXT') && name.endsWith(`.${SERVICE}`)) {
            services.add(record.name);
            heard.set(recordKey(record.type, record.name), record.data);
        }
    }

    for (const service of services) {
        const srv = heard.get(recordKey('SRV', service));
        const txt = heard.get(recordKey('TXT', service));
        if (!srv || !txt) {
            const questions: { name: string; type: 'SRV' | 'TXT' }[] = [];
            if (!srv) questions.push({ name: service, type: 'SRV' });
            if (!txt) questions.push({ name: service, type: 'TXT' });
            ask(questions);
            continue;
        }
        const { port, target } = srv as { port: number; target: string };
        const a = records.find((record) => record.type === 'A' && record.name.toLowerCase() === target.toLowerCase());
        const info = readTxt(txt);
        addDevice({
            id: info.id || service,
            name: info.fn || service.split('._googlecast')[0],
            model: info.md || 'Chromecast',
            host: a ? String(a.data) : fromAddress,
            port: port || 8009,
            lastSeen: Date.now(),
        });
    }
};

const handleScanned = ({ id, name, model, host }: ScannedDevice) => {
    // The scan outlived the search
    if (!queryTimer) return;
    // Already found by its announcement, which says more
    const known = [...devices.values()].find((device) => device.host === host && device.port === 8009
        && (device.id === id || Date.now() - device.lastSeen < FORGET_AFTER_MS));
    if (known) {
        addDevice({ ...known, lastSeen: Date.now() });
        return;
    }
    console.log(`[cast] Found ${name} by its address: it doesn't answer searches on this network`);
    addDevice({ id, name, model, host, port: 8009, lastSeen: Date.now() });
};

const scan = async () => {
    if (scanning) {
        scanAgain = true;
        return;
    }
    scanning = true;
    try {
        await scanNetwork(handleScanned);
    } catch (error) {
        console.warn('[cast] Looking for TVs by address failed:', error);
    } finally {
        scanning = false;
        if (scanTimer) clearTimeout(scanTimer);
        scanTimer = queryTimer ? setTimeout(scan, scanAgain ? 0 : SCAN_EVERY_MS) : null;
        scanAgain = false;
    }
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
    if (scanTimer) clearTimeout(scanTimer);
    queryTimer = null;
    scanTimer = null;
    heard.clear();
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
 * a query sent on the default one only would miss the TV when a VPN is the default route. TVs that
 * don't answer (the network doesn't pass the search on to them) are then looked for by address.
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
                handleResponse([...(packet.answers || []), ...(packet.additionals || [])] as Answer[], rinfo.address,
                    (questions) => socket.query(questions, () => {}));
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
    scanTimer = setTimeout(scan, SCAN_AFTER_MS);
};

/** Looks again from the start, on the networks the computer has now (a VPN may have been turned off) */
export const restartSearch = () => {
    close();
    searchDevices();
};

/** Stops looking for devices now (the backend is shutting down) */
export const stopSearching = close;
