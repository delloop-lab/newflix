import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const PathsSchema = z.object({
  environment: z.string().default('development'),
  mediaRoot: z.string(),
  movies: z.string(),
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

function resolveConfigFile(): string {
  const local = getLocalConfigFile();
  const main = path.join(projectRoot, 'config', 'paths.json');
  if (existsSync(local)) return local;
  return main;
}

export function getProjectRoot(): string {
  return projectRoot;
}

function normalizePaths(parsed: AppPaths): AppPaths {
  return {
    ...parsed,
    mediaRoot: path.resolve(parsed.mediaRoot),
    movies: path.resolve(parsed.movies),
    tv: path.resolve(parsed.tv),
    downloadWatchFolders: parsed.downloadWatchFolders
      .map((folder) => folder.trim())
      .filter(Boolean)
      .map((folder) => path.resolve(folder)),
    artworkCache: path.resolve(parsed.artworkCache),
    subtitlesCache: path.resolve(parsed.subtitlesCache),
    temp: path.resolve(parsed.temp),
    database: path.resolve(parsed.database),
  };
}

export function loadPaths(): AppPaths {
  const configFile = resolveConfigFile();
  if (!existsSync(configFile)) {
    throw new Error(`Path config not found: ${configFile}`);
  }

  const raw = JSON.parse(readFileSync(configFile, 'utf8')) as unknown;
  const parsed = PathsSchema.parse(raw);
  return normalizePaths(parsed);
}

export function saveLocalPaths(current: AppPaths, updates: Partial<AppPaths>): AppPaths {
  const merged = PathsSchema.parse({
    ...current,
    ...updates,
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
