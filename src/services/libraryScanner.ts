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

async function listVideosAsync(
  folder: string,
  onProgress?: (info: { found: number; visited: number; currentDir: string }) => void | Promise<void>,
): Promise<string[]> {
  if (!folder || !existsSync(folder)) return [];
  const found: string[] = [];
  let visited = 0;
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
      visited += 1;
      if (entry.isDirectory()) {
        if (onProgress && visited % 8 === 0) {
          await onProgress({ found: found.length, visited, currentDir: full });
          await yieldToEventLoop();
        }
        await walk(full, depth + 1);
      } else if (entry.isFile() && isVideoFile(full)) {
        found.push(full);
        if (onProgress && found.length % 15 === 0) {
          await onProgress({ found: found.length, visited, currentDir: dir });
          await yieldToEventLoop();
        }
      } else if (visited % 40 === 0) {
        await yieldToEventLoop();
      }
    }
  };
  await walk(folder, 0);
  if (onProgress) {
    await onProgress({ found: found.length, visited, currentDir: folder });
  }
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

export type LibraryScanPhase = 'idle' | 'discovering' | 'importing' | 'done';

export type LibraryScanEvent = {
  at: string;
  ok: boolean;
  name: string;
  detail: string;
};

export type LibraryScanProgress = {
  running: boolean;
  phase: LibraryScanPhase;
  total: number;
  processed: number;
  imported: number;
  failed: number;
  skipped: number;
  currentFile: string | null;
  currentFolder: string | null;
  message: string | null;
  recent: LibraryScanEvent[];
  startedAt: string | null;
  finishedAt: string | null;
};

const SCAN_RECENT_LIMIT = 40;

let scanState: LibraryScanProgress = {
  running: false,
  phase: 'idle',
  total: 0,
  processed: 0,
  imported: 0,
  failed: 0,
  skipped: 0,
  currentFile: null,
  currentFolder: null,
  message: null,
  recent: [],
  startedAt: null,
  finishedAt: null,
};

function pushScanEvent(ok: boolean, name: string, detail: string): void {
  scanState.recent = [
    { at: new Date().toISOString(), ok, name, detail },
    ...scanState.recent,
  ].slice(0, SCAN_RECENT_LIMIT);
}

