import { getDb } from '../db/database.js';

export type SkipSegment = {
  startSec: number;
  /** Null means the segment runs to the end of the file (common for credits). */
  endSec: number | null;
};

export type SkipSegments = {
  intro: SkipSegment | null;
  recap: SkipSegment | null;
  credits: SkipSegment | null;
  source: 'theintrodb' | null;
};

type IntroDbSegment = {
  start_ms?: number | null;
  end_ms?: number | null;
};

type IntroDbMediaResponse = {
  intro?: IntroDbSegment[] | null;
  recap?: IntroDbSegment[] | null;
  credits?: IntroDbSegment[] | null;
};

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4500;
const cache = new Map<string, { expiresAt: number; value: SkipSegments }>();

function emptySegments(): SkipSegments {
  return { intro: null, recap: null, credits: null, source: null };
}

function normalizeSegment(
  raw: IntroDbSegment | undefined | null,
  { allowOpenEnd = false } = {},
): SkipSegment | null {
  if (!raw || typeof raw !== 'object') return null;
  const startMs = raw.start_ms == null ? 0 : Number(raw.start_ms);
  if (!Number.isFinite(startMs)) return null;
  const startSec = Math.max(0, startMs / 1000);
  if (raw.end_ms == null) {
    return allowOpenEnd ? { startSec, endSec: null } : null;
  }
  const endMs = Number(raw.end_ms);
  if (!Number.isFinite(endMs)) return null;
  const endSec = Math.max(0, endMs / 1000);
  // Ignore tiny or inverted windows — not useful for a Skip button.
  if (endSec - startSec < 3) return null;
  return { startSec, endSec };
}

function pickFirst(
  segments: IntroDbSegment[] | null | undefined,
  { allowOpenEnd = false } = {},
): SkipSegment | null {
  if (!Array.isArray(segments) || !segments.length) return null;
  for (const item of segments) {
    const normalized = normalizeSegment(item, { allowOpenEnd });
    if (normalized) return normalized;
  }
  return null;
}

async function fetchIntroDb(params: URLSearchParams): Promise<SkipSegments> {
  const url = `https://api.theintrodb.org/v4/media?${params.toString()}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (response.status === 404) return emptySegments();
    if (!response.ok) return emptySegments();
    const data = (await response.json()) as IntroDbMediaResponse;
    const intro = pickFirst(data.intro);
    const recap = pickFirst(data.recap);
    const credits = pickFirst(data.credits, { allowOpenEnd: true });
    if (!intro && !recap && !credits) return emptySegments();
    return { intro, recap, credits, source: 'theintrodb' };
  } catch {
    return emptySegments();
  } finally {
    clearTimeout(timer);
  }
}

function cacheGet(key: string): SkipSegments | null {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.expiresAt < Date.now()) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key: string, value: SkipSegments) {
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

function durationMsFromSeconds(seconds: number | null | undefined): number | null {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 1000);
}

export async function getMovieSkipSegments(movieId: number): Promise<SkipSegments> {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT tmdb_id, duration_seconds, runtime_minutes
       FROM movies WHERE id = ?`,
    )
    .get(movieId) as
    | { tmdb_id: number | null; duration_seconds: number | null; runtime_minutes: number | null }
    | undefined;
  if (!row?.tmdb_id) return emptySegments();

  const durationMs =
    durationMsFromSeconds(row.duration_seconds) ??
    durationMsFromSeconds((row.runtime_minutes || 0) * 60);
  const cacheKey = `movie:${row.tmdb_id}:${durationMs || 0}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({ tmdb_id: String(row.tmdb_id) });
  if (durationMs) params.set('duration_ms', String(durationMs));
  const value = await fetchIntroDb(params);
  cacheSet(cacheKey, value);
  return value;
}

export async function getEpisodeSkipSegments(episodeId: number): Promise<SkipSegments> {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT e.season_number, e.episode_number, e.runtime_minutes, s.tmdb_id
       FROM episodes e
       JOIN series s ON s.id = e.series_id
       WHERE e.id = ?`,
    )
    .get(episodeId) as
    | {
        season_number: number;
        episode_number: number;
        runtime_minutes: number | null;
        tmdb_id: number | null;
      }
    | undefined;
  if (!row?.tmdb_id) return emptySegments();

  const durationMs = durationMsFromSeconds((row.runtime_minutes || 0) * 60);
  const cacheKey = `ep:${row.tmdb_id}:s${row.season_number}e${row.episode_number}:${durationMs || 0}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const params = new URLSearchParams({
    tmdb_id: String(row.tmdb_id),
    season: String(row.season_number),
    episode: String(row.episode_number),
  });
  if (durationMs) params.set('duration_ms', String(durationMs));
  const value = await fetchIntroDb(params);
  cacheSet(cacheKey, value);
  return value;
}
