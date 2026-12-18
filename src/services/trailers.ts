import { getDb, getSetting, setSetting } from '../db/database.js';
import { getTitleLogoUrl, pickBestMatch, searchMovies } from './tmdb.js';
import { pickBestTvMatch, searchTvShows } from './tmdbTv.js';

export type TrailerClip = {
  key: string;
  name: string;
  type: string;
  official: boolean;
  publishedAt: string | null;
  embedUrl: string;
  watchUrl: string;
};

export type TrailerCastMember = {
  name: string;
  character: string;
};

export type LatestTrailerItem = {
  id: string;
  mediaType: 'movie' | 'series';
  tmdbId: number;
  /** Local catalogue id when this TMDB title is already in the library. */
  libraryId?: number | null;
  title: string;
  year: number | null;
  releaseDate: string | null;
  overview: string | null;
  posterUrl: string | null;
  backdropUrl: string | null;
  /** Official title logo URL when TMDB has one; omit/null otherwise. */
  logoUrl: string | null;
  /** Top billed cast (cached with the trailer list for instant More Info). */
  cast: TrailerCastMember[];
  /** Top billed actor names for trailer cards / overlay. */
  starring: string[];
  trailer: TrailerClip;
  clips: TrailerClip[];
};

type TmdbVideo = {
  key?: string;
  name?: string;
  site?: string;
  type?: string;
  official?: boolean;
  iso_639_1?: string;
  published_at?: string;
};

type TmdbListEntry = {
  id: number;
  title?: string;
  name?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  popularity?: number;
};

const LATEST_CACHE_KEY = 'tmdb_latest_trailers_v4';
const LATEST_CACHE_TTL_MS = 48 * 60 * 60 * 1000; // Every 2nd day (48 hours)
const LATEST_MAX_TRAILERS = 20;
const MEDIA_HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const MEDIA_MISS_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function currentTwoDayBucket(): number {
  const now = new Date();
  const dayNumber = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
  return Math.floor(dayNumber / 2);
}

let memLatestCache: { fetchedAt: number; bucket: number; items: LatestTrailerItem[] } | null = null;
let latestInFlight: Promise<LatestTrailerItem[]> | null = null;

function getTmdbKey(): string | null {
  const key = (process.env.TMDB_API_KEY ?? '').trim();
  return key || null;
}

async function tmdbFetch<T>(
  endpoint: string,
  params: Record<string, string | number | undefined> = {},
): Promise<T | null> {
  const apiKey = getTmdbKey();
  if (!apiKey) return null;
  const url = new URL(`https://api.themoviedb.org/3${endpoint}`);
  url.searchParams.set('api_key', apiKey);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!res.ok) return null;
  return (await res.json()) as T;
}

function scoreVideo(v: TmdbVideo): number {
  let score = 0;
  const type = String(v.type ?? '').toLowerCase();
  if (type === 'trailer') score += 100;
  else if (type === 'teaser') score += 60;
  else if (type === 'clip') score += 20;
  else score += 5;

  if (v.official) score += 30;
  if ((v.iso_639_1 ?? '').toLowerCase() === 'en') score += 20;
  const name = String(v.name ?? '').toLowerCase();
  if (name.includes('official trailer')) score += 15;
  return score;
}

function rankYouTubeClips(results: TmdbVideo[] = [], max = 5): TrailerClip[] {
  const yt = results.filter(
    (v) =>
      String(v.site ?? '').toLowerCase() === 'youtube' &&
      typeof v.key === 'string' &&
      v.key.trim().length > 0 &&
      ['trailer', 'teaser', 'clip', 'featurette'].includes(String(v.type ?? '').toLowerCase()),
  );

  const sorted = [...yt].sort((a, b) => {
    const diff = scoreVideo(b) - scoreVideo(a);
    if (diff !== 0) return diff;
    const at = Date.parse(a.published_at ?? '') || 0;
    const bt = Date.parse(b.published_at ?? '') || 0;
    return bt - at;
  });

  const seenKeys = new Set<string>();
  const clips: TrailerClip[] = [];
  for (const v of sorted) {
    const key = String(v.key).trim();
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    clips.push({
      key,
      name: String(v.name || 'Official Trailer').trim(),
      type: String(v.type || 'Trailer').trim(),
      official: Boolean(v.official),
      publishedAt: v.published_at ?? null,
      embedUrl: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(key)}?autoplay=1&controls=0&fs=0&iv_load_policy=3&rel=0&modestbranding=1&playsinline=1&enablejsapi=1`,
      watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(key)}`,
    });
    if (clips.length >= max) break;
  }
  return clips;
}

