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
  vote_count?: number;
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

export async function searchMovies(
  title: string,
  year?: number | null,
  includeAdult = false,
): Promise<TmdbMovieResult[]> {
  const data = await tmdbGet<{ results: TmdbMovieResult[] }>('/search/movie', {
    query: title,
    include_adult: includeAdult ? 'true' : 'false',
    year: year ?? undefined,
  });
  return data.results ?? [];
}

export async function getMovieDetails(tmdbId: number): Promise<TmdbMovieDetails> {
  return tmdbGet<TmdbMovieDetails>(`/movie/${tmdbId}`);
}

export type TopCastMember = { name: string; character: string };

const topCastCache = new Map<string, { expiresAt: number; cast: TopCastMember[] }>();
const titleLogoCache = new Map<string, { expiresAt: number; logoUrl: string | null }>();
const TOP_CAST_TTL_MS = 24 * 60 * 60 * 1000;

type TmdbLogoImage = {
  file_path?: string;
  iso_639_1?: string | null;
  vote_average?: number;
  aspect_ratio?: number;
  width?: number;
};

function pickBestTitleLogo(logos: TmdbLogoImage[]): string | null {
  const ranked = logos
    .filter((l) => (l.file_path || '').trim())
    .map((l) => {
      let score = Number(l.vote_average) || 0;
      const lang = String(l.iso_639_1 || '').toLowerCase();
      if (lang === 'en') score += 50;
      else if (!lang) score += 8;
      const ar = Number(l.aspect_ratio) || 0;
      // Prefer wide wordmarks over square marks / icons.
      if (ar >= 2 && ar <= 6) score += 22;
      else if (ar > 6) score += 12;
      else if (ar > 0 && ar < 1.4) score -= 8;
      if ((l.width || 0) >= 400) score += 5;
      return { path: String(l.file_path).trim(), score };
    })
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  return best ? `https://image.tmdb.org/t/p/w500${best.path}` : null;
}

/** Lightweight credits fetch — top-billed names only (cached). */
export async function getTopCast(
  kind: 'movie' | 'tv',
  tmdbId: number,
  limit = 3,
): Promise<TopCastMember[]> {
  if (!tmdbId || !Number.isFinite(tmdbId)) return [];
  const cacheKey = `${kind}:${tmdbId}:${limit}`;
  const cached = topCastCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.cast;

  try {
    const endpoint = kind === 'tv' ? `/tv/${tmdbId}/credits` : `/movie/${tmdbId}/credits`;
    const data = await tmdbGet<{
      cast?: Array<{ name?: string; character?: string; order?: number }>;
    }>(endpoint);
    const cast = (data.cast ?? [])
      .filter((c) => (c.name || '').trim())
      .sort((a, b) => (a.order ?? 99) - (b.order ?? 99))
      .slice(0, Math.max(1, limit))
      .map((c) => ({
        name: String(c.name).trim(),
        character: String(c.character || '').trim(),
      }));
    topCastCache.set(cacheKey, { expiresAt: Date.now() + TOP_CAST_TTL_MS, cast });
    return cast;
  } catch {
    return [];
  }
}

/** Official title logo (wordmark) URL, or null when TMDB has none. Cached. */
export async function getTitleLogoUrl(
  kind: 'movie' | 'tv',
  tmdbId: number,
): Promise<string | null> {
  if (!tmdbId || !Number.isFinite(tmdbId)) return null;
  const cacheKey = `${kind}:${tmdbId}`;
  const cached = titleLogoCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.logoUrl;

  try {
    const endpoint = kind === 'tv' ? `/tv/${tmdbId}/images` : `/movie/${tmdbId}/images`;
    const data = await tmdbGet<{ logos?: TmdbLogoImage[] }>(endpoint, {
      include_image_language: 'en,null',
    });
    const logoUrl = pickBestTitleLogo(data.logos ?? []);
    titleLogoCache.set(cacheKey, { expiresAt: Date.now() + TOP_CAST_TTL_MS, logoUrl });
    return logoUrl;
  } catch {
    titleLogoCache.set(cacheKey, { expiresAt: Date.now() + TOP_CAST_TTL_MS, logoUrl: null });
    return null;
  }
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

const NUMBER_WORDS: Record<string, string> = {
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  nine: '9',
  ten: '10',
  first: '1st',
  second: '2nd',
  third: '3rd',
  fourth: '4th',
  fifth: '5th',
  sixth: '6th',
  seventh: '7th',
  eighth: '8th',
  ninth: '9th',
  tenth: '10th',
  ii: '2',
  iii: '3',
  iv: '4',
  v: '5',
  vi: '6',
  vii: '7',
  viii: '8',
  ix: '9',
};

const MATCH_STOPWORDS = new Set(['the', 'a', 'an', 'and', 'of']);

/** Lowercase, accents and punctuation removed: "The Protégé" → "the protege". */
function literalTitleKey(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Also equates number words and digits: "4 for Texas" = "Four for Texas". */
function normaliseTitleForMatch(value: string): string {
  return literalTitleKey(value)
    .split(' ')
    .map((word) => NUMBER_WORDS[word] ?? word)
    .join(' ');
}

function titleWordSet(normalised: string): Set<string> {
  const words = normalised.split(' ').filter(Boolean);
  const meaningful = words.filter((word) => !MATCH_STOPWORDS.has(word));
  // "Zoeys" = "Zoey", "Devils" = "Devil".
  return new Set((meaningful.length ? meaningful : words).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w)));
}

