import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { getAllMovieFolders, type AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isVideoFile, parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { importMovieFromFile } from './importMovie.js';

export type LibraryScanResult = {
  scanned: number;
  imported: number;
  skipped: number;
  failed: number;
  messages: string[];
};

function listVideos(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && isVideoFile(full)) found.push(full);
    }
  };
  walk(folder, 0);
  return found;
}

function isCatalogued(filePath: string): boolean {
  const db = getDb();
  if (db.prepare('SELECT id FROM movies WHERE file_path = ?').get(filePath)) return true;
  if (db.prepare('SELECT id FROM episodes WHERE file_path = ?').get(filePath)) return true;

  const episode = parseEpisodeFilename(filePath);
  if (episode) {
    const row = db
      .prepare(
        `SELECT e.id
         FROM episodes e
         JOIN series s ON s.id = e.series_id
         WHERE lower(s.title) = lower(?)
           AND e.season_number = ?
           AND e.episode_number = ?`,
      )
      .get(episode.showTitle, episode.season, episode.episode);
    return Boolean(row);
  }

  const movie = parseMovieFilename(filePath);
  if (movie.title) {
    const row = db
      .prepare(
        `SELECT id FROM movies
         WHERE lower(title) = lower(?)
           AND (? IS NULL OR year = ?)`,
      )
      .get(movie.title, movie.year, movie.year);
    return Boolean(row);
  }

  return false;
}

function isStableLibraryFile(filePath: string): boolean {
  try {
    const stats = statSync(filePath);
    if (stats.size <= 0) return false;
    // Library files can be older; only skip brand-new copies
    if (Date.now() - stats.mtimeMs < 15_000) return false;
    return true;
  } catch {
    return false;
  }
}

export type LibraryScanProgress = {
  running: boolean;
  total: number;
  processed: number;
  imported: number;
  failed: number;
  currentFile: string | null;
  startedAt: string | null;
  finishedAt: string | null;
};

let scanState: LibraryScanProgress = {
  running: false,
  total: 0,
  processed: 0,
  imported: 0,
  failed: 0,
  currentFile: null,
  startedAt: null,
  finishedAt: null,
};

export function getLibraryScanProgress(): LibraryScanProgress {
  return { ...scanState };
}

export function isLibraryScanRunning(): boolean {
  return scanState.running;
}

function collectLibraryCandidates(paths: AppPaths): Array<{ filePath: string; kind: 'movie' | 'episode' }> {
  const seen = new Set<string>();
  const out: Array<{ filePath: string; kind: 'movie' | 'episode' }> = [];

  for (const movieFolder of getAllMovieFolders(paths)) {
    for (const filePath of listVideos(movieFolder)) {
      const key = path.resolve(filePath).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (isStableLibraryFile(filePath) && !isCatalogued(filePath)) {
        out.push({ filePath, kind: 'movie' });
      }
    }
  }

  for (const filePath of listVideos(paths.tv)) {
    const key = path.resolve(filePath).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isStableLibraryFile(filePath) && !isCatalogued(filePath)) {
      out.push({ filePath, kind: 'episode' });
    }
  }

  return out;
}

/**
 * Starts a non-blocking full scan of ALL uncatalogued movies & TV episodes.
 * Ideal for onboarding a 600-video PROD Synology library without HTTP timeouts.
 */
export function startFullLibraryScan(paths: AppPaths): LibraryScanProgress {
  if (scanState.running) return getLibraryScanProgress();

  const candidates = collectLibraryCandidates(paths);

  scanState = {
    running: candidates.length > 0,
    total: candidates.length,
    processed: 0,
    imported: 0,
    failed: 0,
    currentFile: candidates[0] ? path.basename(candidates[0].filePath) : null,
    startedAt: new Date().toISOString(),
    finishedAt: candidates.length === 0 ? new Date().toISOString() : null,
  };

  if (candidates.length === 0) {
    logActivity('info', 'library', 'Full library scan: all videos already catalogued');
    return getLibraryScanProgress();
  }

  logActivity('info', 'library', `Started full library scan (${candidates.length} uncatalogued video(s))`);

  void (async () => {
    try {
      for (const item of candidates) {
        scanState.currentFile = path.basename(item.filePath);
        try {
          if (item.kind === 'episode' || parseEpisodeFilename(item.filePath)) {
            const imported = await importEpisodeFromFile(paths, item.filePath, {
              copyIntoLibrary: false,
              moveSource: false,
            });
            if (imported.ok) scanState.imported += 1;
            else scanState.failed += 1;
          } else {
            const imported = await importMovieFromFile(paths, item.filePath, {
              organiseIntoLibrary: false,
              moveSource: false,
            });
            if (imported.ok) scanState.imported += 1;
            else scanState.failed += 1;
          }
        } catch {
          scanState.failed += 1;
        }
        scanState.processed += 1;
      }
    } finally {
      scanState.running = false;
      scanState.currentFile = null;
      scanState.finishedAt = new Date().toISOString();
      logActivity('info', 'library', 'Full library scan finished', {
        total: scanState.total,
        imported: scanState.imported,
        failed: scanState.failed,
      });
    }
  })();

  return getLibraryScanProgress();
}

export async function scanLibraryFolders(
  paths: AppPaths,
  options: { limit?: number; quietWhenEmpty?: boolean } = {},
): Promise<LibraryScanResult> {
  if (scanState.running) {
    return {
      scanned: scanState.total,
      imported: scanState.imported,
      skipped: Math.max(0, scanState.total - scanState.processed),
      failed: scanState.failed,
      messages: ['Full library scan already running'],
    };
  }
  const limit = options.limit ?? 50;
  const candidates = collectLibraryCandidates(paths);

  const result: LibraryScanResult = {
    scanned: candidates.length,
    imported: 0,
    skipped: 0,
    failed: 0,
    messages: [],
  };

  for (const item of candidates.slice(0, limit)) {
    try {
      if (item.kind === 'episode' || parseEpisodeFilename(item.filePath)) {
        const imported = await importEpisodeFromFile(paths, item.filePath, {
          copyIntoLibrary: false,
          moveSource: false,
        });
        if (imported.ok) {
          result.imported += 1;
          result.messages.push(imported.message);
        } else {
          result.failed += 1;
          result.messages.push(imported.message);
        }
      } else {
        const imported = await importMovieFromFile(paths, item.filePath, {
          organiseIntoLibrary: false,
          moveSource: false,
        });
        if (imported.ok) {
          result.imported += 1;
          result.messages.push(imported.message);
        } else {
          result.failed += 1;
          result.messages.push(imported.message);
        }
      }
    } catch (error) {
      result.failed += 1;
      result.messages.push(error instanceof Error ? error.message : String(error));
    }
  }

  result.skipped = Math.max(0, candidates.length - Math.min(candidates.length, limit));

  if (!options.quietWhenEmpty || result.imported > 0 || result.failed > 0) {
    logActivity('info', 'library', 'Library folder scan finished', {
      scanned: result.scanned,
      imported: result.imported,
      failed: result.failed,
      skipped: result.skipped,
    });
  }

  return result;
}
