import { existsSync } from 'node:fs';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { importMovieFromFile } from './importMovie.js';
import { isUnderDirectory } from './fileOrganize.js';

export type QueueActionResult = {
  ok: boolean;
  message: string;
  status?: string;
};

function getQueueRow(id: number) {
  return getDb()
    .prepare(
      `SELECT id, source_path, status, title_guess, error_message, media_guess
       FROM processing_queue WHERE id = ?`,
    )
    .get(id) as
    | {
        id: number;
        source_path: string;
        status: string;
        title_guess: string | null;
        error_message: string | null;
        media_guess: string | null;
      }
    | undefined;
}

async function importSource(
  paths: AppPaths,
  filePath: string,
): Promise<{ ok: boolean; message: string; title?: string; kind: string }> {
  const underLibrary =
    isUnderDirectory(filePath, paths.movies) || isUnderDirectory(filePath, paths.tv);
  const episodeParsed = parseEpisodeFilename(filePath);

  if (episodeParsed) {
    const result = await importEpisodeFromFile(paths, filePath, {
      copyIntoLibrary: !underLibrary,
      moveSource: !underLibrary,
    });
    return {
      ok: result.ok,
      message: result.message,
      title: result.showTitle
        ? `${result.showTitle} S${String(result.season).padStart(2, '0')}E${String(result.episode).padStart(2, '0')}`
        : undefined,
      kind: 'episode',
    };
  }

  const result = await importMovieFromFile(paths, filePath, {
    organiseIntoLibrary: !underLibrary,
    moveSource: !underLibrary,
  });
  return {
    ok: result.ok,
    message: result.message,
    title: result.title,
    kind: 'movie',
  };
}

export async function approveQueueItem(
  paths: AppPaths,
  id: number,
): Promise<QueueActionResult> {
  const row = getQueueRow(id);
  if (!row) return { ok: false, message: 'Queue item not found' };

  if (!existsSync(row.source_path)) {
    getDb()
      .prepare(
        `UPDATE processing_queue
         SET status = 'skipped', error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
      .run('Source file no longer exists', id);
    return { ok: false, message: 'Source file no longer exists', status: 'skipped' };
  }

  getDb()
    .prepare(
      `UPDATE processing_queue
       SET status = 'processing', requires_confirmation = 0, updated_at = datetime('now')
       WHERE id = ?`,
    )
    .run(id);

  try {
    const result = await importSource(paths, row.source_path);
    if (result.ok) {
      getDb()
        .prepare(
          `UPDATE processing_queue
           SET status = 'done', title_guess = ?, media_guess = ?, error_message = NULL,
               updated_at = datetime('now')
           WHERE id = ?`,
        )
        .run(result.title ?? path.basename(row.source_path), result.kind, id);
      logActivity('info', 'queue', 'Queue item approved', { id, filePath: row.source_path });
      return { ok: true, message: result.message, status: 'done' };
    }

    getDb()
      .prepare(
        `UPDATE processing_queue
         SET status = 'review', error_message = ?, requires_confirmation = 1,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
      .run(result.message, id);
    return { ok: false, message: result.message, status: 'review' };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    getDb()
      .prepare(
        `UPDATE processing_queue
         SET status = 'error', error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      )
      .run(message, id);
    return { ok: false, message, status: 'error' };
  }
}

export async function retryQueueItem(paths: AppPaths, id: number): Promise<QueueActionResult> {
  const row = getQueueRow(id);
  if (!row) return { ok: false, message: 'Queue item not found' };

  getDb()
    .prepare(
      `UPDATE processing_queue
       SET status = 'pending', error_message = NULL, requires_confirmation = 0,
           updated_at = datetime('now')
       WHERE id = ?`,
    )
    .run(id);

  logActivity('info', 'queue', 'Queue item queued for retry', { id, filePath: row.source_path });
  return approveQueueItem(paths, id);
}

export function dismissQueueItem(id: number): QueueActionResult {
  const row = getQueueRow(id);
  if (!row) return { ok: false, message: 'Queue item not found' };

  getDb()
    .prepare(
      `UPDATE processing_queue
       SET status = 'skipped', error_message = COALESCE(error_message, 'Dismissed by admin'),
           requires_confirmation = 0, updated_at = datetime('now')
       WHERE id = ?`,
    )
    .run(id);

  logActivity('info', 'queue', 'Queue item dismissed', { id, filePath: row.source_path });
  return { ok: true, message: 'Dismissed', status: 'skipped' };
}
