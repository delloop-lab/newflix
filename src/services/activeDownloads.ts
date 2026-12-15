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
const DOWNLOADS_CACHE_TTL_MS = 12_000;
/** First scan after watchers start — keep short so Admin isn't empty for ages. */
const DOWNLOADS_FIRST_SCAN_DELAY_MS = 3_000;
let downloadsCache: { at: number; value: ActiveDownloadItem[] } | null = null;
let downloadsInflight: Promise<ActiveDownloadItem[]> | null = null;
let downloadsCacheTimer: NodeJS.Timeout | null = null;
let downloadsCachePaths: AppPaths | null = null;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export type ActiveDownloadPart = {
  id: string;
  label: string;
  filePath: string;
  progressPercent: number;
  status: 'downloading' | 'stopped' | 'finalizing';
  growing: boolean;
  sizeLabel: string;
};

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
  status: 'downloading' | 'stopped' | 'finalizing' | 'mixed';
  progressPercent: number;
  /** True when we only know "MB so far" (no torrent total) — UI should not show a fake %. */
  progressUnknown?: boolean;
  posterUrl: string | null;
  isDownloading: true;
  /** Where this row came from — Admin "Files on disk" only shows disk. */
  source?: 'disk' | 'torlnk';
  /** Per-file breakdown when several episodes/files are grouped under one show. */
  parts?: ActiveDownloadPart[];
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

/** Incomplete suffixes used by clients (qBittorrent, browsers, etc.). */
const INCOMPLETE_SUFFIXES = ['.picsee-part', '.!qb', '.part', '.parts', '.crdownload', '.tmp'];

/** Strip incomplete / part suffixes so parsers/extensions see the real video name. */
function effectiveDownloadPath(filePath: string): string {
  let current = filePath;
  let lower = current.toLowerCase();
  for (const suffix of INCOMPLETE_SUFFIXES) {
    if (lower.endsWith(suffix)) {
      current = current.slice(0, -suffix.length);
      lower = current.toLowerCase();
    }
  }
  return current;
}

