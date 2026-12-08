import { RootState } from "../store";

export const selectDownloads = (state: RootState) => state.downloads.downloads;
export const selectPendingDownloads = (state: RootState) => state.downloads.pendingDownloads;
export const selectHasLoadedDownloads = (state: RootState) => state.downloads.hasLoadedDownloads;
export const selectCompleted = (state: RootState) => state.downloads.completed;
export const selectDownloadsError = (state: RootState) => state.downloads.downloadsError;
export const selectIsLoadingDownloads = (state: RootState) => state.downloads.isLoadingDownloads;
export const selectDownloadedFiles = (state: RootState) => state.downloads.downloadedFiles;
export const selectIsLoadingDownloadedFiles = (state: RootState) => state.downloads.isLoadingDownloadedFiles;
export const selectDownloadedFilesError = (state: RootState) => state.downloads.downloadedFilesError;
/** Downloads still running: not finished and not paused (queued ones included), and those still looking for peers */
export const selectActiveDownloadsCount = (state: RootState) => {
    const hashes = new Set<string>();
    state.downloads.downloads.forEach((download) => {
        // A queued download is reported paused too, but it starts by itself: it counts
        if (!download.done && (download.progress ?? 0) < 1 && (!download.paused || download.queued)) hashes.add(download.hash.toLowerCase());
    });
    state.downloads.pendingDownloads.forEach((pending) => hashes.add(pending.hash.toLowerCase()));
    return hashes.size;
};
