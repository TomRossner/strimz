# 🎬 Strimz

**Strimz** is a desktop app for browsing movies and **streaming them straight from torrents**: no waiting for the download to finish. Open a `.torrent` file, paste a magnet link, or pick a movie from the built-in library, and playback starts as soon as enough of it has arrived.

Built with **Electron**, **React** and **Node.js** (WebTorrent), with subtitles, watch history, downloads management and a little game to play while a movie loads.

> ⚠️ This project is intended for educational and personal use only. Strimz uses publicly available torrent metadata and does **not** host or promote copyrighted content.

---

## ✨ Features

### 🍿 Browse & discover
- **Movie library** with search, filters (genre, quality, rating, year, sorting) and optional load-on-scroll
- **Home rails**: In theatres, Trending this week, Because you watched…, Continue watching and Recently watched
- **Movie details** with trailer, summary, cast tab, genres, release year, quality tags and torrent health (seeds/peers)
- **Favorites**, **Watch list** and **custom lists**
- **History** as a poster grid with *Watch again*

### ▶️ Streaming
- Stream from the library, a **`.torrent` file** (Strimz registers itself as a `.torrent` handler) or a **magnet link**
- Torrent loading stages with *Try again* if a torrent stalls
- **Audio conversion** for codecs the player can't decode (DTS, AC3, TrueHD) via FFmpeg
- Resume where you left off, *play next* overlay and keyboard shortcuts
- Optional VPN check and reminder before streaming

### 📄 Subtitles
- Automatic subtitle search (OpenSubtitles), best matches listed first per language, also for magnet links and local files
- Load your own `.srt` files
- **Auto-sync** with speed correction, plus a manual delay control
- Adjustable font size and style, correct right-to-left rendering (Hebrew, Arabic)
- Downloaded subtitles are saved and can be managed from Settings

### ⬇️ Downloads
- Downloads page with progress, speed, size and posters
- Pause, queue, cancel and delete (with confirmation); magnet downloads resume after a restart
- Play finished or in-progress downloads directly
- Disk-space check before starting

### 🎮 Popcorn Catch
A small game, with sound, to play while a movie is loading. The movie starts as soon as you close it.

### ⚙️ Settings & app
- Download and subtitles folders, active downloads, max download/upload speed and max connections
- Clear downloads on exit, reopen the last title at startup, auto-update on quit
- **Automatic updates** from GitHub releases, with an in-app changelog
- Bug/feedback report page
- System tray integration

---

## 🛠️ Tech Stack

| Part | Technologies |
| --- | --- |
| Desktop shell | Electron, electron-builder, electron-updater, electron-store |
| Frontend (`strimz-client`) | React 19, Vite, TypeScript, Redux Toolkit, React Router, Tailwind CSS, Framer Motion, Vidstack |
| Backend (`strimz-backend`) | Node.js, Express, TypeScript, WebTorrent, Socket.IO, FFmpeg (`ffmpeg-static`) |
| Data sources | YTS, TMDB, OpenSubtitles |

---

## 📁 Project Structure

```
strimz-electron/
├── src/               # Electron main process (window, tray, IPC, updater, backend launcher)
├── strimz-client/     # React frontend (Vite)
├── strimz-backend/    # Express + WebTorrent backend (runs from strimz-backend/dist)
└── node-bin/          # node.exe bundled with the Windows build to run the backend
```

---

## 📦 Getting Started

### Prerequisites
- Node.js 20+
- npm

### Install

```bash
# Clone the repo
git clone https://github.com/TomRossner/strimz.git
cd strimz

# Root (Electron) dependencies
npm install

# Backend dependencies + build (Electron runs the backend from strimz-backend/dist)
cd strimz-backend
npm install
npm run build

# Frontend dependencies
cd ../strimz-client
npm install
cd ..
```

### Environment variables

Create `strimz-backend/.env`:

```env
PORT=
CLIENT_URL=
TMDB_BASE=
TMDB_API_KEY=
TMDB_READ_ACCESS_TOKEN=
OPENSUBTITLES_KEY=
SUBTITLES_API_URL=
SUBTITLES_API_KEY=
SUBTITLES_API_HOST=
```

Optionally, create a `.env` at the project root for the VPN check (skipped when the keys are missing):

```env
VPNAPIIO_KEY=
PROXYCHECKIO_KEY=
```

### Run in development

```bash
npm run dev
```

This starts the Vite dev server and Electron, which launches the backend.

> 💡 After changing backend code, rebuild it with `npm run build:backend` (or `npm run build` inside `strimz-backend`) — the app runs the compiled `dist`, not the TypeScript source.

### Build an installer

```bash
npm run dist
```

Builds the frontend and backend, then packages the app with electron-builder into `dist/` (NSIS installer on Windows, DMG on macOS, deb/AppImage on Linux).

---

## 📄 License

[MIT](LICENSE) © Tom Rossner
