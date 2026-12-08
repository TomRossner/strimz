import { getAllDownloads, getDownloadedFiles } from '@/services/downloads';
import { DownloadProgressData } from '@/utils/types';
import { TorrentStatus } from '@/utils/torrentStatus';
import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
import type { PayloadAction } from '@reduxjs/toolkit';

export type DownloadedFile = {
    name: string;
    path: string;
    size: number;
    modified: string;
    extension: string;
}

interface DownloadsState {
  downloadsError: string | null;
  isLoadingDownloads: boolean;
  downloads: Download[];
  /** Added, but still looking for peers: not downloading yet */
  pendingDownloads: PendingDownload[];
  /** The backend's list has arrived at least once */
  hasLoadedDownloads: boolean;
  completed: string[];
  downloadedFiles: DownloadedFile[];
  isLoadingDownloadedFiles: boolean;
  downloadedFilesError: string | null;
}

export type Download = DownloadProgressData & {
    name: string;
    title: string;
}

export type PendingDownload = TorrentStatus & {
    hash: string;
    title: string;
    slug: string;
    startedAt: number;
}

const initialState: DownloadsState = {
  downloads: [],
  pendingDownloads: [],
  hasLoadedDownloads: false,
  completed: [],
  downloadsError: null,
  isLoadingDownloads: false,
  downloadedFiles: [],
  isLoadingDownloadedFiles: false,
  downloadedFilesError: null,
}

export const fetchAllDownloadsAsync = createAsyncThunk(
    'downloads/fetchAllDownloads',
    async (_, {rejectWithValue}) => {
        try {
            const {data: {downloads, pending}} = await getAllDownloads();
            return { downloads: downloads as Download[], pending: (pending ?? []) as PendingDownload[] };
        } catch (error) {
            return rejectWithValue(error);
        }
    }
)

export const fetchDownloadedFilesAsync = createAsyncThunk(
    'downloads/fetchDownloadedFiles',
    async (dir: string, {rejectWithValue}) => {
        try {
            const {data: {files}} = await getDownloadedFiles(dir);
            return files;
        } catch (error) {
            return rejectWithValue(error);
        }
    }
)

const downloadsSlice = createSlice({
  name: 'downloads',
  initialState,
  reducers: {
    setDownloads: (state, action: PayloadAction<Download[]>) => {
        state.downloads = action.payload;
    },
    setCompleted: (state, action: PayloadAction<string[]>) => {
        state.completed = action.payload;
    },
    removeDownload: (state, action: PayloadAction<string>) => {
        const hash = action.payload.toLowerCase();
        state.downloads = state.downloads.filter(d => d.hash.toLowerCase() !== hash);
        state.pendingDownloads = state.pendingDownloads.filter(d => d.hash.toLowerCase() !== hash);
        state.completed = state.completed.filter(c => c !== hash);
    },
    /** A download's state as it changes (paused, queued, done), so what reads the store (the Downloads badge) follows */
    updateDownloadStatus: (state, action: PayloadAction<{ hash: string } & Partial<Pick<Download, 'paused' | 'queued' | 'done' | 'progress'>>>) => {
        const { hash, ...status } = action.payload;
        const download = state.downloads.find((d) => d.hash.toLowerCase() === hash.toLowerCase());
        if (download) Object.assign(download, status);
    },
    removeDownloadedFile: (state, action: PayloadAction<string>) => {
        const filePath = action.payload;
        state.downloadedFiles = state.downloadedFiles.filter(f => f.path !== filePath && !f.path.includes(filePath));
    },
  },
  extraReducers(builder) {
      builder
        .addCase(fetchAllDownloadsAsync.fulfilled, (state, action) => {
            state.downloads = action.payload.downloads;
            state.pendingDownloads = action.payload.pending;
            state.hasLoadedDownloads = true;
            state.downloadsError = null;
            state.isLoadingDownloads = false;
        })
        .addCase(fetchAllDownloadsAsync.rejected, (state, action) => {
            state.downloadsError = action.payload as string;
            state.isLoadingDownloads = false;
            // Nothing more will come: don't leave the page waiting on it
            state.hasLoadedDownloads = true;
        })
        .addCase(fetchAllDownloadsAsync.pending, (state) => {
            state.isLoadingDownloads = true;
            state.downloadsError = null;
        })
        .addCase(fetchDownloadedFilesAsync.fulfilled, (state, action) => {
            state.downloadedFiles = action.payload;
            state.downloadedFilesError = null;
            state.isLoadingDownloadedFiles = false;
        })
        .addCase(fetchDownloadedFilesAsync.rejected, (state, action) => {
            state.downloadedFilesError = action.payload as string;
            state.isLoadingDownloadedFiles = false;
        })
        .addCase(fetchDownloadedFilesAsync.pending, (state) => {
            state.isLoadingDownloadedFiles = true;
            state.downloadedFilesError = null;
        })
  },
});

export const { setDownloads, setCompleted, removeDownload, removeDownloadedFile, updateDownloadStatus } = downloadsSlice.actions;
export default downloadsSlice.reducer;