import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppPaths } from '../config/loadPaths.js';
import { pathStatus } from '../config/loadPaths.js';
import { getDb } from '../db/database.js';
import { isInArchiveFolder } from './freshness.js';
import { getOpenSubtitlesStatus } from './subtitles.js';
import { getLibraryScanProgress } from './libraryScanner.js';
import { isLikelyRemotePath } from './nasGuard.js';

const packageJsonPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../package.json');

export function readAppVersion(): string {
  try {
    const raw = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: string };
    return String(raw.version || '0.0.0').trim() || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export type FolderHealth = {
  key: string;
  path: string;
  exists: boolean;
  fileCount?: number;
};

function countFilesSafe(folder: string): number | undefined {
  // Never readdirSync a mapped SMB path on the HTTP thread — it can freeze Node.
  if (isLikelyRemotePath(folder)) return undefined;
  if (!existsSync(folder)) return undefined;
  try {
    return readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile()).length;
  } catch {
    return undefined;
  }
}

function folderStatusSafe(folder: string): { path: string; exists: boolean } {
  if (isLikelyRemotePath(folder)) {
    // Assume present; a wedged Z:\ existsSync would take down admin/Fire TV.
    return { path: folder, exists: true };
  }
  return pathStatus(folder);
}

function checkBinary(command: string, args: string[]): { available: boolean; version?: string } {
  try {
    const output = execFileSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 4000 })
      .split('\n')[0]
      ?.trim();
    return { available: true, version: output };
  } catch {
    return { available: false };
  }
}

let cachedTools: {
  ffmpeg: { available: boolean; version?: string };
  ffprobe: { available: boolean; version?: string };
} | null = null;

function getCachedTools() {
  if (!cachedTools) {
    cachedTools = {
      ffmpeg: checkBinary('ffmpeg', ['-version']),
      ffprobe: checkBinary('ffprobe', ['-version']),
    };
  }
  return cachedTools;
}

let cachedFolders: { key: string; at: number; items: FolderHealth[] } | null = null;
const FOLDER_HEALTH_TTL_MS = 60_000;

function getCachedFolderHealth(paths: AppPaths): FolderHealth[] {
  const cacheKey = JSON.stringify([
    paths.movies,
    paths.extraMovieFolders ?? [],
    paths.tv,
    paths.downloadWatchFolders,
    paths.artworkCache,
    paths.subtitlesCache,
    paths.temp,
  ]);
  const now = Date.now();
  if (cachedFolders && cachedFolders.key === cacheKey && now - cachedFolders.at < FOLDER_HEALTH_TTL_MS) {
    return cachedFolders.items;
  }
  const items: FolderHealth[] = [
    { key: 'movies', ...folderStatusSafe(paths.movies), fileCount: countFilesSafe(paths.movies) },
    ...(paths.extraMovieFolders ?? []).map((folder, index) => ({
      key: `movies_extra_${index + 1}`,
      ...folderStatusSafe(folder),
      fileCount: countFilesSafe(folder),
    })),
    { key: 'tv', ...folderStatusSafe(paths.tv), fileCount: countFilesSafe(paths.tv) },
    ...paths.downloadWatchFolders.map((folder, index) => ({
      key: `download_${index + 1}`,
      ...folderStatusSafe(folder),
      fileCount: countFilesSafe(folder),
    })),
    { key: 'artwork', ...folderStatusSafe(paths.artworkCache) },
    { key: 'subtitles', ...folderStatusSafe(paths.subtitlesCache) },
    { key: 'temp', ...folderStatusSafe(paths.temp) },
  ];
  cachedFolders = { key: cacheKey, at: now, items };
  return items;
}