async function fetchTmdbStarring(kind: 'movie' | 'series', tmdbId: number, limit = 3): Promise<string[]> {
  const endpoint = kind === 'series' ? `/tv/${tmdbId}/credits` : `/movie/${tmdbId}/credits`;
  const data = await tmdbFetch<{
    cast?: Array<{ name?: string; order?: number }>;
  }>(endpoint);
  const cast = Array.isArray(data?.cast) ? data!.cast : [];
  return cast
    .slice()
    .sort((a, b) => (a.order ?? 999) - (b.order ?? 999))
    .map((c) => String(c.name || '').trim())
    .filter(Boolean)
    .slice(0, limit);
}

async function fetchTmdbVideos(kind: 'movie' | 'series', tmdbId: number): Promise<TrailerClip[]> {
  const endpoint = kind === 'series' ? `/tv/${tmdbId}/videos` : `/movie/${tmdbId}/videos`;
  const data = await tmdbFetch<{ results?: TmdbVideo[] }>(endpoint, { language: 'en-US' });
  let clips = rankYouTubeClips(data?.results ?? []);
  if (!clips.length) {
    // Retry without language filter in case trailer metadata has no en-US tag
    const fallback = await tmdbFetch<{ results?: TmdbVideo[] }>(endpoint);
    clips = rankYouTubeClips(fallback?.results ?? []);
  }
  return clips;
}

async function fetchTmdbTopCast(
  kind: 'movie' | 'series',
  tmdbId: number,
  limit = 3,
): Promise<TrailerCastMember[]> {
  const endpoint = kind === 'series' ? `/tv/${tmdbId}/credits` : `/movie/${tmdbId}/credits`;
  const data = await tmdbFetch<{
    cast?: Array<{ name?: string; character?: string; order?: number }>;
  }>(endpoint);
  return (data?.cast ?? [])
    .filter((c) => (c.name || '').trim())
    .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
    .slice(0, limit)
    .map((c) => ({
      name: String(c.name).trim(),
      character: String(c.character || '').trim(),
    }));
}

/** Trailers for a raw TMDB id (wishlist / streaming cards not in the local library). */
export async function getTrailersForTmdbId(
  mediaType: 'movie' | 'series',
  tmdbId: number,
): Promise<TrailerClip[]> {
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return [];
  try {
    return await fetchTmdbVideos(mediaType, tmdbId);
  } catch {
    return [];
  }
}

export async function getTrailersForMedia(
  mediaType: 'movie' | 'series',
  mediaId: number,
): Promise<TrailerClip[]> {
  const db = getDb();

  // Check SQLite cache first
  const cached = db
    .prepare(
      `SELECT videos_json, fetched_at FROM trailers_cache WHERE media_type = ? AND media_id = ?`,
    )
    .get(mediaType, mediaId) as { videos_json: string; fetched_at: string } | undefined;

  if (cached) {
    try {
      const parsed = JSON.parse(cached.videos_json) as TrailerClip[];
      const ageMs = Date.now() - (Date.parse(cached.fetched_at.replace(' ', 'T') + 'Z') || 0);
      const ttl = parsed.length > 0 ? MEDIA_HIT_TTL_MS : MEDIA_MISS_TTL_MS;
      if (ageMs < ttl) return parsed;
    } catch {
      /* ignore corrupt cache */
    }
  }

  const row =
    mediaType === 'movie'
      ? (db
          .prepare(`SELECT title, year, tmdb_id FROM movies WHERE id = ?`)
          .get(mediaId) as { title: string; year: number | null; tmdb_id: number | null } | undefined)
      : (db
          .prepare(`SELECT title, year, tmdb_id FROM series WHERE id = ?`)
          .get(mediaId) as { title: string; year: number | null; tmdb_id: number | null } | undefined);

  if (!row) return [];

  let tmdbId = row.tmdb_id;
  if (!tmdbId && getTmdbKey()) {
    try {
      if (mediaType === 'movie') {
        const results = await searchMovies(row.title, row.year);
        tmdbId = pickBestMatch(results, row.title, row.year)?.id ?? null;
      } else {
        const results = await searchTvShows(row.title, row.year);
        tmdbId = pickBestTvMatch(results, row.title, row.year)?.id ?? null;
      }
    } catch {
      tmdbId = null;
    }
  }

  let clips: TrailerClip[] = [];
  if (tmdbId) {
    try {
      clips = await fetchTmdbVideos(mediaType, tmdbId);
    } catch {
      clips = [];
    }
  }

  db.prepare(
    `INSERT INTO trailers_cache (media_type, media_id, tmdb_id, videos_json, fetched_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(media_type, media_id) DO UPDATE SET
       tmdb_id = excluded.tmdb_id,
       videos_json = excluded.videos_json,
       fetched_at = datetime('now')`,
  ).run(mediaType, mediaId, tmdbId ?? null, JSON.stringify(clips));

  return clips;
}

