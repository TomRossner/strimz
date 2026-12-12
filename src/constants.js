import { app } from "electron";
import path from "path";

// Packaged builds use their own port, so an installed copy can run alongside a dev session
const BACKEND_PORT = app.isPackaged ? 3004 : 3003;
// The backend only listens on 127.0.0.1: name it, so Node never tries IPv6 (::1) first
const API_URL = `http://127.0.0.1:${BACKEND_PORT}/api`;
const CLIENT_URL = 'http://localhost:5173';
const DEFAULT_DOWNLOADS_PATH = path.join(app.getPath('downloads'), 'strimz');

export {
    BACKEND_PORT,
    API_URL,
    CLIENT_URL,
    DEFAULT_DOWNLOADS_PATH,
}