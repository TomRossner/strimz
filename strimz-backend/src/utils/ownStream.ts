/**
 * The video to read must be one this server streams (a torrent or a downloaded file), never
 * another address or a file path: ffmpeg would read whatever it is given.
 * Returns the address for ffmpeg, and a key that stays the same between sessions.
 */
export const ownStreamUrl = (value: unknown) => {
    if (typeof value !== 'string' || !value) return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const port = String(process.env.PORT || 3003);
    if (url.protocol !== 'http:' || !['localhost', '127.0.0.1'].includes(url.hostname) || url.port !== port) return null;
    if (!url.pathname.startsWith('/api/stream/')) return null;
    if (/^\/api\/stream\/(transcode|probe)\b/.test(url.pathname)) return null;

    url.hostname = '127.0.0.1';
    const key = new URL(url);
    key.searchParams.delete('sid');
    return { src: url.toString(), key: key.toString() };
};
