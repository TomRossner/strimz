import { Settings } from "@/store/settings/settings.slice";

export {}

declare global {
    interface Window {
        electronAPI: {
            openFolder: (path: string) => void;
            quitApp: () => void;
            restartApp: () => void;
            checkForUpdates: () => void;
            installUpdateNow: () => void;
            updateAutoInstallSetting: (bool: boolean) => void;
            updateClearOnExitSetting: (bool: boolean) => void;
            saveSetting: (key: string, value: unknown) => void;
            setAlwaysOnTop: (value: boolean) => void;
            /** Opens the app's release notes (GitHub releases) in the browser */
            openChangelog: () => void;
            notify: (title: string, body: string) => void;
            /** A movie is playing on a TV (or stopped): the computer stays awake meanwhile */
            setCastActive?: (active: boolean) => void;

            openDirectoryDialog: () => Promise<string | null>;
            openSubtitlesDirectoryDialog: () => Promise<string | null>;
            openSubtitleFileDialog: () => Promise<string | null>;
            readClipboardText: () => Promise<string>;
            listSubtitleFiles: (dir: string) => Promise<{ name: string; path: string; size: number; modified: number }[]>;
            deleteSubtitleFile: (filePath: string, dir: string) => Promise<boolean>;
            getDefaultDownloadsPath: () => Promise<string>;
            getAutoInstallSetting: () => Promise<boolean>;
            getClearOnExitSetting: () => Promise<boolean>;
            getDownloadsFolderPath: () => Promise<string>;
            getSettings: () => Promise<Settings>;
            checkVpnConnection: () => Promise<boolean>;
            checkDiskSpace: () => Promise<unknown>;
            detectSubtitlesLanguage: (filePath: string) => Promise<string | null>;
            convertSRTtoVTT: (srtFilePath: string, lang: string) => Promise<string | null>;
            findSubtitleFile: (savedPath: string, fileName: string, dirs: string[]) => Promise<string | null>;
            
            onCheckingForUpdate: (cb) => void;
            onUpdateAvailable: (cb) => void;
            onUpdateNotAvailable: (cb) => void;
            onDownloadProgress: (cb) => void;
            onUpdateDownloaded: (cb) => void;
            onUpdateCheckSkipped: (cb) => void;
            onUpdateCheckFailed: (cb) => void;
            onExternalTorrent: (cb) => void;
            onMediaPlayPause: (cb: () => void) => void;

            offCheckingForUpdate: (cb) => void,
            offUpdateAvailable: (cb) => void,
            offUpdateNotAvailable: (cb) => void,
            offUpdateDownloaded: (cb) => void,
            offUpdateCheckSkipped: (cb) => void,
            offUpdateCheckFailed: (cb) => void,
            offDownloadProgress: (cb) => void,
            offExternalTorrent: (cb) => void,
            offMediaPlayPause: () => void,

            ipcRenderer: {
                send: (channel, data?) => void,
                on: (channel, data?) => void,
                removeAllListeners: (channel) => void,
                invoke: (channel, ...args) => Promise<unknown>,
            }
        }
    }
}