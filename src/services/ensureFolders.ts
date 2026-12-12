import { existsSync, mkdirSync } from 'node:fs';
import type { AppPaths } from '../config/loadPaths.js';
import { logActivity } from '../db/database.js';

export type FolderWarning = {
  folder: string;
  error: string;
};

export function ensureMediaFolders(paths: AppPaths): FolderWarning[] {
  const folders = Array.from(
    new Set([
      paths.mediaRoot,
      paths.movies,
      ...(paths.extraMovieFolders ?? []),
      paths.tv,
      paths.artworkCache,
      paths.subtitlesCache,
      paths.temp,
      ...paths.downloadWatchFolders,
    ].filter(Boolean)),
  );

  const warnings: FolderWarning[] = [];

  for (const folder of folders) {
    if (existsSync(folder)) continue;
    try {
      mkdirSync(folder, { recursive: true });
    } catch (error) {
      warnings.push({
        folder,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  try {
    if (warnings.length) {
      logActivity('warn', 'system', 'Some media folders could not be created automatically', { warnings });
    } else {
      logActivity('info', 'system', 'Verified media folders exist', { folders });
    }
  } catch {
    /* database may not be ready yet */
  }

  return warnings;
}