function readPersistedLatest(): { fetchedAt: number; bucket: number; items: LatestTrailerItem[] } | null {
  try {
    const raw = getSetting(LATEST_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      fetchedAt?: number;
      bucket?: number;
      items?: LatestTrailerItem[];
    };
    if (Array.isArray(parsed.items) && typeof parsed.fetchedAt === 'number') {
      return {
        fetchedAt: parsed.fetchedAt,
        bucket: typeof parsed.bucket === 'number' ? parsed.bucket : -1,
        items: parsed.items,
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function fetchLatestTrailersFromTmdb(limit: number, bucket: number): Promise<LatestTrailerItem[]> {
  if (!getTmdbKey()) return [];

  const [upcoming1, upcoming2, nowPlaying1, nowPlaying2, onAir1] = await Promise.all([
    tmdbFetch<{ results?: TmdbListEntry[] }>('/movie/upcoming', { language: 'en-US', page: 1 }),
    tmdbFetch<{ results?: TmdbListEntry[] }>('/movie/upcoming', { language: 'en-US', page: 2 }),
    tmdbFetch<{ results?: TmdbListEntry[] }>('/movie/now_playing', { language: 'en-US', page: 1 }),
    tmdbFetch<{ results?: TmdbListEntry[] }>('/movie/now_playing', { language: 'en-US', page: 2 }),
    tmdbFetch<{ results?: TmdbListEntry[] }>('/tv/on_the_air', { language: 'en-US', page: 1 }),
  ]);

  type Candidate = {
    mediaType: 'movie' | 'series';
    entry: TmdbListEntry;
    dateMs: number;
  };

  const dedup = new Map<string, Candidate>();
  const addList = (list: TmdbListEntry[] | undefined, mediaType: 'movie' | 'series') => {
    for (const entry of list ?? []) {
      if (!entry?.id) continue;
      if (!entry.backdrop_path && !entry.poster_path) continue;
      const key = `${mediaType}:${entry.id}`;
      if (dedup.has(key)) continue;
      const dateStr = mediaType === 'movie' ? entry.release_date : entry.first_air_date;
      const dateMs = Date.parse(dateStr ?? '') || 0;
      dedup.set(key, { mediaType, entry, dateMs });
    }
  };

  addList(upcoming1?.results, 'movie');
  addList(nowPlaying1?.results, 'movie');
  addList(onAir1?.results, 'series');
  addList(upcoming2?.results, 'movie');
  addList(nowPlaying2?.results, 'movie');

  // Prefer newest releases first (tie-break by popularity), with enough candidates to fill 20+ trailers
  const sortedCandidates = [...dedup.values()].sort((a, b) => {
    if (b.dateMs !== a.dateMs) return b.dateMs - a.dateMs;
    return (b.entry.popularity ?? 0) - (a.entry.popularity ?? 0);
  });

  // Rotate the pool slightly every 2nd day so the lineup refreshes noticeably while keeping fresh releases
  const poolSize = Math.min(sortedCandidates.length, 54);
  const pool = sortedCandidates.slice(0, poolSize);
  const rotateOffset = pool.length > limit ? (bucket * 7) % Math.max(1, pool.length - limit + 1) : 0;
  const candidates = [...pool.slice(rotateOffset), ...pool.slice(0, rotateOffset)];

  const collected: LatestTrailerItem[] = [];
  const BATCH_SIZE = 6;

  for (let i = 0; i < candidates.length && collected.length < limit; i += BATCH_SIZE) {
    const slice = candidates.slice(i, i + BATCH_SIZE);
    const batchResults = await Promise.all(
      slice.map(async ({ mediaType, entry }) => {
        try {
          // Videos + cast + logo in parallel so hero chrome is ready after the list is cached.
          const tmdbKind = mediaType === 'series' ? 'tv' : 'movie';
          const [clips, cast, logoUrl] = await Promise.all([
            fetchTmdbVideos(mediaType, entry.id),
            fetchTmdbTopCast(mediaType, entry.id, 3).catch(() => [] as TrailerCastMember[]),
            getTitleLogoUrl(tmdbKind, entry.id).catch(() => null),
          ]);
          // Prefer Trailer/Teaser for Latest Trailers
          const primary =
            clips.find((c) => c.type.toLowerCase() === 'trailer') ??
            clips.find((c) => c.type.toLowerCase() === 'teaser') ??
            clips[0];
          if (!primary) return null;

          const title = String(entry.title ?? entry.name ?? '').trim();
          if (!title) return null;
          const releaseDate = (mediaType === 'movie' ? entry.release_date : entry.first_air_date) ?? null;
          const yearMatch = releaseDate?.match(/^(\d{4})/);
          const year = yearMatch ? Number(yearMatch[1]) : null;
          const starring = cast.map((c) => c.name).filter(Boolean);

          const item: LatestTrailerItem = {
            id: `tmdb-${mediaType}-${entry.id}`,
            mediaType,
            tmdbId: entry.id,
            title,
            year,
            releaseDate,
            overview: entry.overview?.trim() || null,
            posterUrl: entry.poster_path
              ? `https://image.tmdb.org/t/p/w342${entry.poster_path}`
              : null,
            backdropUrl: entry.backdrop_path
              ? `https://image.tmdb.org/t/p/w780${entry.backdrop_path}`
              : null,
            logoUrl,
            cast,
            starring,
            trailer: primary,
            clips: clips.slice(0, 4),
          };
          return item;
        } catch {
          return null;
        }
      }),
    );

    for (const item of batchResults) {
      if (item) collected.push(item);
    }
  }

  // Sort by newest trailer publish timestamp (fallback to release date) and take up to limit (20)
  return collected
    .sort((a, b) => {
      const aPub = Date.parse(a.trailer.publishedAt ?? a.releaseDate ?? '') || 0;
      const bPub = Date.parse(b.trailer.publishedAt ?? b.releaseDate ?? '') || 0;
      return bPub - aPub;
    })
    .slice(0, limit);
}

/** Attach live library ids at serve time so cached TMDB payloads stay stable. */
function attachLibraryIds(items: LatestTrailerItem[]): LatestTrailerItem[] {
  try {
    const db = getDb();
    const movieStmt = db.prepare('SELECT id FROM movies WHERE tmdb_id = ? LIMIT 1');
    const seriesStmt = db.prepare('SELECT id FROM series WHERE tmdb_id = ? LIMIT 1');
    return items.map((item) => {
      const row =
        item.mediaType === 'series'
          ? (seriesStmt.get(item.tmdbId) as { id: number } | undefined)
          : (movieStmt.get(item.tmdbId) as { id: number } | undefined);
      return {
        ...item,
        libraryId: row?.id ?? null,
        cast: Array.isArray(item.cast) ? item.cast : [],
        logoUrl: item.logoUrl ?? null,
        starring: Array.isArray(item.starring)
          ? item.starring
          : Array.isArray(item.cast)
            ? item.cast.map((c) => c.name).filter(Boolean)
            : [],
      };
    });
  } catch {
    return items.map((item) => ({
      ...item,
      libraryId: item.libraryId ?? null,
      cast: Array.isArray(item.cast) ? item.cast : [],
      logoUrl: item.logoUrl ?? null,
      starring: Array.isArray(item.starring)
        ? item.starring
        : Array.isArray(item.cast)
          ? item.cast.map((c) => c.name).filter(Boolean)
          : [],
    }));
  }
}

export async function getLatestTrailers(limit = LATEST_MAX_TRAILERS): Promise<LatestTrailerItem[]> {
  const cappedLimit = Math.min(Math.max(1, limit), LATEST_MAX_TRAILERS);
  const now = Date.now();
  const bucket = currentTwoDayBucket();

  if (
    memLatestCache &&
    memLatestCache.bucket === bucket &&
    now - memLatestCache.fetchedAt < LATEST_CACHE_TTL_MS &&
    memLatestCache.items.length
  ) {
    return attachLibraryIds(memLatestCache.items.slice(0, cappedLimit));
  }

  const persisted = readPersistedLatest();
  if (
    persisted &&
    persisted.bucket === bucket &&
    now - persisted.fetchedAt < LATEST_CACHE_TTL_MS &&
    persisted.items.length
  ) {
    memLatestCache = persisted;
    return attachLibraryIds(persisted.items.slice(0, cappedLimit));
  }

  if (!latestInFlight) {
    latestInFlight = fetchLatestTrailersFromTmdb(LATEST_MAX_TRAILERS, bucket)
      .then((items) => {
        if (items.length) {
          const payload = { fetchedAt: Date.now(), bucket, items };
          memLatestCache = payload;
          try {
            setSetting(LATEST_CACHE_KEY, JSON.stringify(payload));
          } catch {
            /* ignore */
          }
          return items;
        }
        return persisted?.items ?? [];
      })
      .catch(() => persisted?.items ?? [])
      .finally(() => {
        latestInFlight = null;
      });
  }

  const items = await latestInFlight;
  return attachLibraryIds(items.slice(0, cappedLimit));
}
