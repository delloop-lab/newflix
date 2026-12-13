import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { getAllMovieFolders, type AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isVideoFile, parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { importMovieFromFile } from './importMovie.js';
import { isLibraryPathExcluded } from './libraryExclusions.js';

export type LibraryScanResult = {
  scanned: number;
  imported: number;
  skipped: number;
  failed: number;
  messages: string[];
};

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

async function listVideosAsync(folder: string): Promise<string[]> {
  if (!folder || !existsSync(folder)) return [];
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, depth + 1);
      } else if (entry.isFile() && isVideoFile(full)) {
        found.push(full);
      }
    }
  };
  await walk(folder, 0);
  return found;
}

type CatalogSnapshot = {
  filePaths: Set<string>;
  movieKeys: Set<string>;
  episodeKeys: Set<string>;
};

function loadCatalogSnapshot(): CatalogSnapshot {
  const db = getDb();
  const filePaths = new Set<string>();
  const movieKeys = new Set<string>();
  const episodeKeys = new Set<string>();

  const movies = db
    .prepare('SELECT title, year, file_path FROM movies')
    .all() as Array<{ title: string; year: number | null; file_path: string }>;
  for (const m of movies) {
    if (m.file_path) filePaths.add(path.resolve(m.file_path).toLowerCase());
    if (m.title) {
      const t = m.title.trim().toLowerCase();
      movieKeys.add(`${t}|${m.year ?? ''}`);
      movieKeys.add(`${t}|*`);
    }
  }

  const episodes = db
    .prepare(
      `SELECT s.title AS series_title, e.season_number, e.episode_number, e.file_path
       FROM episodes e
       JOIN series s ON s.id = e.series_id`,
    )
    .all() as Array<{
      series_title: string;
      season_number: number;
      episode_number: number;
      file_path: string;
    }>;
  for (const ep of episodes) {
    if (ep.file_path) filePaths.add(path.resolve(ep.file_path).toLowerCase());
    if (ep.series_title) {
      episodeKeys.add(
        `${ep.series_title.trim().toLowerCase()}|s${ep.season_number}|e${ep.episode_number}`,
      );
    }
  }

  return { filePaths, movieKeys, episodeKeys };
}

function isCataloguedInSnapshot(filePath: string, snap: CatalogSnapshot): boolean {
  if (isLibraryPathExcluded(filePath)) return true;
  if (snap.filePaths.has(path.resolve(filePath).toLowerCase())) return true;

  const episode = parseEpisodeFilename(filePath);
  if (episode) {
    const key = `${episode.showTitle.trim().toLowerCase()}|s${episode.season}|e${episode.episode}`;
    return snap.episodeKeys.has(key);
  }

  const movie = parseMovieFilename(filePath);
  if (movie.title) {
    const t = movie.title.trim().toLowerCase();
    if (movie.year != null) {
      return snap.movieKeys.has(`${t}|${movie.year}`);
    }
    return snap.movieKeys.has(`${t}|*`);
  }

  return false;
}

async function isStableLibraryFileAsync(filePath: string): Promise<boolean> {
  try {
    const stats = await stat(filePath);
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

async function collectLibraryCandidatesAsync(
  paths: AppPaths,
): Promise<Array<{ filePath: string; kind: 'movie' | 'episode' }>> {
  const seen = new Set<string>();
  const out: Array<{ filePath: string; kind: 'movie' | 'episode' }> = [];
  const snapshot = loadCatalogSnapshot();

  for (const movieFolder of getAllMovieFolders(paths)) {
    const videos = await listVideosAsync(movieFolder);
    for (const filePath of videos) {
      const key = path.resolve(filePath).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (isCataloguedInSnapshot(filePath, snapshot)) continue;
      if (await isStableLibraryFileAsync(filePath)) {
        out.push({ filePath, kind: 'movie' });
      }
    }
  }

  const tvVideos = await listVideosAsync(paths.tv);
  for (const filePath of tvVideos) {
    const key = path.resolve(filePath).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (isCataloguedInSnapshot(filePath, snapshot)) continue;
    if (await isStableLibraryFileAsync(filePath)) {
      out.push({ filePath, kind: 'episode' });
    }
  }

  return out;
}

/**
 * Starts a non-blocking full scan of ALL uncatalogued movies & TV episodes.
 * Returns immediately while NAS directory discovery and TMDB importing run
 * asynchronously so Admin and TV stay 100% responsive even for 650+ NAS movies.
 */
export function startFullLibraryScan(paths: AppPaths): LibraryScanProgress {
  if (scanState.running) return getLibraryScanProgress();

  scanState = {
    running: true,
    total: 0,
    processed: 0,
    imported: 0,
    failed: 0,
    currentFile: 'Scanning folders…',
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };

  void (async () => {
    try {
      const candidates = await collectLibraryCandidatesAsync(paths);
      scanState.total = candidates.length;

      if (candidates.length === 0) {
        logActivity('info', 'library', 'Full library scan: all videos already catalogued');
        return;
      }

      logActivity(
        'info',
        'library',
        `Started full library scan (${candidates.length} uncatalogued video(s))`,
      );

      for (const item of candidates) {
        scanState.currentFile = path.basename(item.filePath);
        try {
          if (item.kind === 'episode' || parseEpisodeFilename(item.filePath)) {
            const imported = await importEpisodeFromFile(paths, item.filePath, {
              copyIntoLibrary: false,
              moveSource: false,
              verifyMedia: false,
            });
            if (imported.ok) scanState.imported += 1;
            else scanState.failed += 1;
          } else {
            const imported = await importMovieFromFile(paths, item.filePath, {
              organiseIntoLibrary: false,
              moveSource: false,
              verifyMedia: false,
            });
            if (imported.ok) scanState.imported += 1;
            else scanState.failed += 1;
          }
        } catch {
          scanState.failed += 1;
        }
        scanState.processed += 1;
        await yieldToEventLoop();
      }
    } catch (error) {
      logActivity('error', 'library', 'Full library scan failed', {
        error: error instanceof Error ? error.message : String(error),
      });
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
  const candidates = await collectLibraryCandidatesAsync(paths);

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
          verifyMedia: false,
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
          verifyMedia: false,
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
    await yieldToEventLoop();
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
