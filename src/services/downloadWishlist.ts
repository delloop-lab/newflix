import { getDb } from '../db/database.js';
import type { AppPaths } from '../config/loadPaths.js';
import { addToTorlnk, searchTorlnk, type TorlnkSearchItem } from './torlnk.js';

export type WishlistMediaType = 'movie' | 'series';
export type WishlistStatus = 'watching' | 'ready' | 'queued';

export type DownloadWishlistItem = {
  id: number;
  mediaType: WishlistMediaType;
  tmdbId: number;
  title: string;
  year: number | null;
  posterUrl: string | null;
  libraryId: number | null;
  status: WishlistStatus;
  matchName: string | null;
  matchMagnet: string | null;
  matchInfoHash: string | null;
  matchSizeBytes: number | null;
  matchSeeders: number | null;
  matchSource: string | null;
  lastCheckedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** True when this TMDB title is already imported into the local library. */
  inLibrary: boolean;
};

export type WishlistHomeCard = {
  id: string;
  wishlistId: number;
  type: WishlistMediaType;
  title: string;
  year: number | null;
  subtitle: string;
  posterUrl: string | null;
  isWishlistReady: true;
  isDownloading: false;
  matchName: string | null;
  matchSeeders: number | null;
};

/** Watching (not yet ready) cards for the My List rail. */
export type WishlistWatchingHomeCard = {
  id: string;
  wishlistId: number;
  type: WishlistMediaType;
  tmdbId: number;
  title: string;
  year: number | null;
  subtitle: string;
  posterUrl: string | null;
  isWishlistWatching: true;
  isDownloading: false;
};

const REJECT_QUALITY =
  /\b(CAM|HDCAM|HD-?CAM|HDTS|HD-?TS|TELESYNC|CAMRIP|CAM-RIP|TS|TC|TELECINE|SCR|SCREENER|R5|DVDSCR|DVD-SCR)\b/i;
const ACCEPT_QUALITY =
  /\b(WEB[\s.\-_]?DL|WEB[\s.\-_]?RIP|BLU[\s.\-_]?RAY|BD[\s.\-_]?RIP|BR[\s.\-_]?RIP|REMUX|HDDVD|HD-?DVD)\b/i;

const MIN_MOVIE_BYTES = 700 * 1024 * 1024;
const MIN_SERIES_BYTES = 200 * 1024 * 1024;
const CHECK_INTERVAL_MS = 20 * 60 * 1000;
const CHECK_FIRST_DELAY_MS = 45_000;

let checkTimer: NodeJS.Timeout | null = null;
let checkStarted = false;
let checkInflight: Promise<void> | null = null;

type WishlistRow = {
  id: number;
  media_type: string;
  tmdb_id: number;
  title: string;
  year: number | null;
  poster_url: string | null;
  library_id: number | null;
  status: string;
  match_name: string | null;
  match_magnet: string | null;
  match_info_hash: string | null;
  match_size_bytes: number | null;
  match_seeders: number | null;
  match_source: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
};

function isLibraryMovie(tmdbId: number): { inLibrary: boolean; libraryId: number | null } {
  const row = getDb()
    .prepare(`SELECT id FROM movies WHERE tmdb_id = ? LIMIT 1`)
    .get(tmdbId) as { id: number } | undefined;
  return row ? { inLibrary: true, libraryId: row.id } : { inLibrary: false, libraryId: null };
}

function isLibrarySeries(tmdbId: number): { inLibrary: boolean; libraryId: number | null } {
  const row = getDb()
    .prepare(`SELECT id FROM series WHERE tmdb_id = ? LIMIT 1`)
    .get(tmdbId) as { id: number } | undefined;
  return row ? { inLibrary: true, libraryId: row.id } : { inLibrary: false, libraryId: null };
}

function libraryLookup(
  mediaType: WishlistMediaType,
  tmdbId: number,
): { inLibrary: boolean; libraryId: number | null } {
  return mediaType === 'series' ? isLibrarySeries(tmdbId) : isLibraryMovie(tmdbId);
}

function mapRow(row: WishlistRow): DownloadWishlistItem {
  const mediaType: WishlistMediaType = row.media_type === 'series' ? 'series' : 'movie';
  const lib = libraryLookup(mediaType, row.tmdb_id);
  return {
    id: row.id,
    mediaType,
    tmdbId: row.tmdb_id,
    title: row.title,
    year: row.year,
    posterUrl: row.poster_url,
    libraryId: lib.libraryId ?? row.library_id,
    status: (row.status as WishlistStatus) || 'watching',
    matchName: row.match_name,
    matchMagnet: row.match_magnet,
    matchInfoHash: row.match_info_hash,
    matchSizeBytes: row.match_size_bytes,
    matchSeeders: row.match_seeders,
    matchSource: row.match_source,
    lastCheckedAt: row.last_checked_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    inLibrary: lib.inLibrary,
  };
}

