import os from 'os';

const toNumber = (address: string) => address.split('.')
    .reduce((value, part) => ((value << 8) | (Number(part) & 255)) >>> 0, 0);

/**
 * The computer's address the device can reach: the one on the device's own network. With a VPN
 * on, the first address found is often the VPN's, which the TV can't reach.
 */
export const localAddressFor = (deviceHost: string): string | null => {
    const candidates = Object.values(os.networkInterfaces())
        .flat()
        .filter((entry): entry is os.NetworkInterfaceInfo => !!entry && entry.family === 'IPv4' && !entry.internal);

    const device = toNumber(deviceHost);
    const sameNetwork = candidates.find((entry) => {
        const mask = toNumber(entry.netmask);
        return (toNumber(entry.address) & mask) === (device & mask);
    });
    return sameNetwork?.address ?? candidates[0]?.address ?? null;
};
