import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { getDb, logActivity } from '../db/database.js';
import { isIgnoredSidecarOrExtra } from './filenameParse.js';

export type DuplicateReason =
  | 'missing'
  | 'browser_remux'
  | 'sample_extra'
  | 'same_file'
  | 'second_copy';

export type DuplicateMovieCopy = {
  id: number;
  title: string;
  year: number | null;
  tmdbId: number | null;
  filePath: string;
  fileSize: number;
  container: string | null;
  existsOnDisk: boolean;
  dateAdded: string | null;
  reason: DuplicateReason;
  reasonLabel: string;
  recommended: boolean;
};

export type DuplicateMovieGroup = {
  key: string;
  title: string;
  year: number | null;
  tmdbId: number | null;
  posterUrl: string | null;
  recommendedKeepId: number;
  copies: DuplicateMovieCopy[];
};

export type DuplicateMoviesReport = {
  totalGroups: number;
  extraRows: number;
  breakdown: {
    realSecondCopies: number;
    browserRemuxes: number;
    samples: number;
    missingFiles: number;
    sameFileDupes: number;
  };
  groups: DuplicateMovieGroup[];
};

type RawMovieRow = {
  id: number;
  title: string;
  year: number | null;
  tmdb_id: number | null;
  poster_path: string | null;
  file_path: string;
  file_size: number | null;
  container: string | null;
  date_added: string | null;
};

function localPosterUrl(posterPath: string | null): string | null {
  if (!posterPath) return null;
  if (posterPath.startsWith('/') && !posterPath.includes('\\') && posterPath.split('/').length <= 2) {
    return null;
  }
  return `/artwork/${encodeURIComponent(path.basename(posterPath))}`;
}

function normalizedTitleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function classifyCopy(
  row: RawMovieRow,
  existsOnDisk: boolean,
  sizeBytes: number,
  maxGroupSize: number,
  seenNormPaths: Set<string>,
): { reason: DuplicateReason; reasonLabel: string; rank: number } {
  const lowerPath = row.file_path.toLowerCase();
  const normPath = path.normalize(row.file_path).toLowerCase();

  if (!existsOnDisk) {
    return { reason: 'missing', reasonLabel: 'Missing file', rank: 1 };
  }
  if (lowerPath.endsWith('.browser.mp4') || lowerPath.endsWith('.remux.mp4')) {
    return { reason: 'browser_remux', reasonLabel: 'Browser remux', rank: 2 };
  }
  if (
    isIgnoredSidecarOrExtra(row.file_path) ||
    (sizeBytes > 0 && sizeBytes < 80 * 1024 * 1024 && maxGroupSize >= 350 * 1024 * 1024)
  ) {
    return { reason: 'sample_extra', reasonLabel: 'Sample / Extra', rank: 3 };
  }
  if (seenNormPaths.has(normPath)) {
    return { reason: 'same_file', reasonLabel: 'Same file (duplicate row)', rank: 4 };
  }
  seenNormPaths.add(normPath);
  return { reason: 'second_copy', reasonLabel: '2nd copy on disk', rank: 5 };
}