export function getLibraryScanProgress(): LibraryScanProgress {
  return {
    ...scanState,
    recent: [...scanState.recent],
  };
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
  let skipped = 0;
  let checked = 0;

  const reportDiscovery = (label: string, folder: string, found: number, currentDir?: string) => {
    scanState.currentFolder = currentDir || folder;
    scanState.processed = checked;
    scanState.skipped = skipped;
    scanState.message = `${label}: ${found} video(s) found · ${skipped} already catalogued · ${out.length} new`;
    scanState.currentFile = currentDir
      ? `Scanning ${path.basename(currentDir)}…`
      : `Checking ${found} video(s) in ${path.basename(folder) || folder}…`;
  };

  const ingestVideos = async (
    label: string,
    folder: string,
    kind: 'movie' | 'episode',
  ): Promise<void> => {
    scanState.currentFolder = folder;
    scanState.message = `${label}…`;
    scanState.currentFile = scanState.message;
    pushScanEvent(true, path.basename(folder) || folder, `Scanning ${kind === 'movie' ? 'movie' : 'TV'} folder`);

    const videos = await listVideosAsync(folder, async ({ found, currentDir }) => {
      reportDiscovery(label, folder, found, currentDir);
    });

    pushScanEvent(
      true,
      path.basename(folder) || folder,
      `Found ${videos.length} video(s) — matching against library`,
    );

    for (const filePath of videos) {
      const key = path.resolve(filePath).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      checked += 1;
      if (isCataloguedInSnapshot(filePath, snapshot)) {
        skipped += 1;
      } else if (await isStableLibraryFileAsync(filePath)) {
        out.push({ filePath, kind });
      }
      if (checked % 20 === 0) {
        reportDiscovery(label, folder, videos.length, path.dirname(filePath));
        await yieldToEventLoop();
      }
    }
    scanState.skipped = skipped;
    scanState.processed = checked;
    reportDiscovery(label, folder, videos.length);
  };

  for (const movieFolder of getAllMovieFolders(paths)) {
    await ingestVideos(
      `Looking for new movies in ${path.basename(movieFolder) || movieFolder}`,
      movieFolder,
      'movie',
    );
  }

  await ingestVideos(
    `Looking for new TV episodes in ${path.basename(paths.tv) || paths.tv}`,
    paths.tv,
    'episode',
  );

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
    phase: 'discovering',
    total: 0,
    processed: 0,
    imported: 0,
    failed: 0,
    skipped: 0,
    currentFile: 'Starting library scan…',
    currentFolder: null,
    message: 'Discovering uncatalogued videos in movie/TV folders…',
    recent: [],
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };
  pushScanEvent(true, 'Library scan', 'Started — discovering folders');

  void (async () => {
    try {
      const candidates = await collectLibraryCandidatesAsync(paths);
      scanState.total = candidates.length;
      scanState.phase = 'importing';
      scanState.currentFolder = null;

      if (candidates.length === 0) {
        scanState.message = 'All videos are already catalogued.';
        scanState.currentFile = scanState.message;
        pushScanEvent(true, 'Library scan', 'Nothing new to import');
        logActivity('info', 'library', 'Full library scan: all videos already catalogued');
        return;
      }

      scanState.message = `Importing ${candidates.length} uncatalogued video(s)…`;
      pushScanEvent(
        true,
        'Library scan',
        `Found ${candidates.length} new file(s) (${scanState.skipped} already catalogued)`,
      );
      logActivity(
        'info',
        'library',
        `Started full library scan (${candidates.length} uncatalogued video(s))`,
      );

      for (const item of candidates) {
        const name = path.basename(item.filePath);
        scanState.currentFile = name;
        scanState.currentFolder = path.dirname(item.filePath);
        scanState.message = `Importing ${name}`;
        try {
          if (item.kind === 'episode' || parseEpisodeFilename(item.filePath)) {
            const imported = await importEpisodeFromFile(paths, item.filePath, {
              copyIntoLibrary: false,
              moveSource: false,
              verifyMedia: false,
            });
            if (imported.ok) {
              scanState.imported += 1;
              pushScanEvent(true, name, 'Imported episode');
            } else {
              scanState.failed += 1;
              pushScanEvent(false, name, imported.message || 'Episode import failed');
            }
          } else {
            const imported = await importMovieFromFile(paths, item.filePath, {
              organiseIntoLibrary: false,
              moveSource: false,
              verifyMedia: false,
            });
            if (imported.ok) {
              scanState.imported += 1;
              pushScanEvent(true, name, 'Imported movie');
            } else {
              scanState.failed += 1;
              pushScanEvent(false, name, imported.message || 'Movie import failed');
            }
          }
        } catch (error) {
          scanState.failed += 1;
          pushScanEvent(
            false,
            name,
            error instanceof Error ? error.message : 'Import threw an error',
          );
        }
        scanState.processed += 1;
        await yieldToEventLoop();
      }
    } catch (error) {
      pushScanEvent(
        false,
        'Library scan',
        error instanceof Error ? error.message : String(error),
      );
      logActivity('error', 'library', 'Full library scan failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      scanState.running = false;
      scanState.phase = 'done';
      scanState.currentFile = null;
      scanState.currentFolder = null;
      scanState.message = `Finished — imported ${scanState.imported}, failed ${scanState.failed}, skipped ${scanState.skipped}`;
      scanState.finishedAt = new Date().toISOString();
      pushScanEvent(scanState.failed === 0, 'Library scan', scanState.message);
      logActivity('info', 'library', 'Full library scan finished', {
        total: scanState.total,
        imported: scanState.imported,
        failed: scanState.failed,
        skipped: scanState.skipped,
      });
    }
  })();

  return getLibraryScanProgress();
}

const FAILED_RETRY_MS = 24 * 60 * 60 * 1000;
/** Files that could not be imported during quiet background scans, by path. */
const recentScanFailures = new Map<string, number>();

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
  const background = Boolean(options.quietWhenEmpty);
  const now = Date.now();
  const allCandidates = await collectLibraryCandidatesAsync(paths);
  const candidates = background
    ? allCandidates.filter((item) => {
        const failedAt = recentScanFailures.get(item.filePath);
        return !failedAt || now - failedAt > FAILED_RETRY_MS;
      })
    : allCandidates;

  const result: LibraryScanResult = {
    scanned: candidates.length,
    imported: 0,
    skipped: 0,
    failed: 0,
    messages: [],
  };

  for (const item of candidates.slice(0, limit)) {
    const failedBefore = result.failed;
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
    if (background) {
      if (result.failed > failedBefore) recentScanFailures.set(item.filePath, Date.now());
      else recentScanFailures.delete(item.filePath);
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
