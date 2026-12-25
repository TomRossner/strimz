import net from 'net';
import os from 'os';
import http from 'http';

/** A TV found by asking the network's addresses one by one */
export type ScannedDevice = { id: string; name: string; model: string; host: string };

const CAST_PORT = 8009;
/** Where a Chromecast describes itself, in plain HTTP */
const INFO_PORT = 8008;
const CONNECT_TIMEOUT_MS = 800;
const INFO_TIMEOUT_MS = 2500;
const MAX_INFO_LENGTH = 100000;
const AT_ONCE = 64;

const isPrivate = (address: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address);

/**
 * The /24 blocks around this computer's addresses on home networks. VPN tunnels are left out: they
 * have no hardware address, or a network of a single address.
 */
const blocksToScan = () => {
    const entries = Object.values(os.networkInterfaces())
        .flat()
        .filter((entry): entry is os.NetworkInterfaceInfo => !!entry && entry.family === 'IPv4' && !entry.internal
            && isPrivate(entry.address) && entry.mac !== '00:00:00:00:00:00' && entry.netmask !== '255.255.255.255');
    return {
        own: new Set(entries.map((entry) => entry.address)),
        blocks: [...new Set(entries.map((entry) => entry.address.split('.').slice(0, 3).join('.')))],
    };
};

const listensForCasts = (host: string) => new Promise<boolean>((resolve) => {
    const socket = net.connect({ host, port: CAST_PORT });
    const done = (open: boolean) => {
        socket.destroy();
        resolve(open);
    };
    socket.setTimeout(CONNECT_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
});

const read = (host: string, path: string) => new Promise<string | null>((resolve) => {
    const request = http.get({ host, port: INFO_PORT, path, signal: AbortSignal.timeout(INFO_TIMEOUT_MS) }, (response) => {
        if (response.statusCode !== 200) {
            response.resume();
            return resolve(null);
        }
        let text = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
            text += chunk;
            if (text.length > MAX_INFO_LENGTH) request.destroy();
        });
        response.on('end', () => resolve(text));
        response.on('error', () => resolve(null));
        response.on('close', () => resolve(null));
    });
    request.on('error', () => resolve(null));
});

const unescapeXml = (text: string) => text
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&(apos|#39);/g, "'").replace(/&amp;/g, '&');

/** The same id the TV announces itself with: its UDN without "uuid:" and dashes */
const toId = (udn: unknown, host: string) => String(udn ?? '').replace(/^uuid:/i, '').replace(/-/g, '').toLowerCase() || host;

/** The TV's name, model and id, from either of the two descriptions a Chromecast may give */
const describe = async (host: string): Promise<ScannedDevice | null> => {
    const xml = await read(host, '/ssdp/device-desc.xml');
    const tag = (name: string) => {
        const value = xml?.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1].trim();
        return value ? unescapeXml(value) : undefined;
    };
    const friendlyName = tag('friendlyName');
    if (friendlyName) return { id: toId(tag('UDN'), host), name: friendlyName, model: tag('modelName') || 'Chromecast', host };

    try {
        const info = JSON.parse(await read(host, '/setup/eureka_info?options=detail') || 'null');
        if (typeof info?.name !== 'string' || !info.name) return null;
        const model = info.detail?.model_name;
        return { id: toId(info.ssdp_udn, host), name: info.name, model: typeof model === 'string' && model ? model : 'Chromecast', host };
    } catch {
        return null;
    }
};

/**
 * Finds the TVs that multicast doesn't: many routers don't pass it between Wi-Fi and cable, and
 * VPNs and firewalls often drop it, while the TV itself can be reached.
 */
export const scanNetwork = async (onFound: (device: ScannedDevice) => void) => {
    const { own, blocks } = blocksToScan();
    await Promise.all(blocks.map(async (block) => {
        const hosts = Array.from({ length: 254 }, (_, index) => `${block}.${index + 1}`).filter((host) => !own.has(host));
        const worker = async () => {
            for (let host = hosts.shift(); host; host = hosts.shift()) {
                if (!await listensForCasts(host)) continue;
                const device = await describe(host);
                if (device) onFound(device);
            }
        };
        await Promise.all(Array.from({ length: AT_ONCE }, worker));
    }));
};
