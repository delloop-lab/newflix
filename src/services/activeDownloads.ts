import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, rmSync, unlinkSync } from 'node:fs';
import { readdir as readdirAsync, stat as statAsync } from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isUnderDirectory } from './fileOrganize.js';
import { isVideoFile, parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { pickBestMatch, searchMovies, getTmdbConfig } from './tmdb.js';
import { pickBestTvMatch, searchTvShows } from './tmdbTv.js';
import { getAllocatedBytes, isEffectivelyComplete } from './sparseFile.js';
import { getTorlnkDownloads, scrubCatalogueStubForRelease } from './torlnk.js';
import { deleteEpisode, deleteMovie } from './libraryManage.js';
import { isLikelyRemotePath } from './nasGuard.js';

/** How often the background refresher walks download folders. */
const DOWNLOADS_REFRESH_MS = 8_000;
/** Serve cached results to TV/admin for this long even if a refresh is overdue. */
const DOWNLOADS_CACHE_TTL_MS = 30_000;
let downloadsCache: { at: number; value: ActiveDownloadItem[] } | null = null;
let downloadsInflight: Promise<ActiveDownloadItem[]> | null = null;
let downloadsCacheTimer: NodeJS.Timeout | null = null;
let downloadsCachePaths: AppPaths | null = null;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export type ActiveDownloadItem = {
  id: string;
  type: 'movie' | 'series';
  title: string;
  year: number | null;
  subtitle: string;
  filePath: string;
  filePaths: string[];
  sizeBytes: number;
  allocatedBytes: number;
  expectedBytes: number | null;
  growing: boolean;
  status: 'downloading' | 'stopped' | 'finalizing';
  progressPercent: number;
  posterUrl: string | null;
  isDownloading: true;
};

type SizeSample = {
  sizeBytes: number;
  allocatedBytes: number;
  mtimeMs: number;
  seenAt: number;
  stableTicks: number;
  peakBytes: number;
  peakAllocatedBytes: number;
  expectedBytes: number | null;
  posterUrl: string | null;
  posterFetched: boolean;
};

const sizeHistory = new Map<string, SizeSample>();
const posterCache = new Map<string, string | null>();
const STABLE_MS = 25_000;

function downloadIdFor(filePath: string): string {
  return createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 12);
}

async function listVideos(root: string): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  const walk = async (dir: string, depth: number) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = await readdirAsync(dir, { withFileTypes: true });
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
      visited += 1;
      // Keep HTTP / Fire TV responsive while walking slow NAS folders.
      if (visited % 25 === 0) await yieldEventLoop();
    }
  };
  await walk(root, 0);
  return found;
}

function libraryFilePaths(): Set<string> {
  const db = getDb();
  const movies = db.prepare('SELECT file_path FROM movies').all() as Array<{ file_path: string }>;
  const episodes = db.prepare('SELECT file_path FROM episodes').all() as Array<{ file_path: string }>;
  return new Set(
    [...movies, ...episodes]
      .map((row) => row.file_path)
      .filter(Boolean)
      .map((value) => path.normalize(value).toLowerCase()),
  );
}

function libraryIdentityKeys(): Set<string> {
  const db = getDb();
  const keys = new Set<string>();
  const movies = db.prepare('SELECT title, year FROM movies').all() as Array<{
    title: string;
    year: number | null;
  }>;
  for (const movie of movies) {
    keys.add(`movie:${movie.title.trim().toLowerCase()}:${movie.year ?? ''}`);
  }
  const episodes = db
    .prepare(
      `SELECT s.title AS show_title, e.season_number, e.episode_number
       FROM episodes e
       JOIN series s ON s.id = e.series_id`,
    )
    .all() as Array<{ show_title: string; season_number: number; episode_number: number }>;
  for (const episode of episodes) {
    keys.add(
      `series:${episode.show_title.trim().toLowerCase()}:s${episode.season_number}:e${episode.episode_number}`,
    );
  }
  return keys;
}

