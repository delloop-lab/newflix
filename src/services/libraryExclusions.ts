import path from 'node:path';
import { getDb, logActivity } from '../db/database.js';
import { isUnderDirectory } from './fileOrganize.js';

export type LibraryExclusionKind = 'movie' | 'series' | 'path';

function normalizePathKey(value: string): string {
  return path.resolve(value).toLowerCase();
}

/**
 * Remember intentionally removed catalogue items so the auto-scanner
 * does not immediately re-import leftover files from disk.
 */
export function excludeLibraryPath(
  kind: LibraryExclusionKind,
  rawPath: string | null | undefined,
  title?: string | null,
): void {
  if (!rawPath) return;
  const pathKey = normalizePathKey(rawPath);
  if (!pathKey || /^[a-z]:[\\/]?$/i.test(pathKey)) return;

  const db = getDb();
  db.prepare(
    `INSERT INTO library_exclusions (kind, path_key, title, created_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(path_key) DO UPDATE SET
       kind = excluded.kind,
       title = COALESCE(excluded.title, library_exclusions.title),
       created_at = datetime('now')`,
  ).run(kind, pathKey, title?.trim() || null);
}

export function isLibraryPathExcluded(fileOrFolderPath: string | null | undefined): boolean {
  if (!fileOrFolderPath) return false;
  const resolved = path.resolve(fileOrFolderPath);
  const key = normalizePathKey(resolved);
  const db = getDb();

  const exact = db
    .prepare(`SELECT 1 AS ok FROM library_exclusions WHERE path_key = ? LIMIT 1`)
    .get(key) as { ok: number } | undefined;
  if (exact) return true;

  const rows = db
    .prepare(`SELECT path_key FROM library_exclusions`)
    .all() as Array<{ path_key: string }>;
  for (const row of rows) {
    if (!row.path_key) continue;
    if (isUnderDirectory(resolved, row.path_key) || key === row.path_key) return true;
  }
  return false;
}

export function clearLibraryExclusion(rawPath: string): boolean {
  const db = getDb();
  const result = db
    .prepare(`DELETE FROM library_exclusions WHERE path_key = ?`)
    .run(normalizePathKey(rawPath));
  return result.changes > 0;
}

export function listLibraryExclusions(): Array<{
  id: number;
  kind: string;
  pathKey: string;
  title: string | null;
  createdAt: string;
}> {
  const db = getDb();
  return (
    db
      .prepare(
        `SELECT id, kind, path_key AS pathKey, title, created_at AS createdAt
         FROM library_exclusions
         ORDER BY datetime(created_at) DESC, id DESC`,
      )
      .all() as Array<{
      id: number;
      kind: string;
      pathKey: string;
      title: string | null;
      createdAt: string;
    }>
  );
}

export function excludeSeriesDeletion(series: {
  title?: string | null;
  folder_path?: string | null;
  episodePaths?: string[];
}): void {
  if (series.folder_path) {
    excludeLibraryPath('series', series.folder_path, series.title);
  }
  for (const episodePath of series.episodePaths || []) {
    if (!episodePath) continue;
    excludeLibraryPath('path', episodePath, series.title);
    excludeLibraryPath('path', path.dirname(episodePath), series.title);
  }
  logActivity('info', 'library', `Excluded deleted series from library scans: ${series.title || series.folder_path}`);
}

export function excludeMovieDeletion(movie: {
  title?: string | null;
  file_path?: string | null;
}): void {
  if (!movie.file_path) return;
  excludeLibraryPath('movie', movie.file_path, movie.title);
  excludeLibraryPath('path', path.dirname(movie.file_path), movie.title);
  logActivity('info', 'library', `Excluded deleted movie from library scans: ${movie.title || movie.file_path}`);
}
