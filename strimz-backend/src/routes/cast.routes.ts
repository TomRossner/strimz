import { Router } from 'express';
import { command, getDevices, getStatus, start, stop, subtitles } from '../controllers/cast.controller.js';

const castRouter = Router();

castRouter.get('/devices', getDevices);
castRouter.get('/status', getStatus);
castRouter.post('/start', start);
castRouter.post('/command', command);
castRouter.post('/subtitles', subtitles);
castRouter.post('/stop', stop);

export default castRouter;
