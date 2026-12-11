import { mkdirSync } from 'node:fs';
import type { AppPaths } from '../config/loadPaths.js';
import { logActivity } from '../db/database.js';

export function ensureMediaFolders(paths: AppPaths): void {
  const folders = [
    paths.mediaRoot,
    paths.movies,
    paths.tv,
    paths.artworkCache,
    paths.subtitlesCache,
    paths.temp,
    ...paths.downloadWatchFolders,
  ];

  for (const folder of folders) {
    mkdirSync(folder, { recursive: true });
  }

  logActivity('info', 'system', 'Verified media folders exist', { folders });
}