export function listDownloadWishlist(): DownloadWishlistItem[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM download_wishlist
       WHERE status IN ('watching', 'ready', 'queued')
       ORDER BY
         CASE status WHEN 'ready' THEN 0 WHEN 'watching' THEN 1 ELSE 2 END,
         datetime(updated_at) DESC`,
    )
    .all() as WishlistRow[];
  return rows.map(mapRow);
}

export function getDownloadWishlistItem(id: number): DownloadWishlistItem | null {
  const row = getDb()
    .prepare(`SELECT * FROM download_wishlist WHERE id = ?`)
    .get(id) as WishlistRow | undefined;
  return row ? mapRow(row) : null;
}

export function getWishlistStatusForTmdb(
  mediaType: WishlistMediaType,
  tmdbId: number,
): DownloadWishlistItem | null {
  const row = getDb()
    .prepare(
      `SELECT * FROM download_wishlist
       WHERE media_type = ? AND tmdb_id = ? AND status IN ('watching', 'ready', 'queued')
       LIMIT 1`,
    )
    .get(mediaType, tmdbId) as WishlistRow | undefined;
  return row ? mapRow(row) : null;
}

export function getReadyWishlistHomeCards(): WishlistHomeCard[] {
  return listDownloadWishlist()
    .filter((item) => item.status === 'ready' && !item.inLibrary && item.matchMagnet)
    .map((item) => ({
      id: `wish-${item.id}`,
      wishlistId: item.id,
      type: item.mediaType,
      title: item.title,
      year: item.year,
      subtitle: item.matchSeeders
        ? `Ready · ${item.matchSeeders} seeders`
        : 'Ready to download',
      posterUrl: item.posterUrl,
      isWishlistReady: true as const,
      isDownloading: false as const,
      matchName: item.matchName,
      matchSeeders: item.matchSeeders,
    }));
}

/** Titles the user asked PicSee to download, still waiting for a proper release. */
export function getWatchingWishlistHomeCards(): WishlistWatchingHomeCard[] {
  return listDownloadWishlist()
    .filter((item) => item.status === 'watching' && !item.inLibrary)
    .map((item) => ({
      id: `wish-watch-${item.id}`,
      wishlistId: item.id,
      type: item.mediaType,
      tmdbId: item.tmdbId,
      title: item.title,
      year: item.year,
      subtitle: 'Finding a release…',
      posterUrl: item.posterUrl,
      isWishlistWatching: true as const,
      isDownloading: false as const,
    }));
}

export function addToDownloadWishlist(input: {
  mediaType: WishlistMediaType;
  tmdbId: number;
  title: string;
  year?: number | null;
  posterUrl?: string | null;
  libraryId?: number | null;
}): DownloadWishlistItem {
  const mediaType = input.mediaType === 'series' ? 'series' : 'movie';
  const tmdbId = Number(input.tmdbId);
  const title = String(input.title || '').trim();
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) throw new Error('Invalid tmdbId');
  if (!title) throw new Error('Title is required');

  const lib = libraryLookup(mediaType, tmdbId);
  if (lib.inLibrary) {
    throw new Error('Already in your library');
  }

  const existing = getWishlistStatusForTmdb(mediaType, tmdbId);
  if (existing) return existing;

  const year =
    input.year != null && Number.isFinite(Number(input.year)) ? Math.round(Number(input.year)) : null;
  const info = getDb()
    .prepare(
      `INSERT INTO download_wishlist
        (media_type, tmdb_id, title, year, poster_url, library_id, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'watching', datetime('now'), datetime('now'))`,
    )
    .run(
      mediaType,
      tmdbId,
      title.slice(0, 200),
      year,
      input.posterUrl ? String(input.posterUrl).slice(0, 500) : null,
      lib.libraryId ?? input.libraryId ?? null,
    );

  const item = getDownloadWishlistItem(Number(info.lastInsertRowid));
  if (!item) throw new Error('Failed to create wishlist item');
  // Kick a quiet background check so Ready can appear soon without blocking the Trailer UI.
  void checkDownloadWishlist({ ids: [item.id] }).catch(() => {});
  return item;
}

export function removeFromDownloadWishlist(id: number): boolean {
  const result = getDb().prepare(`DELETE FROM download_wishlist WHERE id = ?`).run(id);
  return result.changes > 0;
}

function torrentHasYear(name: string, year: number | null): boolean {
  if (!year) return true;
  return new RegExp(`(?:^|[^0-9])${year}(?:[^0-9]|$)`).test(name);
}

export function isAcceptableWishlistTorrent(
  item: Pick<TorlnkSearchItem, 'name' | 'sizeBytes'>,
  {
    mediaType,
    year,
  }: {
    mediaType: WishlistMediaType;
    year: number | null;
  },
): boolean {
  const name = String(item.name || '');
  if (!name) return false;
  if (REJECT_QUALITY.test(name)) return false;
  if (!ACCEPT_QUALITY.test(name)) return false;
  if (!torrentHasYear(name, year)) return false;
  const minBytes = mediaType === 'series' ? MIN_SERIES_BYTES : MIN_MOVIE_BYTES;
  if (Number(item.sizeBytes) > 0 && Number(item.sizeBytes) < minBytes) return false;
  return true;
}

function pickBestMatch(
  results: TorlnkSearchItem[],
  mediaType: WishlistMediaType,
  year: number | null,
): TorlnkSearchItem | null {
  const eligible = results
    .filter((row) => isAcceptableWishlistTorrent(row, { mediaType, year }))
    .filter((row) => Boolean(row.magnet || row.link))
    .sort((a, b) => b.seeders - a.seeders || b.sizeBytes - a.sizeBytes);
  return eligible[0] || null;
}

function markChecked(id: number): void {
  getDb()
    .prepare(`UPDATE download_wishlist SET last_checked_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`)
    .run(id);
}

function markReady(id: number, match: TorlnkSearchItem): void {
  getDb()
    .prepare(
      `UPDATE download_wishlist SET
         status = 'ready',
         match_name = ?,
         match_magnet = ?,
         match_info_hash = ?,
         match_size_bytes = ?,
         match_seeders = ?,
         match_source = ?,
         last_checked_at = datetime('now'),
         updated_at = datetime('now')
       WHERE id = ?`,
    )
    .run(
      match.name,
      match.magnet || null,
      match.infoHash || null,
      match.sizeBytes || null,
      match.seeders || null,
      match.source || null,
      id,
    );
}

function clearMatchKeepWatching(id: number): void {
  getDb()
    .prepare(
      `UPDATE download_wishlist SET
         status = 'watching',
         match_name = NULL,
         match_magnet = NULL,
         match_info_hash = NULL,
         match_size_bytes = NULL,
         match_seeders = NULL,
         match_source = NULL,
         last_checked_at = datetime('now'),
         updated_at = datetime('now')
       WHERE id = ?`,
    )
    .run(id);
}

export async function checkDownloadWishlist(options: { ids?: number[] } = {}): Promise<{
  checked: number;
  ready: number;
  removed: number;
}> {
  if (checkInflight && !options.ids?.length) {
    await checkInflight;
    return { checked: 0, ready: 0, removed: 0 };
  }

  const task = (async () => {
    const items = listDownloadWishlist().filter((item) =>
      options.ids?.length ? options.ids.includes(item.id) : item.status === 'watching' || item.status === 'ready',
    );

    let checked = 0;
    let ready = 0;
    let removed = 0;

    for (const item of items) {
      const lib = libraryLookup(item.mediaType, item.tmdbId);
      if (lib.inLibrary) {
        removeFromDownloadWishlist(item.id);
        removed += 1;
        continue;
      }

      checked += 1;
      try {
        const query = item.year ? `${item.title} ${item.year}` : item.title;
        const category = item.mediaType === 'series' ? 'tv' : 'movies';
        const response = await searchTorlnk({ query, category, timeoutSec: 12 });
        const match = pickBestMatch(response.results || [], item.mediaType, item.year);
        if (match) {
          markReady(item.id, match);
          ready += 1;
        } else if (item.status === 'ready') {
          // Previously ready match disappeared / no longer acceptable — keep watching.
          clearMatchKeepWatching(item.id);
        } else {
          markChecked(item.id);
        }
      } catch {
        markChecked(item.id);
      }
    }

    return { checked, ready, removed };
  })();

  if (!options.ids?.length) {
    checkInflight = task.then(() => undefined).finally(() => {
      checkInflight = null;
    });
  }

  return task;
}

export async function startWishlistDownload(
  paths: AppPaths,
  id: number,
): Promise<{
  ok: true;
  item: DownloadWishlistItem;
  download: unknown;
}> {
  const item = getDownloadWishlistItem(id);
  if (!item) throw new Error('Wishlist item not found');
  if (item.inLibrary) {
    removeFromDownloadWishlist(id);
    throw new Error('Already in your library');
  }
  if (item.status !== 'ready' || !item.matchMagnet) {
    throw new Error('This title is not ready to download yet');
  }

  const download = await addToTorlnk(paths, {
    magnet: item.matchMagnet,
    name: item.matchName || item.title,
  });

  getDb()
    .prepare(
      `UPDATE download_wishlist SET status = 'queued', updated_at = datetime('now') WHERE id = ?`,
    )
    .run(id);

  // Drop from the wishlist shortly after queueing so Home shows the live download card instead.
  windowSetTimeoutSafe(() => {
    try {
      removeFromDownloadWishlist(id);
    } catch {
      /* ignore */
    }
  }, 8_000);

  return { ok: true, item: getDownloadWishlistItem(id) || item, download };
}

function windowSetTimeoutSafe(fn: () => void, ms: number): void {
  const timer = setTimeout(fn, ms);
  timer.unref?.();
}

export function startDownloadWishlistChecker(): void {
  checkStarted = true;
  if (checkTimer) clearInterval(checkTimer);
  const tick = () => {
    if (!checkStarted) return;
    void checkDownloadWishlist().catch(() => {});
  };
  checkTimer = setTimeout(() => {
    tick();
    checkTimer = setInterval(tick, CHECK_INTERVAL_MS);
    checkTimer.unref?.();
  }, CHECK_FIRST_DELAY_MS);
  checkTimer.unref?.();
}

export function stopDownloadWishlistChecker(): void {
  checkStarted = false;
  if (checkTimer) {
    clearTimeout(checkTimer);
    clearInterval(checkTimer);
  }
  checkTimer = null;
}
