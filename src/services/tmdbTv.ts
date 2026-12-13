import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { requireEnv } from '../config/loadEnv.js';

export type TmdbTvResult = {
  id: number;
  name: string;
  original_name?: string;
  overview?: string;
  first_air_date?: string;
  poster_path?: string | null;
  backdrop_path?: string | null;
  vote_average?: number;
  genre_ids?: number[];
};

export type TmdbTvDetails = TmdbTvResult & {
  genres?: Array<{ id: number; name: string }>;
  number_of_seasons?: number;
};

export type TmdbEpisodeDetails = {
  id: number;
  name: string;
  overview?: string;
  season_number: number;
  episode_number: number;
  runtime?: number | null;
  still_path?: string | null;
  air_date?: string;
};

function apiKey(): string {
  return requireEnv('TMDB_API_KEY');
}

async function tmdbGet<T>(endpoint: string, query: Record<string, string | number | undefined> = {}): Promise<T> {
  const url = new URL(`https://api.themoviedb.org/3${endpoint}`);
  url.searchParams.set('api_key', apiKey());
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`TMDB ${endpoint} failed (${response.status}): ${await response.text()}`);
  }
  return (await response.json()) as T;
}

export async function searchTvShows(name: string, year?: number | null): Promise<TmdbTvResult[]> {
  const data = await tmdbGet<{ results: TmdbTvResult[] }>('/search/tv', {
    query: name,
    include_adult: 'false',
    first_air_date_year: year ?? undefined,
  });
  return data.results ?? [];
}

export async function getTvDetails(tvId: number): Promise<TmdbTvDetails> {
  return tmdbGet<TmdbTvDetails>(`/tv/${tvId}`);
}

export async function getTvEpisode(
  tvId: number,
  season: number,
  episode: number,
): Promise<TmdbEpisodeDetails> {
  return tmdbGet<TmdbEpisodeDetails>(`/tv/${tvId}/season/${season}/episode/${episode}`);
}

export function pickBestTvMatch(results: TmdbTvResult[], title: string, year: number | null): TmdbTvResult | null {
  if (!results.length) return null;
  const normalised = title.trim().toLowerCase();
  const scored = results.map((result) => {
    const resultTitle = (result.name || '').trim().toLowerCase();
    const resultYear = result.first_air_date ? Number(result.first_air_date.slice(0, 4)) : null;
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

async function downloadTvImage(
  imagePath: string,
  artworkCacheDir: string,
  fileStem: string,
  size: string,
): Promise<string> {
  const imageUrl = `https://image.tmdb.org/t/p/${size}${imagePath}`;
  const response = await fetch(imageUrl);
  if (!response.ok) throw new Error(`Failed to download TV image (${response.status})`);
  mkdirSync(artworkCacheDir, { recursive: true });
  const extension = path.extname(imagePath) || '.jpg';
  const localPath = path.join(artworkCacheDir, `${fileStem}${extension}`);
  writeFileSync(localPath, Buffer.from(await response.arrayBuffer()));
  return localPath;
}

export async function downloadTvPoster(
  posterPath: string,
  artworkCacheDir: string,
  fileStem: string,
): Promise<string> {
  return downloadTvImage(posterPath, artworkCacheDir, fileStem, 'w500');
}

export async function downloadTvBackdrop(
  backdropPath: string,
  artworkCacheDir: string,
  fileStem: string,
): Promise<string> {
  return downloadTvImage(backdropPath, artworkCacheDir, `${fileStem}-backdrop`, 'w1280');
}

export async function downloadTvStill(
  stillPath: string,
  artworkCacheDir: string,
  fileStem: string,
): Promise<string> {
  return downloadTvImage(stillPath, artworkCacheDir, `${fileStem}-still`, 'w780');
}
