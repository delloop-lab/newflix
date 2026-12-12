import { existsSync, readdirSync, rmSync, rmdirSync, unlinkSync } from 'node:fs';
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

function removeSubtitleRows(mediaType: 'movie' | 'episode', mediaId: number): void {
  const db = getDb();
  const subs = db
    .prepare('SELECT id, file_path FROM subtitles WHERE media_type = ? AND media_id = ?')
    .all(mediaType, mediaId) as Array<{ id: number; file_path: string }>;

  for (const sub of subs) {
    if (sub.file_path && existsSync(sub.file_path)) {
      try {
        unlinkSync(sub.file_path);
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
      rmdirSync(current);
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

  removeSubtitleRows('movie', id);
  db.prepare(`DELETE FROM profile_watch_state WHERE media_type = 'movie' AND media_id = ?`).run(id);
  db.prepare('DELETE FROM movies WHERE id = ?').run(id);
  removeFaultyItemFromHealthCache('movie', id);

  let deletedFiles = false;
  const movieRoot = movie.file_path
    ? getAllMovieFolders(paths).find((folder) => isUnderDirectory(movie.file_path, folder))
    : undefined;
  if (options.deleteFiles && movie.file_path && movieRoot) {
    const dir = path.dirname(movie.file_path);
    if (existsSync(movie.file_path)) {
      unlinkSync(movie.file_path);
      deletedFiles = true;
    }
    const remux = movie.file_path.replace(/\.[^.]+$/, '.newflix.mp4');
    if (remux !== movie.file_path && existsSync(remux)) {
      try {
        unlinkSync(remux);
      } catch {
        /* ignore */
      }
    }
    cleanupEmptyDirTree(dir, movieRoot);
  }

  logActivity('info', 'library', `Deleted movie "${movie.title}"`, {
    movieId: id,
    deletedFiles,
    filePath: movie.file_path,
  });

  return { ok: true, title: movie.title, deletedFiles };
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

  for (const ep of episodes) {
    removeSubtitleRows('episode', ep.id);
    db.prepare(`DELETE FROM profile_watch_state WHERE media_type = 'episode' AND media_id = ?`).run(ep.id);
    removeFaultyItemFromHealthCache('episode', ep.id);
  }

  let deletedFiles = false;
  if (options.deleteFiles) {
    for (const ep of episodes) {
      if (ep.file_path && isUnderDirectory(ep.file_path, paths.tv) && existsSync(ep.file_path)) {
        try {
          unlinkSync(ep.file_path);
          deletedFiles = true;
        } catch {
          /* ignore */
        }
        const remux = ep.file_path.replace(/\.[^.]+$/, '.newflix.mp4');
        if (remux !== ep.file_path && existsSync(remux)) {
          try {
            unlinkSync(remux);
          } catch {
            /* ignore */
          }
        }
        cleanupEmptyDirTree(path.dirname(ep.file_path), paths.tv);
      }
    }
    if (
      series.folder_path &&
      isUnderDirectory(series.folder_path, paths.tv) &&
      path.resolve(series.folder_path).toLowerCase() !== path.resolve(paths.tv).toLowerCase() &&
      existsSync(series.folder_path)
    ) {
      try {
        rmSync(series.folder_path, { recursive: true, force: true });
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
  if (options.deleteFiles && episode.file_path && isUnderDirectory(episode.file_path, paths.tv)) {
    const dir = path.dirname(episode.file_path);
    if (existsSync(episode.file_path)) {
      unlinkSync(episode.file_path);
      deletedFiles = true;
    }
    const remux = episode.file_path.replace(/\.[^.]+$/, '.newflix.mp4');
    if (remux !== episode.file_path && existsSync(remux)) {
      try {
        unlinkSync(remux);
      } catch {
        /* ignore */
      }
    }
    cleanupEmptyDirTree(dir, paths.tv);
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
