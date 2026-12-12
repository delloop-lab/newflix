import { stat } from 'node:fs/promises';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isUnderDirectory } from './fileOrganize.js';

/**
 * Centralized freshness configuration for "NEW" badges, Featured Hero preference,
 * and the "New Releases" / "Just Added" Home row.
 */
export const NEW_WINDOW_DAYS = 14;
export const HERO_NEW_WINDOW_DAYS = 14;
export const NEW_RELEASES_LIMIT = 18;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function getConfiguredNewWindowDays(): number {
  try {
    const row = getDb()
      .prepare(`SELECT value FROM settings WHERE key = 'new_window_days'`)
      .get() as { value: string } | undefined;
    if (row) {
      const n = Number(row.value);
      if (Number.isFinite(n) && n >= 1 && n <= 90) return Math.round(n);
    }
  } catch {
    /* ignore if DB not initialised yet */
  }
  return NEW_WINDOW_DAYS;
}

/** Format a Date as SQLite UTC timestamp: YYYY-MM-DD HH:MM:SS */
export function toSqliteUtc(date: Date): string {
  const iso = date.toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

export function parseSqliteDateMs(dateAdded: string | null | undefined): number {
  if (!dateAdded) return Number.NaN;
  const normalized = dateAdded.includes('T')
    ? dateAdded
    : `${dateAdded.replace(' ', 'T')}Z`;
  return Date.parse(normalized);
}

export function isWithinDays(
  dateAdded: string | null | undefined,
  withinDays = NEW_WINDOW_DAYS,
  nowMs = Date.now(),
): boolean {
  const addedMs = parseSqliteDateMs(dateAdded);
  if (Number.isNaN(addedMs)) return false;
  const ageMs = nowMs - addedMs;
  // Guard against future clock skew slightly (allow up to 24h ahead)
  return ageMs >= -MS_PER_DAY && ageMs <= withinDays * MS_PER_DAY;
}

/**
 * Returns true if the file lives inside one of the user's extra/archive movie
 * folders (and not the primary movies folder).
 */
export function isInArchiveFolder(
  filePath: string | null | undefined,
  paths?: AppPaths,
): boolean {
  if (!filePath || !paths) return false;
  if (isUnderDirectory(filePath, paths.movies)) return false;
  return (paths.extraMovieFolders ?? []).some((folder) => isUnderDirectory(filePath, folder));
}

export type FreshnessInput = {
  dateAdded: string | null | undefined;
  watched?: boolean | number | null;
  importSource?: string | null;
  filePath?: string | null;
  paths?: AppPaths;
  windowDays?: number;
  nowMs?: number;
};

/**
 * Single source of truth for whether a movie, series, or episode qualifies as
 * genuinely "NEW" (eligible for NEW badges and the "New Releases" Home row).
 */
export function isItemNew(input: FreshnessInput): boolean {
  if (input.watched) return false;
  if (isInArchiveFolder(input.filePath, input.paths)) return false;
  const windowDays = input.windowDays ?? getConfiguredNewWindowDays();
  return isWithinDays(input.dateAdded, windowDays, input.nowMs);
}

export type SyncDatesResult = {
  totalMovies: number;
  totalEpisodes: number;
  updatedMovies: number;
  updatedEpisodes: number;
  freshWithinWindow: number;
  skippedMissing: number;
  windowDays: number;
  durationMs: number;
};

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx];
      idx += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * Backfill movies.date_added and episodes.date_added from each file's actual
 * disk modified timestamp (mtime). Ideal after bulk-scanning an existing 1,000+
 * movie NAS archive so old titles settle into the back catalog while genuine
 * recent downloads stay in New Releases.
 */
export async function syncAddedDatesFromFiles(paths: AppPaths): Promise<SyncDatesResult> {
  const startedAt = Date.now();
  const db = getDb();
  const windowDays = getConfiguredNewWindowDays();
  const nowMs = Date.now();

  const movies = db
    .prepare('SELECT id, file_path FROM movies')
    .all() as Array<{ id: number; file_path: string }>;
  const episodes = db
    .prepare('SELECT id, file_path FROM episodes')
    .all() as Array<{ id: number; file_path: string }>;

  const movieUpdates: Array<{ id: number; dateAdded: string; source: string; fresh: boolean }> = [];
  const episodeUpdates: Array<{ id: number; dateAdded: string; source: string }> = [];
  let skippedMissing = 0;

  await runWithConcurrency(movies, 12, async (movie) => {
    if (!movie.file_path) {
      skippedMissing += 1;
      return;
    }
    try {
      const st = await stat(movie.file_path);
      const dateAdded = toSqliteUtc(new Date(st.mtimeMs));
      const inArchive = isInArchiveFolder(movie.file_path, paths);
      const recent = !inArchive && isWithinDays(dateAdded, windowDays, nowMs);
      movieUpdates.push({
        id: movie.id,
        dateAdded,
        source: recent ? 'download' : 'catalog_scan',
        fresh: recent,
      });
    } catch {
      skippedMissing += 1;
    }
  });

  await runWithConcurrency(episodes, 12, async (ep) => {
    if (!ep.file_path) {
      skippedMissing += 1;
      return;
    }
    try {
      const st = await stat(ep.file_path);
      const dateAdded = toSqliteUtc(new Date(st.mtimeMs));
      const recent = isWithinDays(dateAdded, windowDays, nowMs);
      episodeUpdates.push({
        id: ep.id,
        dateAdded,
        source: recent ? 'download' : 'catalog_scan',
      });
    } catch {
      skippedMissing += 1;
    }
  });

  const updateMovieStmt = db.prepare(
    `UPDATE movies SET date_added = ?, import_source = ? WHERE id = ?`,
  );
  const updateEpisodeStmt = db.prepare(
    `UPDATE episodes SET date_added = ?, import_source = ? WHERE id = ?`,
  );

  const tx = db.transaction(() => {
    for (const u of movieUpdates) {
      updateMovieStmt.run(u.dateAdded, u.source, u.id);
    }
    for (const u of episodeUpdates) {
      updateEpisodeStmt.run(u.dateAdded, u.source, u.id);
    }
  });
  tx();

  const freshWithinWindow = movieUpdates.filter((u) => u.fresh).length;
  const durationMs = Date.now() - startedAt;

  logActivity(
    'info',
    'library',
    `Synced file timestamps for ${movieUpdates.length} movie(s) and ${episodeUpdates.length} episode(s)`,
    {
      updatedMovies: movieUpdates.length,
      updatedEpisodes: episodeUpdates.length,
      freshWithinWindow,
      skippedMissing,
      windowDays,
      durationMs,
    },
  );

  return {
    totalMovies: movies.length,
    totalEpisodes: episodes.length,
    updatedMovies: movieUpdates.length,
    updatedEpisodes: episodeUpdates.length,
    freshWithinWindow,
    skippedMissing,
    windowDays,
    durationMs,
  };
}
