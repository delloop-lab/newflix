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
    if (year && resultYear === year) score += 50;
    if (result.poster_path) score += 5;
    score += (result.vote_average ?? 0) / 10;
    return { result, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.result ?? null;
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