export function getOverview(paths: AppPaths) {
  const db = getDb();

  const movieCount = db.prepare('SELECT COUNT(*) AS c FROM movies').get() as { c: number };
  const seriesCount = db.prepare('SELECT COUNT(*) AS c FROM series').get() as { c: number };
  const episodeCount = db.prepare('SELECT COUNT(*) AS c FROM episodes').get() as { c: number };
  const queuePending = db
    .prepare(`SELECT COUNT(*) AS c FROM processing_queue WHERE status IN ('pending', 'review')`)
    .get() as { c: number };
  const errors = db
    .prepare(`SELECT COUNT(*) AS c FROM activity_log WHERE level = 'error'`)
    .get() as { c: number };

  const mapMovieRow = (movie: Record<string, unknown>) => {
    const posterPath = typeof movie.poster_path === 'string' ? movie.poster_path : null;
    const posterFile = posterPath ? path.basename(posterPath) : null;
    const filePath = typeof movie.file_path === 'string' ? movie.file_path : null;
    const driveMatch = filePath?.match(/^([a-zA-Z]):[\\/]/);
    const fileSize = typeof movie.file_size === 'number' ? movie.file_size : Number(movie.file_size) || null;
    return {
      ...movie,
      file_size: fileSize && fileSize > 0 ? fileSize : null,
      posterUrl: posterFile ? `/artwork/${encodeURIComponent(posterFile)}` : null,
      locationPath: filePath,
      storageDrive: driveMatch ? `${driveMatch[1].toUpperCase()}:` : null,
      isArchiveLocation: isInArchiveFolder(filePath, paths),
    };
  };

  // Watch state lives in profile_watch_state (per profile). Legacy movies/episodes.watched
  // columns are no longer updated by the TV player — Admin must read the profile table.
  const recentMovies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.date_added, m.file_path, m.file_size,
                CASE WHEN EXISTS (
                  SELECT 1 FROM profile_watch_state w
                  WHERE w.media_type = 'movie' AND w.media_id = m.id AND w.watched = 1
                ) THEN 1 ELSE 0 END AS watched,
                COALESCE((
                  SELECT MAX(w.resume_position_seconds) FROM profile_watch_state w
                  WHERE w.media_type = 'movie' AND w.media_id = m.id AND w.watched = 0
                ), 0) AS resume_position_seconds
         FROM movies m
         ORDER BY datetime(m.date_added) DESC
         LIMIT 12`,
      )
      .all() as Array<Record<string, unknown>>
  ).map(mapMovieRow);

  const movieLibrary = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.date_added, m.file_path, m.file_size,
                CASE WHEN EXISTS (
                  SELECT 1 FROM profile_watch_state w
                  WHERE w.media_type = 'movie' AND w.media_id = m.id AND w.watched = 1
                ) THEN 1 ELSE 0 END AS watched,
                COALESCE((
                  SELECT MAX(w.resume_position_seconds) FROM profile_watch_state w
                  WHERE w.media_type = 'movie' AND w.media_id = m.id AND w.watched = 0
                ), 0) AS resume_position_seconds
         FROM movies m
         ORDER BY m.sort_title COLLATE NOCASE ASC, m.title COLLATE NOCASE ASC`,
      )
      .all() as Array<Record<string, unknown>>
  ).map(mapMovieRow);

  const primaryTvRoot = path.resolve(paths.tv).toLowerCase();
  const seriesLibrary = (
    db
      .prepare(
        `SELECT s.id, s.title, s.year, s.overview, s.genres, s.poster_path, s.folder_path, s.date_added,
                (SELECT COUNT(*) FROM episodes e WHERE e.series_id = s.id) AS episode_count,
                (SELECT COUNT(DISTINCT e.id)
                 FROM episodes e
                 JOIN profile_watch_state w
                   ON w.media_type = 'episode' AND w.media_id = e.id AND w.watched = 1
                 WHERE e.series_id = s.id) AS watched_count,
                (SELECT COUNT(DISTINCT e.id)
                 FROM episodes e
                 JOIN profile_watch_state w
                   ON w.media_type = 'episode' AND w.media_id = e.id
                      AND w.watched = 0 AND w.resume_position_seconds > 0
                 WHERE e.series_id = s.id) AS in_progress_count,
                CASE
                  WHEN (SELECT COUNT(*) FROM episodes e WHERE e.series_id = s.id) > 0
                   AND (SELECT COUNT(*) FROM episodes e WHERE e.series_id = s.id) = (
                     SELECT COUNT(DISTINCT e.id)
                     FROM episodes e
                     JOIN profile_watch_state w
                       ON w.media_type = 'episode' AND w.media_id = e.id AND w.watched = 1
                     WHERE e.series_id = s.id
                   )
                  THEN 1 ELSE 0
                END AS watched,
                (SELECT e.file_path FROM episodes e
                 WHERE e.series_id = s.id AND e.file_path IS NOT NULL AND e.file_path != ''
                 ORDER BY e.season_number ASC, e.episode_number ASC LIMIT 1) AS sample_file_path,
                COALESCE(
                  (SELECT e.date_added FROM episodes e
                   WHERE e.series_id = s.id
                   ORDER BY datetime(e.date_added) DESC LIMIT 1),
                  s.date_added
                ) AS latest_episode_added
         FROM series s
         ORDER BY s.sort_title COLLATE NOCASE ASC, s.title COLLATE NOCASE ASC`,
      )
      .all() as Array<Record<string, unknown>>
  ).map((series) => {
    const posterPath = typeof series.poster_path === 'string' ? series.poster_path : null;
    const posterFile = posterPath ? path.basename(posterPath) : null;
    const folderPath = typeof series.folder_path === 'string' ? series.folder_path : null;
    const sampleFilePath = typeof series.sample_file_path === 'string' ? series.sample_file_path : null;
    const locationPath = folderPath || sampleFilePath || null;
    const driveMatch = locationPath?.match(/^([a-zA-Z]):[\\/]/);
    const underPrimaryTv = Boolean(
      locationPath && path.resolve(locationPath).toLowerCase().startsWith(primaryTvRoot),
    );
    return {
      ...series,
      posterUrl: posterFile ? `/artwork/${encodeURIComponent(posterFile)}` : null,
      locationPath,
      storageDrive: driveMatch ? `${driveMatch[1].toUpperCase()}:` : null,
      isArchiveLocation: Boolean(locationPath && !underPrimaryTv),
    };
  });

  const recentActivity = db
    .prepare(
      `SELECT id, level, category, message, created_at
       FROM activity_log
       ORDER BY id DESC
       LIMIT 12`,
    )
    .all();

  const queueItems = db
    .prepare(
      `SELECT id, source_path, status, title_guess, error_message, created_at
       FROM processing_queue
       WHERE status IN ('pending', 'review', 'error', 'processing')
       ORDER BY
         CASE status
           WHEN 'review' THEN 0
           WHEN 'error' THEN 1
           WHEN 'processing' THEN 2
           WHEN 'pending' THEN 3
           ELSE 4
         END,
         id DESC
       LIMIT 30`,
    )
    .all();

  const folders = getCachedFolderHealth(paths);

  let databaseSize: number | null = null;
  try {
    databaseSize = statSync(paths.database).size;
  } catch {
    databaseSize = null;
  }

  return {
    appName: 'PicSee',
    version: readAppVersion(),
    environment: paths.environment,
    startedAt: new Date().toISOString(),
    counts: {
      movies: movieCount.c,
      series: seriesCount.c,
      episodes: episodeCount.c,
      queueNeedingAttention: queuePending.c,
      errors: errors.c,
    },
    folders,
    tools: getCachedTools(),
    database: {
      path: paths.database,
      exists: existsSync(paths.database),
      sizeBytes: databaseSize,
    },
    recentMovies,
    movieLibrary,
    seriesLibrary,
    libraryScan: getLibraryScanProgress(),
    recentActivity,
    queueItems,
    safety: {
      neverAutoDelete: true,
      neverOverwrite: true,
      neverSeed: true,
      requireConfirmation: true,
    },
    openSubtitles: getOpenSubtitlesStatus(),
  };
}
