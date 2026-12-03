/**
 * Stops a video element's download. A <video> taken out of the page keeps loading until the
 * browser gets round to collecting it, holding one of the 6 connections it allows per server;
 * the stream of a paused torrent never ends, so such a connection stays taken. A few of them
 * and the next video's requests wait in a queue: the player shows the poster and never starts.
 */
export const releaseVideo = (video: HTMLVideoElement | null | undefined) => {
    if (!video) return;
    // Still in the page: not leaving it. React's StrictMode runs effect cleanups once on mount
    // without removing anything, and stripping the source then left the video with none.
    if (video.isConnected) return;
    // Playing in picture-in-picture outlives the page it came from
    if (typeof document !== 'undefined' && document.pictureInPictureElement === video) return;
    try {
        video.pause();
        video.removeAttribute('src');
        video.querySelectorAll('source').forEach((source) => source.removeAttribute('src'));
        video.load();
    } catch (error) {
        console.error('Failed to release a video element:', error);
    }
};
