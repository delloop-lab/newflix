import { access, rename } from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { parseMovieFilename } from './filenameParse.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { importMovieFromFile } from './importMovie.js';
import { cleanupDownloadReleaseFolder, isUnderDirectory } from './fileOrganize.js';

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

const ACTIVE_STATUSES = `('pending', 'review', 'error', 'processing')`;

function guessTitle(filePath: string): string {
  const episode = parseEpisodeFilename(filePath);
  if (episode) {
    return `${episode.showTitle} S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`;
  }
  const movie = parseMovieFilename(filePath);
  return movie.year ? `${movie.title} (${movie.year})` : movie.title;
}

/**
 * Puts a file that could not be added to the library into the Review queue.
 * Items the admin dismissed stay dismissed, so nightly scans don't keep re-adding them.
 */
export function recordImportFailure(sourcePath: string, kind: 'movie' | 'episode', message: string): void {
  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, status FROM processing_queue WHERE LOWER(source_path) = LOWER(?) ORDER BY id DESC LIMIT 1`,
    )
    .get(sourcePath) as { id: number; status: string } | undefined;
  if (existing?.status === 'skipped') return;
  if (existing && existing.status !== 'done') {
    db.prepare(
      `UPDATE processing_queue
       SET status = 'review', media_guess = ?, title_guess = ?, error_message = ?,
           requires_confirmation = 1, updated_at = datetime('now')
       WHERE id = ?`,
    ).run(kind, guessTitle(sourcePath), message, existing.id);
    return;
  }
  db.prepare(
    `INSERT INTO processing_queue (source_path, status, media_guess, title_guess, error_message, requires_confirmation)
     VALUES (?, 'review', ?, ?, ?, 1)`,
  ).run(sourcePath, kind, guessTitle(sourcePath), message);
}

export function clearImportFailure(sourcePath: string): void {
  getDb()
    .prepare(
      `UPDATE processing_queue
       SET status = 'done', error_message = NULL, requires_confirmation = 0, updated_at = datetime('now')
       WHERE LOWER(source_path) = LOWER(?) AND status IN ${ACTIVE_STATUSES}`,
    )
    .run(sourcePath);
}

function isInLibraryFolder(paths: AppPaths, filePath: string): boolean {
  return [paths.movies, ...(paths.extraMovieFolders ?? []), paths.tv]
    .filter(Boolean)
    .some((root) => isUnderDirectory(filePath, root));
}

function torlnkStagingDir(paths: AppPaths): string {
  return path.join(path.dirname(path.resolve(paths.database)), 'torlnk-staging');
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function importSource(
  paths: AppPaths,
  filePath: string,
): Promise<{ ok: boolean; message: string; title?: string; kind: string }> {
  const underLibrary = isInLibraryFolder(paths, filePath);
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

  if (!(await fileExists(row.source_path))) {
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
      cleanupDownloadReleaseFolder(row.source_path, [torlnkStagingDir(paths)]);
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

const INVALID_NAME_CHARS = /[\\/:*?"<>|]/;

/** Renames the queued file on disk (same folder) and immediately tries to add it again. */
export async function renameQueueItem(paths: AppPaths, id: number, newName: string): Promise<QueueActionResult> {
  const row = getQueueRow(id);
  if (!row) return { ok: false, message: 'Queue item not found' };

  const ext = path.extname(row.source_path);
  let name = String(newName ?? '').trim();
  if (!name) return { ok: false, message: 'Enter a new file name' };
  if (INVALID_NAME_CHARS.test(name)) {
    return { ok: false, message: 'File names cannot contain \\ / : * ? " < > |' };
  }
  if (path.extname(name).toLowerCase() !== ext.toLowerCase()) name += ext;

  // Without a year in the file name, matching falls back to the folder name's title,
  // which may carry the same misspelling — so borrow the folder's year instead.
  const stem = name.slice(0, -ext.length);
  if (!parseMovieFilename(name).year && !parseEpisodeFilename(name)) {
    const folderYear = parseMovieFilename(path.dirname(row.source_path)).year;
    if (folderYear) name = `${stem} (${folderYear})${ext}`;
  }

  const dest = path.join(path.dirname(row.source_path), name);
  if (dest.toLowerCase() !== row.source_path.toLowerCase()) {
    if (!(await fileExists(row.source_path))) {
      return { ok: false, message: 'Source file no longer exists' };
    }
    if (await fileExists(dest)) return { ok: false, message: `A file named "${name}" already exists there` };
    try {
      await rename(row.source_path, dest);
    } catch (error) {
      return { ok: false, message: `Could not rename: ${error instanceof Error ? error.message : String(error)}` };
    }
    getDb()
      .prepare(
        `UPDATE processing_queue SET source_path = ?, title_guess = ?, updated_at = datetime('now') WHERE id = ?`,
      )
      .run(dest, guessTitle(dest), id);
    logActivity('info', 'queue', `Renamed "${path.basename(row.source_path)}" to "${name}"`, { id });
  }
  return retryQueueItem(paths, id);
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
