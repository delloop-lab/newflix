import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const PathsSchema = z.object({
  environment: z.string().default('development'),
  mediaRoot: z.string(),
  movies: z.string(),
  extraMovieFolders: z.array(z.string()).default([]),
  tv: z.string(),
  downloadWatchFolders: z.array(z.string()).min(1),
  artworkCache: z.string(),
  subtitlesCache: z.string(),
  temp: z.string(),
  database: z.string(),
});

export type AppPaths = z.infer<typeof PathsSchema>;

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export function getLocalConfigFile(): string {
  return path.join(projectRoot, 'config', 'paths.local.json');
}

function resolveConfigFile(): { file: string; isLocal: boolean } {
  const local = getLocalConfigFile();
  const main = path.join(projectRoot, 'config', 'paths.json');
  if (existsSync(local)) return { file: local, isLocal: true };
  return { file: main, isLocal: false };
}

export function getProjectRoot(): string {
  return projectRoot;
}

/** On Windows, check whether a drive-letter root (like D:\) exists on this PC. */
function isDriveAvailable(targetPath: string): boolean {
  if (process.platform !== 'win32') return true;
  const trimmed = targetPath.trim();
  const driveMatch = trimmed.match(/^([a-zA-Z]):[\\/]/);
  if (!driveMatch) return true;
  const root = `${driveMatch[1]}:\\`;
  // Never existsSync mapped NAS roots here — a stalled SMB share freezes boot forever.
  // Keep configured Z:/W: paths; runtime probes use killable child processes instead.
  const letter = driveMatch[1].toUpperCase();
  if (letter === 'Z' || letter === 'W' || letter === 'Y' || letter === 'X') {
    return true;
  }
  try {
    return existsSync(root);
  } catch {
    return true;
  }
}

function fallbackIfDriveMissing(configured: string, fallback: string): string {
  return isDriveAvailable(configured) ? configured : fallback;
}

function normalizePaths(parsed: AppPaths): AppPaths {
  const resolvedMovies = path.resolve(parsed.movies);
  const resolvedMoviesLower = resolvedMovies.toLowerCase();
  const seenExtra = new Set<string>([resolvedMoviesLower]);
  const uniqueExtraMovies: string[] = [];
  for (const rawFolder of parsed.extraMovieFolders ?? []) {
    const trimmed = rawFolder.trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    const key = resolved.toLowerCase();
    if (seenExtra.has(key)) continue;
    seenExtra.add(key);
    uniqueExtraMovies.push(resolved);
  }
  const uniqueWatch = Array.from(
    new Set(
      parsed.downloadWatchFolders
        .map((folder) => folder.trim())
        .filter(Boolean)
        .map((folder) => path.resolve(folder)),
    ),
  );
  return {
    ...parsed,
    mediaRoot: path.resolve(parsed.mediaRoot),
    movies: resolvedMovies,
    extraMovieFolders: uniqueExtraMovies,
    tv: path.resolve(parsed.tv),
    downloadWatchFolders: uniqueWatch.length ? uniqueWatch : [path.resolve(parsed.mediaRoot, 'downloads')],
    artworkCache: path.resolve(parsed.artworkCache),
    subtitlesCache: path.resolve(parsed.subtitlesCache),
    temp: path.resolve(parsed.temp),
    database: path.resolve(parsed.database),
  };
}

export function getAllMovieFolders(paths: AppPaths): string[] {
  return [paths.movies, ...(paths.extraMovieFolders ?? [])].filter(Boolean);
}

export function loadPaths(): AppPaths {
  const { file: configFile, isLocal } = resolveConfigFile();
  if (!existsSync(configFile)) {
    throw new Error(`Path config not found: ${configFile}`);
  }

  const rawText = readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '');
  const raw = JSON.parse(rawText) as unknown;
  const parsed = PathsSchema.parse(raw);

  // When booting from the repo's default config/paths.json on a new PC (e.g. fresh GitHub download),
  // gracefully fall back to <appFolder>\data\... if the DEV drive (like D:\) does not exist here,
  // or if database still points to another PC's dev repo folder.
  if (!isLocal) {
    const appData = path.join(projectRoot, 'data');
    const resolvedDb = path.resolve(parsed.database);
    const pointsToOtherDevRepo =
      resolvedDb.toLowerCase().startsWith('c:\\projects\\newflix\\') &&
      projectRoot.toLowerCase() !== 'c:\\projects\\newflix';

    const adjusted: AppPaths = {
      ...parsed,
      mediaRoot: fallbackIfDriveMissing(parsed.mediaRoot, appData),
      movies: fallbackIfDriveMissing(parsed.movies, path.join(appData, 'movies')),
      tv: fallbackIfDriveMissing(parsed.tv, path.join(appData, 'tv')),
      downloadWatchFolders: parsed.downloadWatchFolders.map((folder, idx) =>
        fallbackIfDriveMissing(
          folder,
          path.join(appData, 'downloads', idx === 0 ? 'incoming' : 'completed'),
        ),
      ),
      artworkCache: fallbackIfDriveMissing(parsed.artworkCache, path.join(appData, 'library-artwork')),
      subtitlesCache: fallbackIfDriveMissing(parsed.subtitlesCache, path.join(appData, 'subtitles')),
      temp: fallbackIfDriveMissing(parsed.temp, path.join(appData, 'temp')),
      database:
        pointsToOtherDevRepo || !isDriveAvailable(parsed.database)
          ? path.join(appData, 'library.sqlite')
          : parsed.database,
    };
    return normalizePaths(adjusted);
  }

  return normalizePaths(parsed);
}

export function saveLocalPaths(current: AppPaths, updates: Partial<AppPaths>): AppPaths {
  const merged = PathsSchema.parse({
    ...current,
    ...updates,
    extraMovieFolders:
      updates.extraMovieFolders !== undefined
        ? updates.extraMovieFolders.map((folder) => folder.trim()).filter(Boolean)
        : current.extraMovieFolders ?? [],
    downloadWatchFolders:
      updates.downloadWatchFolders !== undefined
        ? updates.downloadWatchFolders.map((folder) => folder.trim()).filter(Boolean)
        : current.downloadWatchFolders,
  });
  const normalized = normalizePaths(merged);
  const localFile = getLocalConfigFile();
  mkdirSync(path.dirname(localFile), { recursive: true });
  writeFileSync(localFile, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
  Object.assign(current, normalized);
  return current;
}

export function pathStatus(folder: string): { path: string; exists: boolean } {
  return { path: folder, exists: existsSync(folder) };
}
