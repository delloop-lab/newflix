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
import { isLikelyRemotePath, probePathReachable } from './nasGuard.js';
import { clearImportFailure, recordImportFailure } from './queueActions.js';

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

async function listVideosAsync(
  folder: string,
  onProgress?: (info: { found: number; visited: number; currentDir: string }) => void | Promise<void>,
): Promise<string[]> {
  if (!folder) return [];
  // Killable probe for NAS folders — a wedged share must not freeze the server.
  if (isLikelyRemotePath(folder)) {
    if (!(await probePathReachable(folder, 5000))) return [];
  } else if (!existsSync(folder)) {
    return [];
  }
  const found: string[] = [];
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || scanCancelRequested) return;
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
let scanCancelRequested = false;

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
      if (scanCancelRequested) return;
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

  scanCancelRequested = false;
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
        if (scanCancelRequested) break;
        const name = path.basename(item.filePath);
        scanState.currentFile = name;
        scanState.currentFolder = path.dirname(item.filePath);
        scanState.message = `Importing ${name}`;
        const isEpisode = item.kind === 'episode' || Boolean(parseEpisodeFilename(item.filePath));
        let ok = false;
        let message: string;
        try {
          const imported = isEpisode
            ? await importEpisodeFromFile(paths, item.filePath, {
                copyIntoLibrary: false,
                moveSource: false,
                verifyMedia: false,
              })
            : await importMovieFromFile(paths, item.filePath, {
                organiseIntoLibrary: false,
                moveSource: false,
                verifyMedia: false,
              });
          ok = imported.ok;
          message = ok
            ? `Imported ${isEpisode ? 'episode' : 'movie'}`
            : imported.message || `${isEpisode ? 'Episode' : 'Movie'} import failed`;
        } catch (error) {
          message = error instanceof Error ? error.message : 'Import threw an error';
        }
        if (ok) {
          scanState.imported += 1;
          clearImportFailure(item.filePath);
        } else {
          scanState.failed += 1;
          recordImportFailure(item.filePath, isEpisode ? 'episode' : 'movie', message);
        }
        pushScanEvent(ok, name, message);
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
      scanState.message = `${scanCancelRequested ? 'Stopped' : 'Finished'} — imported ${scanState.imported}, failed ${scanState.failed}, skipped ${scanState.skipped}`;
      scanCancelRequested = false;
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

/** Asks a running library scan to stop after the file it is working on. */
export function stopLibraryScan(): LibraryScanProgress {
  if (scanState.running) {
    scanCancelRequested = true;
    scanState.message = 'Stopping after the current file…';
  }
  return getLibraryScanProgress();
}

const NIGHTLY_SCAN_HOUR = 3;
let nightlyTimer: NodeJS.Timeout | null = null;

function msUntilNextNightlyScan(now = new Date()): number {
  const next = new Date(now);
  next.setHours(NIGHTLY_SCAN_HOUR, 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** The only scheduled job that walks the movie/TV folders: once a night at 3am local time. */
export function startNightlyLibraryScan(paths: AppPaths): void {
  stopNightlyLibraryScan();
  const schedule = () => {
    nightlyTimer = setTimeout(() => {
      logActivity('info', 'library', 'Nightly library check started');
      startFullLibraryScan(paths);
      schedule();
    }, msUntilNextNightlyScan());
    nightlyTimer.unref?.();
  };
  schedule();
}

export function stopNightlyLibraryScan(): void {
  if (nightlyTimer) clearTimeout(nightlyTimer);
  nightlyTimer = null;
}