function identityKeyForFile(filePath: string): string | null {
  const episode = parseEpisodeFilename(filePath);
  if (episode) {
    return `series:${episode.showTitle.trim().toLowerCase()}:s${episode.season}:e${episode.episode}`;
  }
  const movie = parseMovieFilename(filePath);
  if (!movie.title) return null;
  return `movie:${movie.title.trim().toLowerCase()}:${movie.year ?? ''}`;
}

/** Best-effort total size from a nearby .torrent (bencode length fields). */
function expectedBytesFromTorrent(videoPath: string): number | null {
  // Skip on SMB — sync readdir/readFile of Z:\ can freeze the whole server.
  if (isLikelyRemotePath(videoPath)) return null;
  const dir = path.dirname(videoPath);
  const parent = path.dirname(dir);
  const candidates: string[] = [];
  for (const folder of [dir, parent]) {
    if (!existsSync(folder)) continue;
    try {
      for (const name of readdirSync(folder)) {
        if (name.toLowerCase().endsWith('.torrent')) {
          candidates.push(path.join(folder, name));
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (!candidates.length) return null;

  const videoBase = path.basename(videoPath).toLowerCase();
  for (const torrentPath of candidates) {
    try {
      const raw = readFileSync(torrentPath);
      const text = raw.toString('binary');
      const lengths = [...text.matchAll(/6:lengthi(\d+)e/g)].map((match) => Number(match[1]));
      if (!lengths.length) continue;

      // Prefer the length associated with this video filename when present.
      const nameIndex = text.toLowerCase().indexOf(videoBase);
      if (nameIndex >= 0) {
        const window = text.slice(Math.max(0, nameIndex - 80), nameIndex + videoBase.length + 80);
        const local = window.match(/6:lengthi(\d+)e/);
        if (local) return Number(local[1]);
      }

      // Single-file torrent
      if (lengths.length === 1) return lengths[0];
      // Otherwise take the largest payload (usually the main video)
      return Math.max(...lengths);
    } catch {
      /* try next torrent */
    }
  }
  return null;
}

function updateSample(
  filePath: string,
  sizeBytes: number,
  allocatedBytes: number,
  mtimeMs: number,
): SizeSample {
  const now = Date.now();
  const existing = sizeHistory.get(filePath);
  if (!existing) {
    const created: SizeSample = {
      sizeBytes,
      allocatedBytes,
      mtimeMs,
      seenAt: now,
      stableTicks: 0,
      peakBytes: sizeBytes,
      peakAllocatedBytes: allocatedBytes,
      expectedBytes: expectedBytesFromTorrent(filePath) ?? sizeBytes,
      posterUrl: null,
      posterFetched: false,
    };
    sizeHistory.set(filePath, created);
    return created;
  }

  if (existing.expectedBytes == null) {
    existing.expectedBytes = expectedBytesFromTorrent(filePath) ?? sizeBytes;
  }

  const allocatedGrew = allocatedBytes > existing.allocatedBytes + 64 * 1024; // ignore tiny NTFS noise
  const sizeGrew = sizeBytes > existing.sizeBytes;
  const mtimeMoved = mtimeMs > existing.mtimeMs + 1000;

  existing.sizeBytes = sizeBytes;
  existing.allocatedBytes = allocatedBytes;
  existing.mtimeMs = mtimeMs;
  existing.peakBytes = Math.max(existing.peakBytes, sizeBytes);
  existing.peakAllocatedBytes = Math.max(existing.peakAllocatedBytes, allocatedBytes);

  if (allocatedGrew || sizeGrew || mtimeMoved) {
    existing.seenAt = now;
    existing.stableTicks = 0;
  } else {
    existing.stableTicks += 1;
  }

  sizeHistory.set(filePath, existing);
  return existing;
}

function progressPercentFor(sample: SizeSample, growing: boolean): number {
  const total = sample.expectedBytes && sample.expectedBytes > 0 ? sample.expectedBytes : sample.sizeBytes;
  if (total <= 0) return growing ? 1 : 100;
  const exact = Math.round((sample.allocatedBytes / total) * 100);
  if (!growing && exact >= 98) return 100;
  return Math.max(1, Math.min(99, exact));
}

async function resolvePoster(
  sample: SizeSample,
  title: string,
  year: number | null,
  mediaType: 'movie' | 'series',
): Promise<string | null> {
  if (sample.posterUrl) return sample.posterUrl;

  const cacheKey = `${mediaType}:${title.trim().toLowerCase()}:${year ?? ''}`;
  if (posterCache.has(cacheKey)) {
    sample.posterUrl = posterCache.get(cacheKey) ?? null;
    sample.posterFetched = true;
    return sample.posterUrl;
  }

  // Retry later if a previous attempt failed (e.g. searched movies for a TV title).
  if (sample.posterFetched && sample.posterUrl) return sample.posterUrl;
  sample.posterFetched = true;

  try {
    const config = await getTmdbConfig();
    const size =
      config.images.poster_sizes.find((candidate) => candidate === 'w342') ??
      config.images.poster_sizes.find((candidate) => candidate === 'w185') ??
      'original';

    let posterPath: string | null = null;
    if (mediaType === 'series') {
      const results = await searchTvShows(title, year);
      const best = pickBestTvMatch(results, title, year);
      posterPath = best?.poster_path ?? null;
    } else {
      const results = await searchMovies(title, year);
      const best = pickBestMatch(results, title, year);
      posterPath = best?.poster_path ?? null;
    }

    sample.posterUrl = posterPath
      ? `${config.images.secure_base_url}${size}${posterPath}`
      : null;
  } catch {
    sample.posterUrl = null;
    sample.posterFetched = false; // allow retry on next poll
  }

  posterCache.set(cacheKey, sample.posterUrl);
  return sample.posterUrl;
}

function mapDownload(
  filePath: string,
  sample: SizeSample,
  growing: boolean,
  nearlyComplete: boolean,
): ActiveDownloadItem {
  const episode = parseEpisodeFilename(filePath);
  const movie = parseMovieFilename(filePath);
  const type: 'movie' | 'series' = episode ? 'series' : 'movie';
  const title = episode ? episode.showTitle : movie.title;
  const year = episode?.year ?? movie.year;
  const percent = progressPercentFor(sample, growing);
  const haveMb = Math.round(sample.allocatedBytes / (1024 * 1024));
  const totalMb = Math.round((sample.expectedBytes || sample.sizeBytes) / (1024 * 1024));
  const sizeLabel = totalMb > 0 ? `${haveMb} / ${totalMb} MB` : `${haveMb} MB`;
  const subtitle = episode
    ? `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')} · ${sizeLabel}`
    : year
      ? `${year} · ${sizeLabel}`
      : sizeLabel;
  const status: 'downloading' | 'stopped' | 'finalizing' = nearlyComplete
    ? 'finalizing'
    : growing
      ? 'downloading'
      : 'stopped';

  return {
    id: downloadIdFor(filePath),
    type,
    title,
    year,
    subtitle,
    filePath,
    filePaths: [filePath],
    sizeBytes: sample.sizeBytes,
    allocatedBytes: sample.allocatedBytes,
    expectedBytes: sample.expectedBytes,
    growing,
    status,
    progressPercent: percent,
    posterUrl: sample.posterUrl,
    isDownloading: true,
  };
}

/**
 * Instant read for Fire TV / home paths — never walks Z:\ on the request thread.
 * Returns [] until the first background refresh completes.
 */
export function getCachedActiveDownloads(): ActiveDownloadItem[] {
  return downloadsCache?.value ?? [];
}

export function startActiveDownloadsCache(paths: AppPaths): void {
  downloadsCachePaths = paths;
  if (downloadsCacheTimer) clearInterval(downloadsCacheTimer);
  const tick = () => {
    if (!downloadsCachePaths) return;
    void refreshActiveDownloadsCache(downloadsCachePaths).catch(() => {
      /* keep last good cache */
    });
  };
  // Do not walk Z:\downloads on boot — wait until the HTTP server has been healthy for a bit.
  downloadsCacheTimer = setTimeout(() => {
    tick();
    downloadsCacheTimer = setInterval(tick, DOWNLOADS_REFRESH_MS);
    downloadsCacheTimer.unref?.();
  }, 20_000);
  downloadsCacheTimer.unref?.();
}

export function stopActiveDownloadsCache(): void {
  if (downloadsCacheTimer) {
    clearTimeout(downloadsCacheTimer);
    clearInterval(downloadsCacheTimer);
  }
  downloadsCacheTimer = null;
  downloadsCachePaths = null;
}

async function refreshActiveDownloadsCache(paths: AppPaths): Promise<ActiveDownloadItem[]> {
  if (downloadsInflight) return downloadsInflight;
  downloadsInflight = computeActiveDownloads(paths)
    .then((value) => {
      downloadsCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      downloadsInflight = null;
    });
  return downloadsInflight;
}

/**
 * Prefer cache; only compute inline if cache is cold/expired (e.g. admin right after boot).
 */
export async function getActiveDownloads(paths: AppPaths): Promise<ActiveDownloadItem[]> {
  const now = Date.now();
  if (downloadsCache && now - downloadsCache.at < DOWNLOADS_CACHE_TTL_MS) {
    return downloadsCache.value;
  }
  return refreshActiveDownloadsCache(paths);
}

async function computeActiveDownloads(paths: AppPaths): Promise<ActiveDownloadItem[]> {
  const roots = [
    ...new Set([
      ...paths.downloadWatchFolders,
      path.join(paths.mediaRoot, 'downloads', 'incoming'),
      path.join(paths.mediaRoot, 'downloads', 'completed'),
    ]),
  ];

  const knownLibrary = libraryFilePaths();
  const knownIdentities = libraryIdentityKeys();
  const seen = new Set<string>();
  const pendingEnrich: Array<{ filePath: string; sample: SizeSample; title: string; year: number | null }> =
    [];

  for (const root of roots) {
    const videos = await listVideos(root);
    for (const filePath of videos) {
      const key = path.normalize(filePath).toLowerCase();
      if (seen.has(key) || knownLibrary.has(key)) continue;
      const identity = identityKeyForFile(filePath);
      if (identity && knownIdentities.has(identity)) continue;
      seen.add(key);

      let sizeBytes = 0;
      let mtimeMs = 0;
      try {
        const st = await statAsync(filePath);
        sizeBytes = st.size;
        mtimeMs = st.mtimeMs;
      } catch {
        continue;
      }
      if (sizeBytes <= 0) continue;

      // Reuse recent allocated bytes so we don't fsutil every poll on NAS paths.
      const previous = sizeHistory.get(filePath);
      const allocatedBytes =
        previous && Date.now() - previous.seenAt < DOWNLOADS_CACHE_TTL_MS && previous.sizeBytes === sizeBytes
          ? previous.allocatedBytes
          : await getAllocatedBytes(filePath, sizeBytes);
      const sample = updateSample(filePath, sizeBytes, allocatedBytes, mtimeMs);
      const episode = parseEpisodeFilename(filePath);
      const movie = parseMovieFilename(filePath);
      pendingEnrich.push({
        filePath,
        sample,
        title: episode ? episode.showTitle : movie.title,
        year: episode?.year ?? movie.year,
      });
      if (pendingEnrich.length % 10 === 0) await yieldEventLoop();
    }
  }

  // Drop history for files that vanished
  for (const trackedPath of [...sizeHistory.keys()]) {
    if (!seen.has(path.normalize(trackedPath).toLowerCase()) && !existsSync(trackedPath)) {
      sizeHistory.delete(trackedPath);
    }
  }

  await Promise.all(
    pendingEnrich.map(async ({ filePath, sample, title, year }) => {
      const mediaType = parseEpisodeFilename(filePath) ? 'series' : 'movie';
      const poster = await resolvePoster(sample, title, year, mediaType);
      sample.posterUrl = poster;
      sizeHistory.set(filePath, sample);
    }),
  );

  const now = Date.now();
  const active = pendingEnrich
    .map(({ filePath, sample }) => {
      const nearlyComplete = isEffectivelyComplete(
        sample.allocatedBytes,
        sample.expectedBytes || sample.sizeBytes,
      );
      const recentlyModified = now - sample.mtimeMs < STABLE_MS;
      const growing =
        !nearlyComplete &&
        (recentlyModified || (now - sample.seenAt < STABLE_MS && sample.stableTicks < 2));
      return { item: mapDownload(filePath, sample, growing, nearlyComplete), nearlyComplete, growing };
    })
    // Once the file is fully on disk, drop it from Home "Downloading".
    .filter(({ nearlyComplete, growing }) => growing || !nearlyComplete)
    .map(({ item }) => item);

  // One poster per show (or movie) — never one card per episode file.
  const diskCollapsed = collapseDownloadsByShow(active);

  // Also include live downloads managed by local torlnk serve (with exact % and speed!)
  const torlnkItems = await mapLiveTorlnkDownloads();
  if (!torlnkItems.length) {
    return diskCollapsed.sort((a, b) => b.allocatedBytes - a.allocatedBytes);
  }

  const torlnkCollapsed = collapseDownloadsByShow(torlnkItems);
  const torlnkKeys = new Set(torlnkCollapsed.map(downloadGroupKey));
  const merged = [
    ...torlnkCollapsed,
    ...diskCollapsed.filter((item) => !torlnkKeys.has(downloadGroupKey(item))),
  ];
  return merged.sort((a, b) => b.progressPercent - a.progressPercent || b.allocatedBytes - a.allocatedBytes);
}

function lookupLocalPosterUrl(type: 'movie' | 'series', title: string): string | null {
  try {
    const db = getDb();
    const row = (
      type === 'series'
        ? db.prepare('SELECT poster_path FROM series WHERE LOWER(title) = LOWER(?) LIMIT 1').get(title)
        : db.prepare('SELECT poster_path FROM movies WHERE LOWER(title) = LOWER(?) LIMIT 1').get(title)
    ) as { poster_path: string | null } | undefined;
    if (!row?.poster_path) return null;
    if (row.poster_path.startsWith('/') && !row.poster_path.includes('\\') && row.poster_path.split('/').length <= 2) {
      return null;
    }
    return `/artwork/${encodeURIComponent(path.basename(row.poster_path))}`;
  } catch {
    return null;
  }
}

function formatSpeedShort(bps?: number): string {
  const n = Number(bps) || 0;
  if (n <= 0) return '';
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${Math.round(n / 1024)} KB/s`;
}

async function mapLiveTorlnkDownloads(): Promise<ActiveDownloadItem[]> {
  try {
    const { serving, downloadDir, items } = await getTorlnkDownloads();
    if (!serving || !items.length) return [];
    const results: ActiveDownloadItem[] = [];
    for (const dl of items) {
      const rawName = String(dl.name || dl.id || '').trim();
      if (!rawName) continue;
      const statusLower = String(dl.status || 'downloading').toLowerCase();
      if (statusLower === 'done' || statusLower === 'complete' || statusLower === 'finished') continue;

      const ep = parseEpisodeFilename(rawName);
      const isSeries = Boolean(ep?.showTitle);
      const mv = isSeries ? null : parseMovieFilename(rawName);
      const type: 'movie' | 'series' = isSeries ? 'series' : 'movie';
      const title = isSeries ? ep!.showTitle : mv?.title || rawName;
      const year = isSeries ? null : mv?.year ?? null;
      const pct = Math.max(0, Math.min(99, Math.round(Number(dl.progress ?? 0))));
      const isMoving = Boolean(dl.moving) || statusLower === 'moving';
      const isPaused = statusLower.includes('pause') || statusLower === 'stopped';
      const speedText = formatSpeedShort(dl.speed);
      const peersText = Number(dl.peers) > 0 ? `${dl.peers} peers` : '';
      const epCode = isSeries && ep?.season != null && ep?.episode != null
        ? `S${String(ep.season).padStart(2, '0')}E${String(ep.episode).padStart(2, '0')}`
        : '';

      const subtitle = [
        epCode,
        isMoving ? 'Moving to library…' : isPaused ? `Paused · ${pct}%` : `${pct}%`,
        isMoving ? '' : speedText,
        isMoving ? '' : peersText,
      ]
        .filter(Boolean)
        .join(' · ');

      const cacheKey = `${type}:${title.toLowerCase()}:${year ?? ''}`;
      let posterUrl = lookupLocalPosterUrl(type, title) || posterCache.get(cacheKey) || null;
      if (!posterUrl && !posterCache.has(cacheKey)) {
        try {
          const cfg = await getTmdbConfig();
          let tmdbPath: string | null = null;
          if (type === 'series') {
            const matches = await searchTvShows(title, year);
            tmdbPath = pickBestTvMatch(matches, title, year)?.poster_path ?? null;
          } else {
            const matches = await searchMovies(title, year);
            tmdbPath = pickBestMatch(matches, title, year)?.poster_path ?? null;
          }
          posterUrl = tmdbPath ? `${cfg.images.secure_base_url}w342${tmdbPath}` : null;
          posterCache.set(cacheKey, posterUrl);
        } catch {
          posterCache.set(cacheKey, null);
        }
      }

      const filePath = downloadDir ? path.join(downloadDir, rawName) : rawName;
      results.push({
        id: `torlnk-${dl.id || dl.infoHash || downloadIdFor(rawName)}`,
        type,
        title,
        year,
        subtitle,
        filePath,
        filePaths: [filePath],
        sizeBytes: 0,
        allocatedBytes: 0,
        expectedBytes: null,
        growing: !isPaused,
        status: isPaused ? 'stopped' : 'downloading',
        progressPercent: Math.max(1, pct),
        posterUrl,
        isDownloading: true,
      });
    }
    return results;
  } catch {
    return [];
  }
}

function downloadGroupKey(item: ActiveDownloadItem): string {
  if (item.type === 'series') {
    return `series:${item.title.trim().toLowerCase()}`;
  }
  return `movie:${item.title.trim().toLowerCase()}:${item.year ?? ''}`;
}

function collapseDownloadsByShow(items: ActiveDownloadItem[]): ActiveDownloadItem[] {
  const groups = new Map<string, ActiveDownloadItem[]>();
  for (const item of items) {
    const key = downloadGroupKey(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }

  return [...groups.entries()].map(([key, group]) => {
    if (group.length === 1) return group[0];

    const allocatedBytes = group.reduce((sum, item) => sum + item.allocatedBytes, 0);
    const sizeBytes = group.reduce((sum, item) => sum + item.sizeBytes, 0);
    const expectedBytes = group.reduce(
      (sum, item) => sum + (item.expectedBytes || item.sizeBytes),
      0,
    );
    const growing = group.some((item) => item.growing);
    const anyStopped = group.some((item) => item.status === 'stopped');
    const status: 'downloading' | 'stopped' | 'finalizing' = growing
      ? 'downloading'
      : anyStopped
        ? 'stopped'
        : 'finalizing';
    const progressPercent =
      expectedBytes > 0
        ? Math.round((allocatedBytes / expectedBytes) * 100)
        : Math.round(group.reduce((sum, item) => sum + (item.progressPercent || 0), 0) / group.length);
    const haveMb = Math.round(allocatedBytes / (1024 * 1024));
    const totalMb = Math.round(expectedBytes / (1024 * 1024));
    const sizeLabel =
      totalMb > 0 ? `${haveMb} / ${totalMb} MB` : haveMb > 0 ? `${haveMb} MB` : `${progressPercent}%`;
    const primary = [...group].sort((a, b) => b.progressPercent - a.progressPercent || b.allocatedBytes - a.allocatedBytes)[0];
    const countLabel =
      primary.type === 'series'
        ? `${group.length} episodes · ${sizeLabel}`
        : `${group.length} files · ${sizeLabel}`;

    return {
      ...primary,
      id: createHash('sha1').update(key).digest('hex').slice(0, 12),
      subtitle: countLabel,
      filePaths: group.flatMap((item) => item.filePaths),
      sizeBytes,
      allocatedBytes,
      expectedBytes,
      growing,
      status,
      progressPercent: Math.max(1, Math.min(growing ? 99 : 100, progressPercent)),
      posterUrl: group.find((item) => item.posterUrl)?.posterUrl ?? primary.posterUrl,
    };
  });
}

function downloadRootsFor(paths: AppPaths): string[] {
  return [
    ...new Set([
      ...paths.downloadWatchFolders,
      path.join(paths.mediaRoot, 'downloads', 'incoming'),
      path.join(paths.mediaRoot, 'downloads', 'completed'),
    ]),
  ].map((r) => path.resolve(r));
}

function findContainingDownloadRoot(filePath: string, roots: string[]): string | null {
  for (const root of roots) {
    if (isUnderDirectory(filePath, root)) return root;
  }
  return null;
}

/**
 * Permanently delete a STOPPED download's file(s) and dedicated release subfolder inside the download roots.
 * Refuses if the download is still actively growing or if any path is outside the download folders.
 */
export async function deleteStoppedDownload(
  paths: AppPaths,
  id: string,
): Promise<{ ok: true; title: string; removed: string[] }> {
  const active = await getActiveDownloads(paths);
  const target = active.find((item) => item.id === id);
  if (!target) {
    throw new Error('Download not found (it may have already finished or been removed).');
  }
  if (target.status !== 'stopped') {
    throw new Error('Only STOPPED downloads can be deleted. Pause or stop it in your downloader first.');
  }

  const roots = downloadRootsFor(paths);
  const files = target.filePaths?.length ? target.filePaths : [target.filePath];
  const removed: string[] = [];
  const releaseFoldersToDelete = new Set<string>();

  for (const fp of files) {
    const resolved = path.resolve(fp);
    const root = findContainingDownloadRoot(resolved, roots);
    if (!root) {
      throw new Error(`Refused to delete path outside download folders: ${resolved}`);
    }

    // Check if the file lives inside a dedicated release subfolder directly under the download root.
    const rel = path.relative(root, resolved);
    const segments = rel.split(path.sep).filter(Boolean);
    if (segments.length >= 2) {
      const topReleaseDir = path.join(root, segments[0]);
      if (path.resolve(topReleaseDir).toLowerCase() !== root.toLowerCase()) {
        releaseFoldersToDelete.add(topReleaseDir);
      }
    }

    if (existsSync(resolved)) {
      unlinkSync(resolved);
      removed.push(resolved);
    }
    sizeHistory.delete(fp);
    sizeHistory.delete(resolved);
  }

  // Remove the containing release subfolder(s) (clears leftover .nfo, Subs/, .!qB, samples, etc.)
  // ONLY if no other unrelated active video files remain inside that folder.
  for (const dir of releaseFoldersToDelete) {
    if (!existsSync(dir)) continue;
    const root = findContainingDownloadRoot(dir, roots);
    if (!root || path.resolve(dir).toLowerCase() === root.toLowerCase()) continue;
    const remainingVideos = await listVideos(dir);
    if (remainingVideos.length === 0) {
      rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    }
  }

  // Clean up any pending/review queue rows pointing to the deleted paths
  const db = getDb();
  for (const fp of files) {
    db.prepare(`DELETE FROM processing_queue WHERE LOWER(source_path) = LOWER(?)`).run(fp);
  }

  // Drop catalogue stubs that came from this discarded download (by path or tiny match).
  for (const fp of files) {
    const epByPath = db
      .prepare(`SELECT id FROM episodes WHERE LOWER(file_path) = LOWER(?) LIMIT 1`)
      .get(fp) as { id: number } | undefined;
    if (epByPath) {
      try {
        deleteEpisode(paths, epByPath.id, { deleteFiles: true });
      } catch {
        /* ignore */
      }
    }
    const movieByPath = db
      .prepare(`SELECT id FROM movies WHERE LOWER(file_path) = LOWER(?) LIMIT 1`)
      .get(fp) as { id: number } | undefined;
    if (movieByPath) {
      try {
        deleteMovie(paths, movieByPath.id, { deleteFiles: true });
      } catch {
        /* ignore */
      }
    }
  }
  try {
    scrubCatalogueStubForRelease(paths, target.title);
  } catch {
    /* ignore */
  }

  logActivity('info', 'downloads', `Deleted stopped download "${target.title}"`, {
    id,
    removed,
  });

  return { ok: true, title: target.title, removed };
}
