import { ipcMain, dialog, shell, BrowserWindow, app, Notification } from 'electron';
import store from '../store.js';
import path from 'path';
import fs from 'fs';
import fsPromises from 'fs/promises';
import { DEFAULT_DOWNLOADS_PATH } from '../constants.js';
import electronUpdater from 'electron-updater';
import { setupAutoUpdater } from './autoUpdater.js';
import { checkVpn } from './checkVpn.js';
import { checkDisk } from './checkDiskSpace.js';
import chardet from "chardet";
import iconv from "iconv-lite";
import { convertSRTtoVTT, waitForFile } from './utils.js';

const { autoUpdater } = electronUpdater;

export function attachIPCHandlers(isDev, updateState) {
  ipcMain.handle('get-auto-install-setting', () => {
    return store.get("autoInstallOnQuit");
  });

  ipcMain.handle('get-clear-on-exit-setting', () => {
    return store.get("clearOnExit");
  });

  ipcMain.handle('open-directory-dialog', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory'],
    });

    if (res.canceled || res.filePaths.length === 0) return null;

    const selectedPath = res.filePaths[0];
    const isStrimzAlready = path.basename(selectedPath).toLowerCase() === 'strimz';

    const finalPath = isStrimzAlready
      ? selectedPath
      : path.join(selectedPath, 'strimz');

    if (!fs.existsSync(finalPath)) {
      fs.mkdirSync(finalPath, { recursive: true });
    }

    store.set('downloadsFolderPath', finalPath);

    return finalPath;
  });

  ipcMain.handle('open-subtitles-directory-dialog', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openDirectory', 'createDirectory'],
    });

    if (res.canceled || res.filePaths.length === 0) return null;

    return res.filePaths[0];
  });

  ipcMain.handle('open-subtitle-file-dialog', async () => {
    const res = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [
        { name: 'Subtitle Files', extensions: ['srt', 'vtt', 'sub', 'sbv', 'ass', 'ssa'] },
        { name: 'All Files', extensions: ['*'] }
      ]
    });

    if (res.canceled || res.filePaths.length === 0) return null;

    return res.filePaths[0];
  });

  ipcMain.handle('detect-subtitles-language', async (event, filePath) => {
    try {
      await waitForFile(filePath);

      const buffer = await fsPromises.readFile(filePath);
      const encoding = chardet.detect(buffer) || 'utf8';
      const content = iconv.decode(buffer, encoding);

      return content;
    } catch (err) {
      console.error('Failed to read subtitle file:', err);
      return null;
    }
  });
  ipcMain.handle('convert-srt-to-vtt', async (event, srtFilePath, lang) => {
    try {
      const vtt = await convertSRTtoVTT(srtFilePath, lang);
      return vtt;
    } catch (err) {
      console.error('Failed to read subtitle file:', err);
      return null;
    }
  });

  // Finds a subtitle file used before: by its name in the subtitles folder(s), then at the
  // path it was used from. Returns the path found, or null.
  ipcMain.handle('find-subtitle-file', async (event, savedPath, fileName, dirs = []) => {
    const name = fileName || (savedPath ? path.basename(savedPath) : '');
    const candidates = [
      ...(name ? dirs.filter(Boolean).map((dir) => path.join(dir, name)) : []),
      ...(savedPath ? [savedPath] : []),
    ];

    for (const candidate of candidates) {
      try {
        const stats = await fsPromises.stat(candidate);
        if (stats.isFile() && stats.size > 0) return candidate;
      } catch {
        // Not there: try the next location
      }
    }
    return null;
  });

  ipcMain.handle('get-downloads-folder-path', () => {
    return store.get('downloadsFolderPath');
  });

  ipcMain.handle('get-default-downloads-path', () => {
    if (!fs.existsSync(DEFAULT_DOWNLOADS_PATH)) {
      fs.mkdirSync(DEFAULT_DOWNLOADS_PATH, { recursive: true });
    }
    return DEFAULT_DOWNLOADS_PATH;
  });

  ipcMain.handle('get-settings', () => {
    return store.store;
  });
  
  ipcMain.handle('check-vpn-connection', () => {
    return checkVpn(isDev);
  });
  
  ipcMain.handle('check-disk-space', () => {
    return checkDisk(store.get('downloadsFolderPath'));
  });

  ipcMain.on('subscribe-to-updates', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    setupAutoUpdater(win, updateState);
  });
  
  ipcMain.on('save-setting', (event, key, value) => {
    store.set(key, value);
  });

  ipcMain.on("update-auto-install-setting", (event, value) => {
    store.set("autoInstallOnQuit", value);
    autoUpdater.autoInstallOnAppQuit = value;
  });

  ipcMain.on("update-clear-on-exit-setting", (event, value) => {
    store.set("clearOnExit", value);
  });

  ipcMain.on('check-for-updates', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;

    if (isDev) {
      console.log('Skipping update check: app is in development');
      win.webContents.send('update-check-skipped', 'Update check skipped in development mode.');
      return;
    }

    win.webContents.send('checking-for-update');

    autoUpdater.checkForUpdates().catch((err) => {
      console.error('Error while checking for updates:', err);
      if (!win.isDestroyed()) {
        win.webContents.send('update-check-failed', err?.message || 'Unknown error');
      }
    });
  });

  ipcMain.on('open-folder', (event, folderPath) => {
    if (folderPath) shell.openPath(folderPath);
  });

  ipcMain.on('quit-app', () => {
    app.quit();
  });

  ipcMain.on('restart-app', () => {
    app.relaunch();
    app.exit();
  });

  ipcMain.on('set-always-on-top', (event, value) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.setAlwaysOnTop(Boolean(value));
    store.set('alwaysOnTop', Boolean(value));
  });

  ipcMain.on('notify', (_event, payload) => {
    const title = payload?.title || 'Strimz';
    const body = payload?.body || '';
    if (Notification.isSupported()) {
      new Notification({ title, body }).show();
    }
  });

  ipcMain.on('install-update-now', () => {
    console.log('Installing update and quitting...');
    setTimeout(() => {
      autoUpdater.quitAndInstall();
    }, 1000);
  });
}