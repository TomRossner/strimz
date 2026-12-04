import { app } from "electron";
import path from "path";

// Packaged builds use their own port, so an installed copy can run alongside a dev session
const BACKEND_PORT = app.isPackaged ? 3004 : 3003;
const API_URL = `http://localhost:${BACKEND_PORT}/api`;
const CLIENT_URL = 'http://localhost:5173';
const DEFAULT_DOWNLOADS_PATH = path.join(app.getPath('downloads'), 'strimz');

export {
    BACKEND_PORT,
    API_URL,
    CLIENT_URL,
    DEFAULT_DOWNLOADS_PATH,
}