export function findMovieDuplicates(): DuplicateMoviesReport {
  const db = getDb();
  const allMovies = db
    .prepare(
      `SELECT id, title, year, tmdb_id, poster_path, file_path, file_size, container, date_added
       FROM movies
       ORDER BY title ASC, id ASC`,
    )
    .all() as RawMovieRow[];

  const byKey = new Map<string, RawMovieRow[]>();
  for (const movie of allMovies) {
    const key =
      movie.tmdb_id != null && movie.tmdb_id > 0
        ? `tmdb:${movie.tmdb_id}`
        : `title:${normalizedTitleKey(movie.title)}:${movie.year ?? ''}`;
    const list = byKey.get(key) ?? [];
    list.push(movie);
    byKey.set(key, list);
  }

  const breakdown = {
    realSecondCopies: 0,
    browserRemuxes: 0,
    samples: 0,
    missingFiles: 0,
    sameFileDupes: 0,
  };
  const groups: DuplicateMovieGroup[] = [];
  let extraRows = 0;

  for (const [key, rows] of byKey.entries()) {
    if (rows.length < 2) continue;

    // Stat each file once to get accurate existence + live file size
    const probed = rows.map((row) => {
      let existsOnDisk = false;
      let liveSize = Number(row.file_size) || 0;
      try {
        if (row.file_path && existsSync(row.file_path)) {
          existsOnDisk = true;
          liveSize = statSync(row.file_path).size;
        }
      } catch {
        existsOnDisk = false;
      }
      return { row, existsOnDisk, liveSize };
    });

    const maxGroupSize = Math.max(...probed.map((p) => p.liveSize), 0);
    const seenNormPaths = new Set<string>();

    const scored = probed.map(({ row, existsOnDisk, liveSize }) => {
      const cls = classifyCopy(row, existsOnDisk, liveSize, maxGroupSize, seenNormPaths);
      return {
        row,
        existsOnDisk,
        liveSize,
        ...cls,
      };
    });

    // Rank highest-quality real existing copy first:
    // 1) highest rank (real copy > same_file > sample > browser_remux > missing)
    // 2) larger file size
    // 3) earlier id
    scored.sort(
      (a, b) => b.rank - a.rank || b.liveSize - a.liveSize || a.row.id - b.row.id,
    );

    const keepId = scored[0].row.id;
    const copies: DuplicateMovieCopy[] = scored.map((entry, idx) => {
      const isKeeper = idx === 0;
      if (!isKeeper) {
        extraRows += 1;
        if (entry.reason === 'missing') breakdown.missingFiles += 1;
        else if (entry.reason === 'browser_remux') breakdown.browserRemuxes += 1;
        else if (entry.reason === 'sample_extra') breakdown.samples += 1;
        else if (entry.reason === 'same_file') breakdown.sameFileDupes += 1;
        else breakdown.realSecondCopies += 1;
      }
      return {
        id: entry.row.id,
        title: entry.row.title,
        year: entry.row.year,
        tmdbId: entry.row.tmdb_id,
        filePath: entry.row.file_path,
        fileSize: entry.liveSize,
        container: entry.row.container,
        existsOnDisk: entry.existsOnDisk,
        dateAdded: entry.row.date_added,
        reason: entry.reason,
        reasonLabel: isKeeper && entry.reason === 'second_copy' ? 'Best copy' : entry.reasonLabel,
        recommended: isKeeper,
      };
    });

    const primary = scored[0].row;
    groups.push({
      key,
      title: primary.title,
      year: primary.year,
      tmdbId: primary.tmdb_id,
      posterUrl: localPosterUrl(primary.poster_path),
      recommendedKeepId: keepId,
      copies,
    });
  }

  groups.sort((a, b) => a.title.localeCompare(b.title));

  return {
    totalGroups: groups.length,
    extraRows,
    breakdown,
    groups,
  };
}

/**
 * Safely merges watch progress, ratings, and subtitles from `removeIds` onto `keepId`
 * and deletes ONLY the extra `movies` DB rows. NEVER touches or deletes files on disk.
 */
