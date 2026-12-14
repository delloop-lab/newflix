import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { requireEnv } from '../config/loadEnv.js';

export type TmdbMovieResult = {
  id: number;
  title: string;
  original_title?: string;
  overview?: string;
  release_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  genre_ids?: number[];
};

export type TmdbMovieDetails = TmdbMovieResult & {
  runtime?: number | null;
  genres?: Array<{ id: number; name: string }>;
  belongs_to_collection?: {
    id: number;
    name: string;
    poster_path?: string | null;
    backdrop_path?: string | null;
  } | null;
};

export type RichMovieInfo = {
  tagline: string | null;
  certification: string | null;
  releaseDate: string | null;
  tmdbRating: number | null;
  tmdbVotes: number | null;
  imdbId: string | null;
  imdbRating: string | null;
  imdbVotes: string | null;
  rottenTomatoes: string | null;
  metacritic: string | null;
  directors: string[];
  writers: string[];
  cast: Array<{ name: string; character: string }>;
  studios: string[];
  languages: string[];
};

type Configuration = {
  images: {
    secure_base_url: string;
    poster_sizes: string[];
    backdrop_sizes: string[];
  };
};

let cachedConfig: Configuration | null = null;

function apiKey(): string {
  return requireEnv('TMDB_API_KEY');
}

async function tmdbGet<T>(endpoint: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
  const url = new URL(`https://api.themoviedb.org/3${endpoint}`);
  url.searchParams.set('api_key', apiKey());
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`TMDB ${endpoint} failed (${response.status}): ${body}`);
  }
  return (await response.json()) as T;
}

export async function getTmdbConfig(): Promise<Configuration> {
  if (cachedConfig) return cachedConfig;
  cachedConfig = await tmdbGet<Configuration>('/configuration');
  return cachedConfig;
}

export async function searchMovies(title: string, year?: number | null): Promise<TmdbMovieResult[]> {
  const data = await tmdbGet<{ results: TmdbMovieResult[] }>('/search/movie', {
    query: title,
    include_adult: 'false',
    year: year ?? undefined,
  });
  return data.results ?? [];
}

export async function getMovieDetails(tmdbId: number): Promise<TmdbMovieDetails> {
  return tmdbGet<TmdbMovieDetails>(`/movie/${tmdbId}`);
}

type TmdbRichMovieResponse = TmdbMovieDetails & {
  tagline?: string | null;
  vote_count?: number;
  imdb_id?: string | null;
  spoken_languages?: Array<{ english_name?: string; name?: string }>;
  production_companies?: Array<{ name?: string }>;
  external_ids?: { imdb_id?: string | null };
  credits?: {
    cast?: Array<{ name?: string; character?: string; order?: number }>;
    crew?: Array<{ name?: string; job?: string; department?: string }>;
  };
  release_dates?: {
    results?: Array<{
      iso_3166_1?: string;
      release_dates?: Array<{ certification?: string; type?: number }>;
    }>;
  };
};

const richMovieCache = new Map<number, { expiresAt: number; data: RichMovieInfo }>();
const RICH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

function extractCertification(releaseDates?: TmdbRichMovieResponse['release_dates']): string | null {
  const results = releaseDates?.results ?? [];
  for (const country of ['US', 'AU', 'GB', 'CA']) {
    const entry = results.find((r) => r.iso_3166_1 === country);
    const cert = entry?.release_dates
      ?.map((d) => (d.certification || '').trim())
      .find(Boolean);
    if (cert) return cert;
  }
  for (const entry of results) {
    const cert = entry.release_dates
      ?.map((d) => (d.certification || '').trim())
      .find(Boolean);
    if (cert) return cert;
  }
  return null;
}

async function fetchOmdbRatings(
  imdbId: string,
): Promise<{ imdbRating: string | null; imdbVotes: string | null; rottenTomatoes: string | null; metacritic: string | null }> {
  const omdbKey = (process.env.OMDB_API_KEY || '').trim();
  if (!omdbKey || !imdbId) {
    return { imdbRating: null, imdbVotes: null, rottenTomatoes: null, metacritic: null };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2200);
  try {
    const res = await fetch(
      `https://www.omdbapi.com/?i=${encodeURIComponent(imdbId)}&apikey=${encodeURIComponent(omdbKey)}`,
      { signal: controller.signal },
    );
    if (!res.ok) return { imdbRating: null, imdbVotes: null, rottenTomatoes: null, metacritic: null };
    const json = (await res.json()) as {
      Response?: string;
      imdbRating?: string;
      imdbVotes?: string;
      Ratings?: Array<{ Source?: string; Value?: string }>;
    };
    if (json.Response !== 'True') {
      return { imdbRating: null, imdbVotes: null, rottenTomatoes: null, metacritic: null };
    }
    const imdbRating = json.imdbRating && json.imdbRating !== 'N/A' ? json.imdbRating : null;
    const imdbVotes = json.imdbVotes && json.imdbVotes !== 'N/A' ? json.imdbVotes : null;
    const rt = json.Ratings?.find((r) => r.Source === 'Rotten Tomatoes')?.Value || null;
    const mc = json.Ratings?.find((r) => r.Source === 'Metacritic')?.Value || null;
    return { imdbRating, imdbVotes, rottenTomatoes: rt, metacritic: mc };
  } catch {
    return { imdbRating: null, imdbVotes: null, rottenTomatoes: null, metacritic: null };
  } finally {
    clearTimeout(timer);
  }
}