function isDownloadVideoCandidate(filePath: string): boolean {
  // Include qBittorrent `.!qB` (and similar) incompletes so Admin/TV can show them
  // while they download — import still ignores these via downloadMonitor PARTIAL_HINTS.
  return isVideoFile(effectiveDownloadPath(filePath));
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
      } else if (entry.isFile() && isDownloadVideoCandidate(full)) {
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
  // Prefer a real final size (from .torrent). If expected == current size, qBit is
  // still growing the file — don't report a fake 100%.
  const knownFinal =
    sample.expectedBytes != null && sample.expectedBytes > sample.peakBytes + 1024 * 1024
      ? sample.expectedBytes
      : null;
  if (!knownFinal) {
    if (growing) return 1;
    return 100;
  }
  if (knownFinal <= 0) return growing ? 1 : 100;
  const exact = Math.round((sample.allocatedBytes / knownFinal) * 100);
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
  const effective = effectiveDownloadPath(filePath);
  const isPart = filePath.toLowerCase().endsWith('.picsee-part');
  const episode = parseEpisodeFilename(effective);
  const movie = parseMovieFilename(effective);
  const type: 'movie' | 'series' = episode ? 'series' : 'movie';
  const title = episode ? episode.showTitle : movie.title;
  const year = episode?.year ?? movie.year;
  const percent = isPart ? Math.max(1, progressPercentFor(sample, false)) : progressPercentFor(sample, growing);
  const haveMb = Math.round(sample.allocatedBytes / (1024 * 1024));
  const knownFinal =
    sample.expectedBytes != null && sample.expectedBytes > sample.peakBytes + 1024 * 1024
      ? sample.expectedBytes
      : null;
  const totalMb = knownFinal ? Math.round(knownFinal / (1024 * 1024)) : 0;
  const sizeLabel =
    totalMb > 0 ? `${haveMb} / ${totalMb} MB` : growing ? `${haveMb} MB so far` : `${haveMb} MB`;
  const epLabel = episode
    ? `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`
    : null;
  const subtitle = [
    epLabel,
    year && !episode ? String(year) : null,
    sizeLabel,
    isPart ? 'incomplete copy' : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const status: 'downloading' | 'stopped' | 'finalizing' = isPart
    ? 'stopped'
    : nearlyComplete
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
    progressUnknown: Boolean(growing && !knownFinal),
    posterUrl: sample.posterUrl,
    isDownloading: true,
    source: 'disk',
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
  // Short delay so HTTP is up first, without leaving Active downloads blank for ~20s+.
  downloadsCacheTimer = setTimeout(() => {
    tick();
    downloadsCacheTimer = setInterval(tick, DOWNLOADS_REFRESH_MS);
    downloadsCacheTimer.unref?.();
  }, DOWNLOADS_FIRST_SCAN_DELAY_MS);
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

/** Ask the background walker to refresh ASAP (Admin open / manual Refresh). */
export function kickActiveDownloadsRefresh(): void {
  if (!downloadsCachePaths || downloadsInflight) return;
  void refreshActiveDownloadsCache(downloadsCachePaths).catch(() => {});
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
  const seen = new Set<string>();
  const pendingEnrich: Array<{ filePath: string; sample: SizeSample; title: string; year: number | null }> =
    [];

  for (const root of roots) {
    const videos = await listVideos(root);
    for (const filePath of videos) {
      const key = path.normalize(filePath).toLowerCase();
      // Only skip the exact library file path — keep incoming copies / leftovers visible
      // even when the same episode already exists elsewhere in the library.
      if (seen.has(key) || knownLibrary.has(key)) continue;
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
      const effective = effectiveDownloadPath(filePath);
      const episode = parseEpisodeFilename(effective);
      const movie = parseMovieFilename(effective);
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
  // Keep every watch-folder video that isn't already the library file path — including
  // finished leftovers (Gold Rush) and interrupted `.picsee-part` copies (Nocturne).
  const active = pendingEnrich.map(({ filePath, sample }) => {
    const isPart = filePath.toLowerCase().endsWith('.picsee-part');
    // qBittorrent often grows logical size with the download (allocated ≈ size every
    // poll). That is NOT "done" — only treat as complete when we know a larger final
    // size from a .torrent, or the file has stopped changing.
    const knownFinalBytes =
      sample.expectedBytes != null && sample.expectedBytes > sample.peakBytes + 1024 * 1024
        ? sample.expectedBytes
        : null;
    const filledKnownFinal = knownFinalBytes
      ? isEffectivelyComplete(sample.allocatedBytes, knownFinalBytes)
      : false;
    const recentlyModified = now - sample.mtimeMs < STABLE_MS;
    const stillSettling = now - sample.seenAt < STABLE_MS && sample.stableTicks < 3;
    const activelyChanging = !isPart && (recentlyModified || stillSettling);
    const nearlyComplete =
      isPart || filledKnownFinal || (!activelyChanging && sample.stableTicks >= 3);
    const growing = activelyChanging && !filledKnownFinal && !isPart;
    return mapDownload(filePath, sample, growing, nearlyComplete);
  });

  // One poster per show (or movie) — never one card per episode file.
  const diskCollapsed = collapseDownloadsByShow(active).map((item) => ({
    ...item,
    source: 'disk' as const,
  }));

  // Live PicSee/torlnk jobs (Admin lists these separately under "PicSee downloads").
  const torlnkItems = await mapLiveTorlnkDownloads();
  if (!torlnkItems.length) {
    return diskCollapsed.sort((a, b) => b.allocatedBytes - a.allocatedBytes);
  }

  const torlnkCollapsed = collapseDownloadsByShow(torlnkItems).map((item) => ({
    ...item,
    source: 'torlnk' as const,
  }));
  // Drop disk rows already covered by an active PicSee torrent so Admin/TV aren't doubled.
  const diskOnly = diskCollapsed.filter((item) => !diskCoveredByTorlnk(item, torlnkItems));
  return [...torlnkCollapsed, ...diskOnly].sort(
    (a, b) => b.progressPercent - a.progressPercent || b.allocatedBytes - a.allocatedBytes,
  );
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
        source: 'torlnk',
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

function normalizeDownloadTitle(title: string): string {
  return String(title || '')
    .toLowerCase()
    .replace(/www[\w.-]*\.(?:com|org|net|to)/gi, ' ')
    .replace(/torrenting/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function episodeIdentityKey(filePathOrName: string): string | null {
  const ep = parseEpisodeFilename(filePathOrName);
  if (!ep?.showTitle || ep.season == null || ep.episode == null) return null;
  return `${normalizeDownloadTitle(ep.showTitle)}|s${ep.season}e${ep.episode}`;
}

function pathBasenames(item: ActiveDownloadItem): string[] {
  const paths = item.filePaths?.length ? item.filePaths : [item.filePath];
  return paths.map((p) => path.basename(p).toLowerCase()).filter(Boolean);
}

/** True when a disk row is already represented by an active PicSee/torlnk job. */
function diskCoveredByTorlnk(disk: ActiveDownloadItem, torlnkItems: ActiveDownloadItem[]): boolean {
  if (!torlnkItems.length) return false;
  const diskBases = new Set(pathBasenames(disk));
  const diskEpisodeKeys = new Set(
    (disk.filePaths?.length ? disk.filePaths : [disk.filePath])
      .map(episodeIdentityKey)
      .filter((k): k is string => Boolean(k)),
  );
  const diskTitle = normalizeDownloadTitle(disk.title);

  for (const job of torlnkItems) {
    for (const base of pathBasenames(job)) {
      if (diskBases.has(base)) return true;
      for (const diskBase of diskBases) {
        if (diskBase.includes(base) || base.includes(diskBase)) return true;
      }
    }
    const jobPaths = job.filePaths?.length ? job.filePaths : [job.filePath];
    for (const jobPath of jobPaths) {
      const key = episodeIdentityKey(jobPath) || episodeIdentityKey(job.title);
      if (key && diskEpisodeKeys.has(key)) return true;
      // Same show title after stripping site prefixes (www.Torrenting.com - The Twelve ≈ The Twelve)
      const jobEp = parseEpisodeFilename(jobPath) || parseEpisodeFilename(String(job.title || ''));
      if (jobEp && disk.type === 'series') {
        const jobTitle = normalizeDownloadTitle(jobEp.showTitle);
        if (
          jobTitle &&
          diskTitle &&
          (jobTitle === diskTitle || jobTitle.includes(diskTitle) || diskTitle.includes(jobTitle))
        ) {
          // Cover whole show group when any torlnk job is for this show (Admin lists jobs separately).
          return true;
        }
      }
    }
  }
  return false;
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
    // Only trust expectedBytes when it is meaningfully larger than the current file
    // (qBit growing files often report expected == size and look like 100%).
    const expectedBytes = group.reduce((sum, item) => {
      const expected = item.expectedBytes;
      if (expected != null && expected > item.sizeBytes + 1024 * 1024) return sum + expected;
      return sum;
    }, 0);
    const knownFinalTotal = expectedBytes > 0;
    const growing = group.some((item) => item.growing);
    const anyStopped = group.some((item) => item.status === 'stopped');
    const anyFinalizing = group.some((item) => item.status === 'finalizing');
    const allStopped = group.every((item) => item.status === 'stopped');
    const allFinalizing = group.every((item) => item.status === 'finalizing');
    const mixed = growing && anyStopped;
    const status: ActiveDownloadItem['status'] = mixed
      ? 'mixed'
      : growing
        ? 'downloading'
        : allFinalizing || (anyFinalizing && !anyStopped)
          ? 'finalizing'
          : allStopped
            ? 'stopped'
            : 'finalizing';
    const progressUnknown = growing && !knownFinalTotal;
    let progressPercent = knownFinalTotal
      ? Math.round((allocatedBytes / expectedBytes) * 100)
      : Math.round(group.reduce((sum, item) => sum + (item.progressPercent || 0), 0) / group.length);
    // Without a known torrent total, don't invent a tiny fake % (looked like "1% of 3.7 GB").
    if (progressUnknown) progressPercent = 0;
    else if (growing) progressPercent = Math.max(1, Math.min(99, progressPercent));
    const haveMb = Math.round(allocatedBytes / (1024 * 1024));
    const totalMb = knownFinalTotal ? Math.round(expectedBytes / (1024 * 1024)) : 0;
    const sizeLabel = totalMb > 0
      ? `${haveMb} / ${totalMb} MB`
      : growing
        ? `${haveMb} MB so far`
        : haveMb > 0
          ? `${haveMb} MB`
          : `${progressPercent}%`;
    const sorted = [...group].sort(
      (a, b) =>
        Number(b.growing) - Number(a.growing) ||
        b.progressPercent - a.progressPercent ||
        b.allocatedBytes - a.allocatedBytes,
    );
    const primary = sorted[0];
    const downloadingCount = group.filter((item) => item.status === 'downloading').length;
    const stalledCount = group.filter((item) => item.status === 'stopped').length;
    const countLabel =
      primary.type === 'series'
        ? `${group.length} episodes · ${sizeLabel}`
        : `${group.length} files · ${sizeLabel}`;
    const stateHint = mixed
      ? ` · ${downloadingCount} active · ${stalledCount} stalled`
      : stalledCount === group.length
        ? ' · all stalled'
        : '';

    const parts: ActiveDownloadPart[] = sorted.map((item) => {
      const episode = parseEpisodeFilename(item.filePath);
      // Prefer allocated bytes; fall back to size when sparse/NAS allocation reads as 0.
      const haveBytes = item.allocatedBytes > 0 ? item.allocatedBytes : item.sizeBytes;
      const knownPartFinal =
        item.expectedBytes != null && item.expectedBytes > item.sizeBytes + 1024 * 1024
          ? item.expectedBytes
          : null;
      const have = Math.round(haveBytes / (1024 * 1024));
      const total = knownPartFinal ? Math.round(knownPartFinal / (1024 * 1024)) : 0;
      const partSize = total > 0
        ? `${have} / ${total} MB`
        : item.growing
          ? `${have} MB so far`
          : have > 0
            ? `${have} MB`
            : `${item.progressPercent}%`;
      const label = episode
        ? `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`
        : path.basename(item.filePath);
      const partStatus: ActiveDownloadPart['status'] =
        item.status === 'stopped' || item.status === 'finalizing' ? item.status : 'downloading';
      return {
        id: item.id,
        label,
        filePath: item.filePath,
        progressPercent: item.progressPercent,
        status: partStatus,
        growing: item.growing,
        sizeLabel: partSize,
      };
    });

    return {
      ...primary,
      id: createHash('sha1').update(key).digest('hex').slice(0, 12),
      subtitle: `${countLabel}${stateHint}`,
      filePaths: group.flatMap((item) => item.filePaths),
      sizeBytes,
      allocatedBytes,
      expectedBytes: knownFinalTotal ? expectedBytes : null,
      growing,
      status,
      progressPercent: progressUnknown
        ? 0
        : Math.max(1, Math.min(growing ? 99 : 100, progressPercent)),
      progressUnknown,
      posterUrl: group.find((item) => item.posterUrl)?.posterUrl ?? primary.posterUrl,
      source: primary.source || (group.some((item) => item.source === 'torlnk') ? 'torlnk' : 'disk'),
      parts,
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