export function deduplicateMovieGroup(
  keepId: number,
  removeIds: number[],
): { ok: boolean; keptId: number; removedCount: number; title: string } {
  const db = getDb();
  const keeper = db
    .prepare('SELECT id, title, year FROM movies WHERE id = ?')
    .get(keepId) as { id: number; title: string; year: number | null } | undefined;
  if (!keeper) {
    throw new Error(`Movie #${keepId} not found.`);
  }

  const targets = [...new Set(removeIds.filter((id) => Number.isFinite(id) && id !== keepId))];
  if (!targets.length) {
    return { ok: true, keptId: keepId, removedCount: 0, title: keeper.title };
  }

  const tx = db.transaction(() => {
    const getWatch = db.prepare(
      `SELECT profile_id, watched, resume_position_seconds, updated_at
       FROM profile_watch_state
       WHERE media_type = 'movie' AND media_id = ?`,
    );
    const upsertWatch = db.prepare(
      `INSERT INTO profile_watch_state (profile_id, media_type, media_id, watched, resume_position_seconds, updated_at)
       VALUES (@profile_id, 'movie', @keep_id, @watched, @resume, @updated_at)
       ON CONFLICT(profile_id, media_type, media_id) DO UPDATE SET
         watched = MAX(profile_watch_state.watched, excluded.watched),
         resume_position_seconds = MAX(profile_watch_state.resume_position_seconds, excluded.resume_position_seconds),
         updated_at = MAX(profile_watch_state.updated_at, excluded.updated_at)`,
    );
    const deleteWatch = db.prepare(
      `DELETE FROM profile_watch_state WHERE media_type = 'movie' AND media_id = ?`,
    );

    const migrateRatings = db.prepare(
      `INSERT OR IGNORE INTO profile_ratings (profile_id, media_type, media_id, rating, updated_at)
       SELECT profile_id, 'movie', ?, rating, updated_at
       FROM profile_ratings
       WHERE media_type = 'movie' AND media_id = ?`,
    );
    const deleteRatings = db.prepare(
      `DELETE FROM profile_ratings WHERE media_type = 'movie' AND media_id = ?`,
    );

    const migrateSubs = db.prepare(
      `UPDATE OR IGNORE subtitles SET media_id = ? WHERE media_type = 'movie' AND media_id = ?`,
    );
    const deleteSubs = db.prepare(
      `DELETE FROM subtitles WHERE media_type = 'movie' AND media_id = ?`,
    );
    const deleteHealth = db.prepare(
      `DELETE FROM media_health_cache WHERE media_type = 'movie' AND media_id = ?`,
    );
    const deleteTrailer = db.prepare(
      `DELETE FROM trailers_cache WHERE media_type = 'movie' AND media_id = ?`,
    );
    const deleteMovie = db.prepare(`DELETE FROM movies WHERE id = ?`);

    let removed = 0;
    for (const dupId of targets) {
      const watchRows = getWatch.all(dupId) as Array<{
        profile_id: number;
        watched: number;
        resume_position_seconds: number;
        updated_at: string;
      }>;
      for (const w of watchRows) {
        upsertWatch.run({
          profile_id: w.profile_id,
          keep_id: keepId,
          watched: w.watched,
          resume: w.resume_position_seconds,
          updated_at: w.updated_at,
        });
      }
      deleteWatch.run(dupId);
      migrateRatings.run(keepId, dupId);
      deleteRatings.run(dupId);
      migrateSubs.run(keepId, dupId);
      deleteSubs.run(dupId);
      deleteHealth.run(dupId);
      deleteTrailer.run(dupId);
      const res = deleteMovie.run(dupId);
      removed += res.changes;
    }
    return removed;
  });

  const removedCount = tx();
  logActivity(
    'info',
    'library',
    `Cleaned ${removedCount} duplicate DB entry for "${keeper.title}" (kept #${keepId}, files untouched)`,
    { keepId, removedIds: targets },
  );
  return { ok: true, keptId: keepId, removedCount, title: keeper.title };
}

export function deduplicateAllMovies(): {
  groupsCleaned: number;
  rowsRemoved: number;
} {
  const report = findMovieDuplicates();
  let groupsCleaned = 0;
  let rowsRemoved = 0;

  for (const group of report.groups) {
    const removeIds = group.copies
      .filter((c) => c.id !== group.recommendedKeepId)
      .map((c) => c.id);
    if (!removeIds.length) continue;
    const res = deduplicateMovieGroup(group.recommendedKeepId, removeIds);
    if (res.removedCount > 0) {
      groupsCleaned += 1;
      rowsRemoved += res.removedCount;
    }
  }

  return { groupsCleaned, rowsRemoved };
}