export async function getRichMovieInfo(tmdbId: number): Promise<RichMovieInfo | null> {
  if (!tmdbId || !Number.isFinite(tmdbId)) return null;
  const cached = richMovieCache.get(tmdbId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  try {
    const raw = await tmdbGet<TmdbRichMovieResponse>(`/movie/${tmdbId}`, {
      append_to_response: 'credits,release_dates,external_ids',
    });
    const imdbId = (raw.imdb_id || raw.external_ids?.imdb_id || '').trim() || null;
    const omdb = imdbId
      ? await fetchOmdbRatings(imdbId)
      : { imdbRating: null, imdbVotes: null, rottenTomatoes: null, metacritic: null };

    const crew = raw.credits?.crew ?? [];
    const directors = Array.from(
      new Set(crew.filter((c) => c.job === 'Director' && c.name).map((c) => c.name!.trim())),
    ).slice(0, 3);
    const writers = Array.from(
      new Set(
        crew
          .filter((c) => ['Writer', 'Screenplay', 'Story'].includes(c.job || '') && c.name)
          .map((c) => c.name!.trim()),
      ),
    ).slice(0, 3);
    const cast = (raw.credits?.cast ?? [])
      .filter((c) => c.name)
      .slice(0, 8)
      .map((c) => ({
        name: c.name!.trim(),
        character: (c.character || '').trim(),
      }));
    const studios = (raw.production_companies ?? [])
      .map((c) => (c.name || '').trim())
      .filter(Boolean)
      .slice(0, 2);
    const languages = Array.from(
      new Set(
        (raw.spoken_languages ?? [])
          .map((l) => (l.english_name || l.name || '').trim())
          .filter(Boolean),
      ),
    ).slice(0, 3);

    const data: RichMovieInfo = {
      tagline: raw.tagline?.trim() || null,
      certification: extractCertification(raw.release_dates),
      releaseDate: raw.release_date?.trim() || null,
      tmdbRating: raw.vote_average != null ? Math.round(raw.vote_average * 10) / 10 : null,
      tmdbVotes: raw.vote_count ?? null,
      imdbId,
      imdbRating: omdb.imdbRating,
      imdbVotes: omdb.imdbVotes,
      rottenTomatoes: omdb.rottenTomatoes,
      metacritic: omdb.metacritic,
      directors,
      writers,
      cast,
      studios,
      languages,
    };

    richMovieCache.set(tmdbId, { expiresAt: Date.now() + RICH_CACHE_TTL_MS, data });
    return data;
  } catch {
    return null;
  }
}

export function pickBestMatch(
  results: TmdbMovieResult[],
  title: string,
  year: number | null,
): TmdbMovieResult | null {
  if (!results.length) return null;

  const normalised = title.trim().toLowerCase();
  const scored = results.map((result) => {
    const resultTitle = (result.title || '').trim().toLowerCase();
    const resultYear = result.release_date ? Number(result.release_date.slice(0, 4)) : null;
    let score = 0;
    if (resultTitle === normalised) score += 100;
    else if (resultTitle.includes(normalised) || normalised.includes(resultTitle)) score += 40;
    if (year && resultYear != null) {
      const yearDelta = Math.abs(resultYear - year);
      // Scene releases often use the wrong nearby year (e.g. 2025 vs 2026).
      if (yearDelta === 0) score += 50;
      else if (yearDelta === 1) score += 30;
      else if (yearDelta === 2) score += 10;
    }
    if (result.poster_path) score += 5;
    score += (result.vote_average ?? 0) / 10;
    return { result, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  // Require a real title hit so a year-only coincidence can't win.
  if (!best || best.score < 40) return null;
  return best.result;
}

/**
 * TMDB's `year=` filter is strict. Scene filenames often have the wrong year for
 * new titles, so retry without a year when the filtered search comes up empty.
 */
export async function searchMoviesFlexible(
  title: string,
  year?: number | null,
): Promise<{ results: TmdbMovieResult[]; matchedWithYear: boolean }> {
  if (year) {
    const withYear = await searchMovies(title, year);
    if (withYear.length) return { results: withYear, matchedWithYear: true };
  }
  const open = await searchMovies(title, null);
  return { results: open, matchedWithYear: false };
}

async function downloadTmdbImage(
  imagePath: string,
  artworkCacheDir: string,
  fileStem: string,
  preferredSizes: string[],
): Promise<string> {
  const config = await getTmdbConfig();
  const available = [...config.images.poster_sizes, ...config.images.backdrop_sizes];
  const size =
    preferredSizes.find((candidate) => available.includes(candidate)) ??
    preferredSizes[0] ??
    'original';
  const imageUrl = `${config.images.secure_base_url}${size}${imagePath}`;

  const response = await fetch(imageUrl);
  if (!response.ok) {
    throw new Error(`Failed to download TMDB image (${response.status})`);
  }

  mkdirSync(artworkCacheDir, { recursive: true });
  const extension = path.extname(imagePath) || '.jpg';
  const localPath = path.join(artworkCacheDir, `${fileStem}${extension}`);
  writeFileSync(localPath, Buffer.from(await response.arrayBuffer()));
  return localPath;
}

export async function downloadPoster(
  posterPath: string,
  artworkCacheDir: string,
  fileStem: string,
): Promise<string> {
  return downloadTmdbImage(posterPath, artworkCacheDir, fileStem, ['w500', 'w780', 'original']);
}

export async function downloadBackdrop(
  backdropPath: string,
  artworkCacheDir: string,
  fileStem: string,
): Promise<string> {
  return downloadTmdbImage(backdropPath, artworkCacheDir, `${fileStem}-backdrop`, [
    'w1280',
    'w780',
    'original',
  ]);
}
