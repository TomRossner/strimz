import { app, BrowserWindow, dialog, globalShortcut } from 'electron';
import { createMainWindow } from './modules/mainWindow.js';
import { startBackend, waitForBackendReady } from './modules/backend.js';
import { attachIPCHandlers } from './modules/ipcHandlers.js';
import { setupAutoUpdater } from './modules/autoUpdater.js';
import { clearDownloadFolderAsync, ensureDefaultDownloadPath } from './modules/utils.js';
import { startStaticServer, stopStaticServer } from './modules/staticServer.js';
import log from 'electron-log';
import store from './store.js';
import { createTray } from './modules/tray.js';
import electronUpdater from "electron-updater";
import { isCasting, stopCastingBeforeQuit } from './modules/cast.js';

app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('ignore-gpu-blacklist');
// Keep fullscreen video on the same surface as DOM subtitles. A hardware
// overlay plane presents separately and tears when caption text updates.
app.commandLine.appendSwitch('disable-direct-composition-video-overlays');

if (store.get('hardwareAcceleration') === false) {
  app.disableHardwareAcceleration();
}

const { autoUpdater } = electronUpdater;
const isDev = !app.isPackaged;

let mainWindow;
let backendProcess;

let updateState = { available: false, downloaded: false };

const registerMediaShortcuts = (win) => {
  const send = () => {
    if (!win.isDestroyed()) win.webContents.send('media-play-pause');
  };

  for (const accelerator of ['MediaPlayPause', 'CommandOrControl+Alt+Space']) {
    try {
      globalShortcut.register(accelerator, send);
    } catch (error) {
      log.warn(`Could not register ${accelerator}`, error);
    }
  }
};

app.whenReady().then(async () => {
  ensureDefaultDownloadPath();
  attachIPCHandlers(isDev, updateState);

  if (!process.env.IS_BACKEND_PROCESS) {
    log.info("Starting backend process...");
    backendProcess = startBackend();

    try {
      await waitForBackendReady(backendProcess);
      
      // Start static server in production to serve app over HTTP (fixes YouTube embed referrer issues)
      if (!isDev) {
        try {
          const port = await startStaticServer();
          log.info(`Static server started on port ${port}`);
        } catch (err) {
          log.error('Failed to start static server:', err);
        }
      }
      
      mainWindow = createMainWindow(isDev);
      createTray(() => mainWindow);
      registerMediaShortcuts(mainWindow);

      const torrentArg = process.argv.find(arg => arg.endsWith(".torrent") || arg.startsWith("magnet:"));

      if (torrentArg) {
        const win = mainWindow;

        win.webContents.once('dom-ready', () => {
          const timeout = setTimeout(() => {
            win.webContents.send('external-torrent', torrentArg);
            clearTimeout(timeout);
          }, 2000);
        });
      }

      if (!isDev) {
        setupAutoUpdater(mainWindow, updateState);
        autoUpdater.autoInstallOnAppQuit = store.get("autoInstallOnQuit");
        log.info("Checking for updates...");
        // The renderer shows an update button in the nav bar, so no OS prompt here.
        autoUpdater.checkForUpdates().catch((err) => log.error('Update check failed:', err));
      } else {
        globalShortcut.register('CommandOrControl+Shift+G', () => {
          const gpuWindow = new BrowserWindow({
            width: 900,
            height: 700,
          });

          gpuWindow.loadURL('chrome://gpu');
        });
      }
    } catch (error) {
      log.error("Error waiting for backend:", error);
      dialog.showErrorBox('Backend Startup Error', 'The backend application failed to start. Please check the logs for more information.');
      app.quit();
    }
  } else {
    log.warn("Running as backend process (this should not happen in main.js).");
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createMainWindow(isDev);
  });
});

let castStoppedForQuit = false;

app.on('before-quit', async (event) => {
  // A movie playing on a TV is stopped there first: the backend that sends it is about to close
  if (isCasting() && !castStoppedForQuit && backendProcess) {
    event.preventDefault();
    castStoppedForQuit = true;
    await stopCastingBeforeQuit();
    app.quit();
    return;
  }
  globalShortcut.unregisterAll();
  if (backendProcess) {
    log.info("Killing backend process...");
    backendProcess.kill();
  }
  // Stop static server
  await stopStaticServer();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', async (event) => {
  const downloadsFolderPath = store.get('downloadsFolderPath');
  const shouldClear = store.get('clearOnExit', false);

  const autoInstallOnQuit = store.get('autoInstallOnQuit');
  log.info("Auto install on quit: ", autoInstallOnQuit);

  if (shouldClear && downloadsFolderPath) {
    event.preventDefault();
    try {
      await clearDownloadFolderAsync(downloadsFolderPath);
      
      if (autoInstallOnQuit && updateState.downloaded) {
        autoUpdater.quitAndInstall();
      }
    } finally {
      app.exit();
    }
  }
});