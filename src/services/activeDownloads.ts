import { createHash } from 'node:crypto';
import path from 'node:path';
import { getDb } from '../db/database.js';
import { parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { pickBestMatch, searchMovies, getTmdbConfig } from './tmdb.js';
import { pickBestTvMatch, searchTvShows } from './tmdbTv.js';
import { getTorlnkDownloads } from './torlnk.js';

/** How often the background refresher asks torlnk for its downloads (local, no NAS access). */
const DOWNLOADS_REFRESH_MS = 8_000;
/** First refresh after startup — keep short so Admin isn't empty for ages. */
const DOWNLOADS_FIRST_SCAN_DELAY_MS = 3_000;
let downloadsCache: { at: number; value: ActiveDownloadItem[] } | null = null;
let downloadsInflight: Promise<ActiveDownloadItem[]> | null = null;
let downloadsCacheTimer: NodeJS.Timeout | null = null;
let downloadsCacheStarted = false;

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

const posterCache = new Map<string, string | null>();

function downloadIdFor(filePath: string): string {
  return createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 12);
}

/**
 * Instant read for Fire TV / home paths.
 * Returns [] until the first background refresh completes.
 */
export function getCachedActiveDownloads(): ActiveDownloadItem[] {
  return downloadsCache?.value ?? [];
}

export function startActiveDownloadsCache(): void {
  downloadsCacheStarted = true;
  if (downloadsCacheTimer) clearInterval(downloadsCacheTimer);
  const tick = () => {
    if (!downloadsCacheStarted) return;
    void refreshActiveDownloadsCache().catch(() => {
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
  downloadsCacheStarted = false;
}

/** Refresh ASAP (Admin open / manual Refresh). */
export function kickActiveDownloadsRefresh(): void {
  if (!downloadsCacheStarted || downloadsInflight) return;
  void refreshActiveDownloadsCache().catch(() => {});
}

async function refreshActiveDownloadsCache(): Promise<ActiveDownloadItem[]> {
  if (downloadsInflight) return downloadsInflight;
  downloadsInflight = computeActiveDownloads()
    .then((value) => {
      downloadsCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      downloadsInflight = null;
    });
  return downloadsInflight;
}

/** Torlnk's own job list only — never walks download folders on the NAS. */
async function computeActiveDownloads(): Promise<ActiveDownloadItem[]> {
  const torlnkItems = await mapLiveTorlnkDownloads();
  return collapseDownloadsByShow(torlnkItems)
    .map((item) => ({ ...item, source: 'torlnk' as const }))
    .sort((a, b) => b.progressPercent - a.progressPercent);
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
