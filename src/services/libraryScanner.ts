import { existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isVideoFile, parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { importMovieFromFile } from './importMovie.js';

export type LibraryScanResult = {
  scanned: number;
  imported: number;
  skipped: number;
  failed: number;
  messages: string[];
};

function listVideos(folder: string): string[] {
  if (!existsSync(folder)) return [];
  const found: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 8) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (entry.isFile() && isVideoFile(full)) found.push(full);
    }
  };
  walk(folder, 0);
  return found;
}

function isCatalogued(filePath: string): boolean {
  const db = getDb();
  if (db.prepare('SELECT id FROM movies WHERE file_path = ?').get(filePath)) return true;
  if (db.prepare('SELECT id FROM episodes WHERE file_path = ?').get(filePath)) return true;

  const episode = parseEpisodeFilename(filePath);
  if (episode) {
    const row = db
      .prepare(
        `SELECT e.id
         FROM episodes e
         JOIN series s ON s.id = e.series_id
         WHERE lower(s.title) = lower(?)
           AND e.season_number = ?
           AND e.episode_number = ?`,
      )
      .get(episode.showTitle, episode.season, episode.episode);
    return Boolean(row);
  }

  const movie = parseMovieFilename(filePath);
  if (movie.title) {
    const row = db
      .prepare(
        `SELECT id FROM movies
         WHERE lower(title) = lower(?)
           AND (? IS NULL OR year = ?)`,
      )
      .get(movie.title, movie.year, movie.year);
    return Boolean(row);
  }

  return false;
}

function isStableLibraryFile(filePath: string): boolean {
  try {
    const stats = statSync(filePath);
    if (stats.size <= 0) return false;
    // Library files can be older; only skip brand-new copies
    if (Date.now() - stats.mtimeMs < 15_000) return false;
    return true;
  } catch {
    return false;
  }
}

export async function scanLibraryFolders(
  paths: AppPaths,
  options: { limit?: number } = {},
): Promise<LibraryScanResult> {
  const limit = options.limit ?? 40;
  const candidates = [
    ...listVideos(paths.movies).map((filePath) => ({ filePath, kind: 'movie' as const })),
    ...listVideos(paths.tv).map((filePath) => ({ filePath, kind: 'episode' as const })),
  ].filter(({ filePath }) => isStableLibraryFile(filePath) && !isCatalogued(filePath));

  const result: LibraryScanResult = {
    scanned: candidates.length,
    imported: 0,
    skipped: 0,
    failed: 0,
    messages: [],
  };

  for (const item of candidates.slice(0, limit)) {
    try {
      if (item.kind === 'episode' || parseEpisodeFilename(item.filePath)) {
        const imported = await importEpisodeFromFile(paths, item.filePath, {
          copyIntoLibrary: false,
          moveSource: false,
        });
        if (imported.ok) {
          result.imported += 1;
          result.messages.push(imported.message);
        } else {
          result.failed += 1;
          result.messages.push(imported.message);
        }
      } else {
        const imported = await importMovieFromFile(paths, item.filePath, {
          organiseIntoLibrary: false,
          moveSource: false,
        });
        if (imported.ok) {
          result.imported += 1;
          result.messages.push(imported.message);
        } else {
          result.failed += 1;
          result.messages.push(imported.message);
        }
      }
    } catch (error) {
      result.failed += 1;
      result.messages.push(error instanceof Error ? error.message : String(error));
    }
  }

  result.skipped = Math.max(0, candidates.length - Math.min(candidates.length, limit));

  logActivity('info', 'library', 'Library folder scan finished', {
    scanned: result.scanned,
    imported: result.imported,
    failed: result.failed,
    skipped: result.skipped,
  });

  return result;
}
