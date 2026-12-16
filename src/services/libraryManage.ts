import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { getAllMovieFolders, type AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { removeFaultyItemFromHealthCache } from './mediaHealth.js';
import {
  downloadBackdrop,
  downloadPoster,
  getMovieDetails,
  searchMovies,
} from './tmdb.js';
import {
  downloadTvBackdrop,
  downloadTvPoster,
  getTvDetails,
  getTvEpisode,
  searchTvShows,
} from './tmdbTv.js';
import { isUnderDirectory } from './fileOrganize.js';
import { excludeMovieDeletion, excludeSeriesDeletion } from './libraryExclusions.js';
import { safeRmdirSync, safeRmSync, safeUnlinkSync } from './deleteGuard.js';

function removeSubtitleRows(mediaType: 'movie' | 'episode', mediaId: number): void {
  const db = getDb();
  const subs = db
    .prepare('SELECT id, file_path FROM subtitles WHERE media_type = ? AND media_id = ?')
    .all(mediaType, mediaId) as Array<{ id: number; file_path: string }>;

  for (const sub of subs) {
    if (sub.file_path && existsSync(sub.file_path)) {
      try {
        safeUnlinkSync(sub.file_path);
      } catch {
        /* ignore locked subtitle */
      }
    }
  }
  db.prepare('DELETE FROM subtitles WHERE media_type = ? AND media_id = ?').run(mediaType, mediaId);
}

function cleanupEmptyDirTree(dir: string, stopAt: string): void {
  let current = path.resolve(dir);
  const root = path.resolve(stopAt).toLowerCase();
  for (let i = 0; i < 4; i += 1) {
    if (current.toLowerCase() === root || !isUnderDirectory(current, stopAt)) return;
    if (!existsSync(current)) return;
    try {
      if (readdirSync(current).length > 0) return;
      safeRmdirSync(current);
      current = path.dirname(current);
    } catch {
      return;
    }
  }
}

export function deleteMovie(
  paths: AppPaths,
  id: number,
  options: { deleteFiles?: boolean } = {},
): { ok: boolean; title: string; deletedFiles: boolean } {
  const db = getDb();
  const movie = db
    .prepare('SELECT id, title, file_path FROM movies WHERE id = ?')
    .get(id) as { id: number; title: string; file_path: string } | undefined;
  if (!movie) {
    throw new Error('Movie not found');
  }

  // Always remember the path so auto-scan does not re-import leftover files.
  excludeMovieDeletion(movie);

  removeSubtitleRows('movie', id);
  db.prepare(`DELETE FROM profile_watch_state WHERE media_type = 'movie' AND media_id = ?`).run(id);
  db.prepare('DELETE FROM movies WHERE id = ?').run(id);
  removeFaultyItemFromHealthCache('movie', id);

  let deletedFiles = false;
  const allowedRoots = [
    ...getAllMovieFolders(paths),
    ...(movie.file_path ? [path.dirname(path.resolve(movie.file_path))] : []),
  ].filter(Boolean);
  if (
    options.deleteFiles &&
    movie.file_path &&
    existsSync(movie.file_path) &&
    isSafeLibraryDeletePath(movie.file_path, allowedRoots)
  ) {
    const dir = path.dirname(movie.file_path);
    safeUnlinkSync(movie.file_path);
    deletedFiles = true;
    const remux = movie.file_path.replace(/\.[^.]+$/, '.newflix.mp4');
    if (
      remux !== movie.file_path &&
      existsSync(remux) &&
      isSafeLibraryDeletePath(remux, allowedRoots)
    ) {
      try {
        safeUnlinkSync(remux);
      } catch {
        /* ignore */
      }
    }
    const movieRoot =
      getAllMovieFolders(paths).find((folder) => isUnderDirectory(movie.file_path, folder)) ||
      allowedRoots.find((root) => isUnderDirectory(dir, root));
    if (movieRoot) cleanupEmptyDirTree(dir, movieRoot);
  }

  logActivity('info', 'library', `Deleted movie "${movie.title}"`, {
    movieId: id,
    deletedFiles,
    filePath: movie.file_path,
  });

  return { ok: true, title: movie.title, deletedFiles };
}

function isSafeLibraryDeletePath(filePath: string, allowedRoots: string[]): boolean {
  const resolved = path.resolve(filePath);
  // Never allow deleting a drive root (e.g. Z:\).
  if (/^[a-zA-Z]:[\\/]?$/i.test(resolved)) return false;
  return allowedRoots.some((root) => {
    const resolvedRoot = path.resolve(root);
    if (/^[a-zA-Z]:[\\/]?$/i.test(resolvedRoot)) return false;
    return isUnderDirectory(resolved, resolvedRoot) || resolved.toLowerCase() === resolvedRoot.toLowerCase();
  });
}

function seriesDeleteRoots(paths: AppPaths, folderPath: string | null | undefined): string[] {
  const roots = new Set<string>();
  if (paths.tv) roots.add(path.resolve(paths.tv));
  if (paths.mediaRoot) roots.add(path.resolve(paths.mediaRoot));
  if (folderPath) {
    const showFolder = path.resolve(folderPath);
    roots.add(showFolder);
    // Allow season folders that live beside the show folder on archive drives.
    const parent = path.dirname(showFolder);
    if (parent && !/^[a-zA-Z]:[\\/]?$/i.test(parent)) roots.add(parent);
  }
  return [...roots];
}

export function deleteSeries(
  paths: AppPaths,
  id: number,
  options: { deleteFiles?: boolean } = {},
): { ok: boolean; title: string; episodesRemoved: number; deletedFiles: boolean } {
  const db = getDb();
  const series = db
    .prepare('SELECT id, title, folder_path FROM series WHERE id = ?')
    .get(id) as { id: number; title: string; folder_path: string } | undefined;
  if (!series) {
    throw new Error('Series not found');
  }

  const episodes = db
    .prepare('SELECT id, file_path FROM episodes WHERE series_id = ?')
    .all(id) as Array<{ id: number; file_path: string }>;

  // Always remember the show folder so auto-scan does not re-import leftover files.
  excludeSeriesDeletion({
    title: series.title,
    folder_path: series.folder_path,
    episodePaths: episodes.map((ep) => ep.file_path),
  });

  for (const ep of episodes) {
    removeSubtitleRows('episode', ep.id);
    db.prepare(`DELETE FROM profile_watch_state WHERE media_type = 'episode' AND media_id = ?`).run(ep.id);
    removeFaultyItemFromHealthCache('episode', ep.id);
  }

  let deletedFiles = false;
  const allowedRoots = seriesDeleteRoots(paths, series.folder_path);
  if (options.deleteFiles) {
    for (const ep of episodes) {
      if (!ep.file_path || !existsSync(ep.file_path)) continue;
      if (!isSafeLibraryDeletePath(ep.file_path, allowedRoots)) continue;
      try {
        safeUnlinkSync(ep.file_path);
        deletedFiles = true;
      } catch {
        /* ignore */
      }
      const remux = ep.file_path.replace(/\.[^.]+$/, '.newflix.mp4');
      if (remux !== ep.file_path && existsSync(remux) && isSafeLibraryDeletePath(remux, allowedRoots)) {
        try {
          safeUnlinkSync(remux);
        } catch {
          /* ignore */
        }
      }
      for (const root of allowedRoots) {
        if (isUnderDirectory(ep.file_path, root)) {
          cleanupEmptyDirTree(path.dirname(ep.file_path), root);
          break;
        }
      }
    }
    if (
      series.folder_path &&
      existsSync(series.folder_path) &&
      isSafeLibraryDeletePath(series.folder_path, allowedRoots) &&
      path.resolve(series.folder_path).toLowerCase() !== path.resolve(paths.tv).toLowerCase()
    ) {
      try {
        safeRmSync(series.folder_path, { recursive: true, force: true });
        deletedFiles = true;
      } catch {
        /* ignore */
      }
    }
  }

  db.prepare('DELETE FROM episodes WHERE series_id = ?').run(id);
  db.prepare('DELETE FROM series WHERE id = ?').run(id);

  logActivity('info', 'library', `Deleted TV series "${series.title}"`, {
    seriesId: id,
    episodesRemoved: episodes.length,
    deletedFiles,
  });

  return { ok: true, title: series.title, episodesRemoved: episodes.length, deletedFiles };
}
export function deleteEpisode(
  paths: AppPaths,
  id: number,
  options: { deleteFiles?: boolean } = {},
): { ok: boolean; title: string; deletedFiles: boolean } {
  const db = getDb();
  const episode = db
    .prepare(
      `SELECT e.id, e.series_id, e.season_number, e.episode_number, e.title, e.file_path,
              s.title AS series_title
       FROM episodes e
       JOIN series s ON s.id = e.series_id
       WHERE e.id = ?`,
    )
    .get(id) as
    | {
        id: number;
        series_id: number;
        season_number: number;
        episode_number: number;
        title: string | null;
        file_path: string;
        series_title: string;
      }
    | undefined;
  if (!episode) {
    throw new Error('Episode not found');
  }

  removeSubtitleRows('episode', id);
  db.prepare(`DELETE FROM profile_watch_state WHERE media_type = 'episode' AND media_id = ?`).run(id);
  db.prepare('DELETE FROM episodes WHERE id = ?').run(id);
  removeFaultyItemFromHealthCache('episode', id);

  let deletedFiles = false;
  const seriesFolder = db
    .prepare('SELECT folder_path FROM series WHERE id = ?')
    .get(episode.series_id) as { folder_path: string } | undefined;
  const allowedRoots = seriesDeleteRoots(paths, seriesFolder?.folder_path);
  if (
    options.deleteFiles &&
    episode.file_path &&
    existsSync(episode.file_path) &&
    isSafeLibraryDeletePath(episode.file_path, allowedRoots)
  ) {
    const dir = path.dirname(episode.file_path);
    safeUnlinkSync(episode.file_path);
    deletedFiles = true;
    const remux = episode.file_path.replace(/\.[^.]+$/, '.newflix.mp4');
    if (
      remux !== episode.file_path &&
      existsSync(remux) &&
      isSafeLibraryDeletePath(remux, allowedRoots)
    ) {
      try {
        safeUnlinkSync(remux);
      } catch {
        /* ignore */
      }
    }
    for (const root of allowedRoots) {
      if (isUnderDirectory(dir, root) || path.resolve(dir).toLowerCase().startsWith(path.resolve(root).toLowerCase())) {
        cleanupEmptyDirTree(dir, root);
        break;
      }
    }
  }

  const epCode = `S${String(episode.season_number).padStart(2, '0')}E${String(episode.episode_number).padStart(2, '0')}`;
  const label = `${episode.series_title} ${epCode}`;
  logActivity('info', 'library', `Deleted TV episode "${label}"`, {
    episodeId: id,
    deletedFiles,
    filePath: episode.file_path,
  });

  return { ok: true, title: label, deletedFiles };
}

export async function searchTmdbForAdmin(
  kind: 'movie' | 'series',
  query: string,
  year?: number | null,
): Promise<
  Array<{
    tmdbId: number;
    title: string;
    year: number | null;
    overview: string;
    posterUrl: string | null;
  }>
> {
  const q = query.trim();
  if (!q) return [];
  if (kind === 'movie') {
    const results = await searchMovies(q, year ?? null);
    return results.slice(0, 10).map((item) => ({
      tmdbId: item.id,
      title: item.title,
      year: item.release_date ? Number(item.release_date.slice(0, 4)) || null : null,
      overview: item.overview ?? '',
      posterUrl: item.poster_path ? `https://image.tmdb.org/t/p/w185${item.poster_path}` : null,
    }));
  }
  const results = await searchTvShows(q, year ?? null);
  return results.slice(0, 10).map((item) => ({
    tmdbId: item.id,
    title: item.name,
    year: item.first_air_date ? Number(item.first_air_date.slice(0, 4)) || null : null,
    overview: item.overview ?? '',
    posterUrl: item.poster_path ? `https://image.tmdb.org/t/p/w185${item.poster_path}` : null,
  }));
}

export async function rematchMovie(
  paths: AppPaths,
  id: number,
  tmdbId: number,
): Promise<{ ok: boolean; title: string; year: number | null; tmdbId: number }> {
  const db = getDb();
  const movie = db.prepare('SELECT id FROM movies WHERE id = ?').get(id) as { id: number } | undefined;
  if (!movie) throw new Error('Movie not found');

  const details = await getMovieDetails(tmdbId);
  const year = details.release_date ? Number(details.release_date.slice(0, 4)) || null : null;
  const genres = (details.genres ?? []).map((g) => g.name).join(', ');
  const stem = `tmdb-${details.id}`;

  let localPoster: string | null = null;
  if (details.poster_path) {
    localPoster = await downloadPoster(details.poster_path, paths.artworkCache, stem);
  }
  let localBackdrop: string | null = null;
  if (details.backdrop_path) {
    localBackdrop = await downloadBackdrop(details.backdrop_path, paths.artworkCache, stem);
  }

  db.prepare(
    `UPDATE movies SET
      title = ?,
      sort_title = ?,
      year = ?,
      overview = ?,
      runtime_minutes = ?,
      rating = ?,
      genres = ?,
      poster_path = COALESCE(?, poster_path),
      backdrop_path = COALESCE(?, backdrop_path),
      tmdb_id = ?,
      collection_id = ?,
      collection_name = ?,
      identified = 1,
      notes = 'Matched manually via Admin TMDB search',
      date_modified = datetime('now')
     WHERE id = ?`,
  ).run(
    details.title,
    details.title.replace(/^(The|A|An)\s+/i, ''),
    year,
    details.overview ?? null,
    details.runtime ?? null,
    details.vote_average ?? null,
    genres || null,
    localPoster,
    localBackdrop,
    details.id,
    details.belongs_to_collection?.id ?? 0,
    details.belongs_to_collection?.name ?? null,
    id,
  );

  logActivity('info', 'library', `Updated TMDB match for movie #${id} → "${details.title}"`, {
    movieId: id,
    tmdbId: details.id,
  });

  return { ok: true, title: details.title, year, tmdbId: details.id };
}

export async function rematchSeries(
  paths: AppPaths,
  id: number,
  tmdbId: number,
): Promise<{ ok: boolean; title: string; year: number | null; tmdbId: number }> {
  const db = getDb();
  const series = db.prepare('SELECT id FROM series WHERE id = ?').get(id) as { id: number } | undefined;
  if (!series) throw new Error('Series not found');

  const details = await getTvDetails(tmdbId);
  const year = details.first_air_date ? Number(details.first_air_date.slice(0, 4)) || null : null;
  const genres = (details.genres ?? []).map((g) => g.name).join(', ');

  let localPoster: string | null = null;
  if (details.poster_path) {
    localPoster = await downloadTvPoster(details.poster_path, paths.artworkCache, `tmdb-tv-${details.id}`);
  }
  let localBackdrop: string | null = null;
  if (details.backdrop_path) {
    localBackdrop = await downloadTvBackdrop(details.backdrop_path, paths.artworkCache, `tmdb-tv-${details.id}`);
  }

  db.prepare(
    `UPDATE series SET
      title = ?,
      sort_title = ?,
      year = ?,
      overview = ?,
      genres = ?,
      poster_path = COALESCE(?, poster_path),
      backdrop_path = COALESCE(?, backdrop_path),
      tmdb_id = ?,
      identified = 1
     WHERE id = ?`,
  ).run(
    details.name,
    details.name.replace(/^(The|A|An)\s+/i, ''),
    year,
    details.overview ?? null,
    genres || null,
    localPoster,
    localBackdrop,
    details.id,
    id,
  );

  const episodes = db
    .prepare('SELECT id, season_number, episode_number FROM episodes WHERE series_id = ?')
    .all(id) as Array<{ id: number; season_number: number; episode_number: number }>;

  for (const ep of episodes) {
    try {
      const epDetails = await getTvEpisode(details.id, ep.season_number, ep.episode_number);
      db.prepare('UPDATE episodes SET title = ?, overview = ?, runtime_minutes = ? WHERE id = ?').run(
        epDetails.name ?? null,
        epDetails.overview ?? null,
        epDetails.runtime ?? null,
        ep.id,
      );
    } catch {
      /* episode number may not exist on TMDB yet */
    }
  }

  logActivity('info', 'library', `Updated TMDB match for series #${id} → "${details.name}"`, {
    seriesId: id,
    tmdbId: details.id,
  });

  return { ok: true, title: details.name, year, tmdbId: details.id };
}
