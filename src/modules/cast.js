import { powerSaveBlocker } from 'electron';
import http from 'http';
import log from 'electron-log';
import { API_URL } from '../constants.js';

// While a movie plays on a TV, it comes from this computer: it must not fall asleep
let blockerId = null;

export function isCasting() {
  return blockerId !== null;
}

export function setCastActive(active) {
  if (active && blockerId === null) {
    blockerId = powerSaveBlocker.start('prevent-app-suspension');
    log.info('Casting: the computer stays awake');
  } else if (!active && blockerId !== null) {
    powerSaveBlocker.stop(blockerId);
    blockerId = null;
    log.info('Casting ended: the computer may sleep again');
  }
}

/**
 * Stops the movie on the TV before the app (and its backend) closes, so the TV doesn't wait on a
 * movie that is gone. Never takes more than a few seconds.
 */
export function stopCastingBeforeQuit() {
  return new Promise((resolve) => {
    const request = http.request(`${API_URL}/cast/stop`, { method: 'POST', timeout: 3000 }, (response) => {
      response.resume();
      response.on('end', resolve);
    });
    request.on('error', resolve);
    request.on('timeout', () => {
      request.destroy();
      resolve();
    });
    request.end();
  }).finally(() => setCastActive(false));
}