/** Share of words the two titles have in common (0–1). */
function titleSimilarity(a: string, b: string): number {
  const setA = titleWordSet(a);
  const setB = titleWordSet(b);
  if (!setA.size || !setB.size) return 0;
  let shared = 0;
  for (const word of setA) if (setB.has(word)) shared += 1;
  return (2 * shared) / (setA.size + setB.size);
}

export function pickBestMatch(
  results: TmdbMovieResult[],
  title: string,
  year: number | null,
): TmdbMovieResult | null {
  if (!results.length) return null;

  const normalised = normaliseTitleForMatch(title);
  const literal = literalTitleKey(title);
  const scored = results.map((result) => {
    const resultTitle = normaliseTitleForMatch(result.title || '');
    const resultYear = result.release_date ? Number(result.release_date.slice(0, 4)) : null;
    let score = 0;
    let titleHit = true;
    const similarity = titleSimilarity(normalised, resultTitle);
    // "CocaCola" = "Coca-Cola".
    if (resultTitle.replace(/ /g, '') === normalised.replace(/ /g, '')) score += 100;
    else if (similarity >= 0.5) score += Math.round(similarity * 90);
    else titleHit = false;
    // "Nine" should beat "9" when the filename spells it out.
    if (literalTitleKey(result.title || '') === literal) score += 15;
    if (year && resultYear != null) {
      const yearDelta = Math.abs(resultYear - year);
      // Scene releases often use the wrong nearby year (e.g. 2025 vs 2026).
      if (yearDelta === 0) score += 50;
      else if (yearDelta === 1) score += 40;
      else if (yearDelta === 2) score += 10;
    }
    if (result.poster_path) score += 5;
    score += (result.vote_average ?? 0) / 10;
    // Same title, near year: prefer the film people have actually rated over an 11-vote namesake.
    // Kept small for partial titles so popularity can't outweigh a better year match.
    const voteCap = resultTitle.replace(/ /g, '') === normalised.replace(/ /g, '') ? 30 : 10;
    score += Math.min(voteCap, Math.log10((result.vote_count ?? 0) + 1) * 10);
    return { result, score, titleHit };
  });

  // Require a real title hit so a year-only coincidence can't win.
  const candidates = scored.filter((entry) => entry.titleHit);
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.result ?? null;
}

/**
 * TMDB's `year=` filter is strict. Scene filenames often have the wrong year for
 * new titles, so retry without a year when the filtered search comes up empty.
 */
export async function searchMoviesFlexible(
  title: string,
  year?: number | null,
): Promise<{ results: TmdbMovieResult[]; matchedWithYear: boolean }> {
  // TMDB search does not treat "and" and "&" as the same word.
  const queries = [title];
  if (/\band\b/i.test(title)) queries.push(title.replace(/\band\b/gi, '&'));
  const search = async (includeAdult: boolean) => {
    for (const query of queries) {
      if (year) {
        const withYear = await searchMovies(query, year, includeAdult);
        if (withYear.length) return { results: withYear, matchedWithYear: true };
      }
      const open = await searchMovies(query, null, includeAdult);
      if (open.length) return { results: open, matchedWithYear: false };
    }
    return { results: [] as TmdbMovieResult[], matchedWithYear: false };
  };

  const normal = await search(false);
  if (pickBestMatch(normal.results, title, year ?? null)) return normal;
  // TMDB's adult filter also hides some ordinary arthouse films; only consulted when
  // nothing matched, and pickBestMatch still requires a close title match.
  const unfiltered = await search(true);
  return pickBestMatch(unfiltered.results, title, year ?? null) ? unfiltered : normal;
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
