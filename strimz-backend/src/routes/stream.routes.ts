
import { Router } from "express";
import { probeStream, syncSubtitles, transcodeStart, transcodeStream } from "../controllers/transcode.controller.js";
import { deleteTorrent, getTorrentData, getTorrentMedia, handleNewStream, pauseTorrent, resumeTorrent, restoreTorrent, stopSeeding, streamFileByPath } from "../controllers/stream.controller.js";

const streamRouter = Router();

// File streaming route must come before :slug route to avoid conflicts
streamRouter.get('/file/stream', streamFileByPath);
// Audio the player can't play (DTS, AC3...), converted: also before :slug
streamRouter.get('/probe', probeStream);
streamRouter.get('/transcode/start', transcodeStart);
streamRouter.get('/transcode', transcodeStream);
// Subtitles lined up with the movie's speech
streamRouter.post('/subsync', syncSubtitles);
streamRouter.get('/files/:hash', getTorrentMedia);
streamRouter.post('/stop-seed/:hash', stopSeeding);
streamRouter.post('/restore', restoreTorrent);
streamRouter.get('/:slug', handleNewStream);
streamRouter.post('/get-torrent-data', getTorrentData);
streamRouter.post('/pause/:hash', pauseTorrent);
streamRouter.post('/play/:hash', resumeTorrent);
// Route for file-only deletes (no hash) - must come before /delete/:hash
streamRouter.delete('/delete', deleteTorrent);
streamRouter.delete('/delete/:hash', deleteTorrent);

export default streamRouter;