import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb } from '../db/database.js';
import { getActiveDownloads } from './activeDownloads.js';
import { getDefaultProfileId } from './profiles.js';
import {
  ensureBrowserRemux,
  isBrowserPlayableCodecs,
  probeMediaFile,
  resolvePlayablePath,
} from './mediaCompat.js';

type MovieRow = {
  id: number;
  title: string;
  year: number | null;
  overview: string | null;
  genres: string | null;
  runtime_minutes: number | null;
  rating: number | null;
  poster_path: string | null;
  backdrop_path: string | null;
  date_added: string;
  watched: number;
  resume_position_seconds: number;
  watch_updated_at?: string | null;
  file_path: string;
  duration_seconds: number | null;
  container?: string | null;
};

type SeriesRow = {
  id: number;
  title: string;
  year: number | null;
  overview: string | null;
  genres: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  date_added: string;
  watched: number;
};

function effectiveProfileId(profileId?: number): number {
  return profileId && Number.isFinite(profileId) && profileId > 0
    ? profileId
    : getDefaultProfileId();
}

function artworkUrl(artworkPath: string | null | undefined): string | null {
  if (!artworkPath) return null;
  // Only serve locally cached artwork files, not raw TMDB paths like /abc.jpg
  if (artworkPath.startsWith('/') && !artworkPath.includes('\\') && artworkPath.split('/').length <= 2) {
    return null;
  }
  return `/artwork/${encodeURIComponent(path.basename(artworkPath))}`;
}

function isFresh(dateAdded: string | null | undefined, withinDays = 7): boolean {
  if (!dateAdded) return false;
  const added = Date.parse(dateAdded.replace(' ', 'T') + 'Z');
  if (Number.isNaN(added)) return false;
  return Date.now() - added <= withinDays * 24 * 60 * 60 * 1000;
}

/** Pure DB/extension check — ZERO filesystem or ffprobe calls (safe for 1,000+ NAS catalog lists). */
function fastContainer(filePath: string, container?: string | null): string {
  const fromDb = String(container || '').trim().toLowerCase();
  if (fromDb) return fromDb;
  return path.extname(filePath || '').replace('.', '').toLowerCase();
}

function fastBrowserPlayable(filePath: string, container?: string | null): boolean {
  const c = fastContainer(filePath, container);
  return c === 'mp4' || c === 'm4v' || c === 'webm';
}

function mediaContainer(filePath: string, container?: string | null): string {
  const playable = resolvePlayablePath(filePath);
  const fromDb = String(container || '').trim().toLowerCase();
  if (playable !== filePath) return path.extname(playable).replace('.', '').toLowerCase() || 'mp4';
  if (fromDb) return fromDb;
  return path.extname(filePath).replace('.', '').toLowerCase();
}

function browserPlayableFor(filePath: string, _container?: string | null): boolean {
  const playablePath = resolvePlayablePath(filePath);
  const probe = probeMediaFile(playablePath);
  if (probe.audioCodec || probe.videoCodec) return isBrowserPlayableCodecs(probe);
  return false;
}

function mapMovie(movie: MovieRow) {
  const container = fastContainer(movie.file_path, movie.container);
  return {
    id: movie.id,
    type: 'movie' as const,
    title: movie.title,
    year: movie.year,
    overview: movie.overview,
    genres: movie.genres,
    runtimeMinutes: movie.runtime_minutes,
    rating: movie.rating,
    posterUrl: artworkUrl(movie.poster_path),
    backdropUrl: artworkUrl(movie.backdrop_path),
    dateAdded: movie.date_added,
    watchUpdatedAt: movie.watch_updated_at ?? movie.date_added,
    watched: Boolean(movie.watched),
    resumePositionSeconds: movie.resume_position_seconds ?? 0,
    durationSeconds: movie.duration_seconds,
    container,
    browserPlayable: fastBrowserPlayable(movie.file_path, movie.container),
    playUrl: `/media/movie/${movie.id}`,
    isNew: isFresh(movie.date_added),
  };
}

function mapSeries(series: SeriesRow) {
  return {
    id: series.id,
    type: 'series' as const,
    title: series.title,
    year: series.year,
    overview: series.overview,
    genres: series.genres,
    posterUrl: artworkUrl(series.poster_path),
    backdropUrl: artworkUrl(series.backdrop_path),
    dateAdded: series.date_added,
    watched: Boolean(series.watched),
    isNew: isFresh(series.date_added),
  };
}

/** Stable daily rotation so Hero advances to a different eligible movie every calendar day. */
function pickDailyFeatured<T extends { id: number }>(items: T[]): T | null {
  if (!items.length) return null;
  const stable = [...items].sort((a, b) => a.id - b.id);
  const now = new Date();
  const dayNumber = Math.floor(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()) / 86_400_000);
  return stable[dayNumber % stable.length] ?? null;
}

export async function getTvHome(paths?: AppPaths, profileId?: number) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);

  const unwatchedMovies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         WHERE COALESCE(w.watched, 0) = 0
         ORDER BY datetime(m.date_added) DESC, m.id DESC`,
      )
      .all(pid) as MovieRow[]
  ).map(mapMovie);

  const continueMovies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.container,
                w.watched AS watched,
                w.resume_position_seconds AS resume_position_seconds,
                w.updated_at AS watch_updated_at
         FROM movies m
         JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         WHERE w.resume_position_seconds > 0 AND w.watched = 0
         ORDER BY datetime(w.updated_at) DESC
         LIMIT 20`,
      )
      .all(pid) as MovieRow[]
  ).map(mapMovie);

  const continueEpisodes = (
    db
      .prepare(
        `SELECT e.id AS episode_id, e.season_number, e.episode_number, e.title AS episode_title,
                e.overview AS episode_overview, e.runtime_minutes,
                w.watched AS watched, w.resume_position_seconds AS resume_position_seconds,
                w.updated_at AS watch_updated_at,
                e.file_path, e.date_added,
                s.id AS series_id, s.title AS series_title, s.year, s.genres,
                s.poster_path, s.backdrop_path
         FROM episodes e
         JOIN series s ON s.id = e.series_id
         JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'episode' AND w.media_id = e.id
         WHERE w.resume_position_seconds > 0 AND w.watched = 0
         ORDER BY datetime(w.updated_at) DESC
         LIMIT 20`,
      )
      .all(pid) as Array<{
        episode_id: number;
        season_number: number;
        episode_number: number;
        episode_title: string | null;
        episode_overview: string | null;
        runtime_minutes: number | null;
        watched: number;
        resume_position_seconds: number;
        watch_updated_at: string | null;
        file_path: string;
        date_added: string;
        series_id: number;
        series_title: string;
        year: number | null;
        genres: string | null;
        poster_path: string | null;
        backdrop_path: string | null;
      }>
  ).map((row) => {
    const container = fastContainer(row.file_path);
    const code = `S${String(row.season_number).padStart(2, '0')}E${String(row.episode_number).padStart(2, '0')}`;
    return {
      id: row.episode_id,
      type: 'episode' as const,
      seriesId: row.series_id,
      title: row.series_title,
      episodeTitle: row.episode_title,
      season: row.season_number,
      episode: row.episode_number,
      year: row.year,
      overview: row.episode_overview,
      genres: row.genres,
      runtimeMinutes: row.runtime_minutes,
      posterUrl: artworkUrl(row.poster_path),
      backdropUrl: artworkUrl(row.backdrop_path),
      dateAdded: row.date_added,
      watchUpdatedAt: row.watch_updated_at ?? row.date_added,
      watched: Boolean(row.watched),
      resumePositionSeconds: row.resume_position_seconds ?? 0,
      container,
      browserPlayable: container === 'mp4' || container === 'm4v' || container === 'webm',
      playUrl: `/media/episode/${row.episode_id}`,
      subtitle: `${code}${row.episode_title ? ` · ${row.episode_title}` : ''}`,
    };
  });

  const continueWatching = [...continueMovies, ...continueEpisodes]
    .sort((a, b) => {
      const aTime = Date.parse(String(a.watchUpdatedAt || a.dateAdded).replace(' ', 'T') + 'Z') || 0;
      const bTime = Date.parse(String(b.watchUpdatedAt || b.dateAdded).replace(' ', 'T') + 'Z') || 0;
      return bTime - aTime;
    })
    .slice(0, 20);

  const recentMovies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY datetime(m.date_added) DESC
         LIMIT 24`,
      )
      .all(pid) as MovieRow[]
  ).map(mapMovie);

  // Series ordered by newest episode arrival (falls back to series date_added)
  const recentSeries = (
    db
      .prepare(
        `SELECT s.id, s.title, s.year, s.overview, s.genres, s.poster_path, s.backdrop_path,
                COALESCE(
                  (SELECT e.date_added FROM episodes e
                   WHERE e.series_id = s.id
                   ORDER BY datetime(e.date_added) DESC LIMIT 1),
                  s.date_added
                ) AS date_added,
                s.watched
         FROM series s
         ORDER BY datetime(date_added) DESC
         LIMIT 24`,
      )
      .all() as SeriesRow[]
  ).map(mapSeries);

  const newReleases = [...recentMovies, ...recentSeries]
    .sort((a, b) => {
      const aTime = Date.parse(String(a.dateAdded).replace(' ', 'T') + 'Z') || 0;
      const bTime = Date.parse(String(b.dateAdded).replace(' ', 'T') + 'Z') || 0;
      return bTime - aTime;
    })
    .slice(0, 24)
    .map((item) => ({ ...item, isNew: isFresh(item.dateAdded, 7) }));

  const movies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY m.sort_title COLLATE NOCASE ASC, m.title COLLATE NOCASE ASC
         LIMIT 48`,
      )
      .all(pid) as MovieRow[]
  ).map(mapMovie);

  // Newest episode first so just-finished downloads land at the front of this row.
  const series = (
    db
      .prepare(
        `SELECT s.id, s.title, s.year, s.overview, s.genres, s.poster_path, s.backdrop_path,
                COALESCE(
                  (SELECT e.date_added FROM episodes e
                   WHERE e.series_id = s.id
                   ORDER BY datetime(e.date_added) DESC LIMIT 1),
                  s.date_added
                ) AS date_added,
                s.watched
         FROM series s
         ORDER BY datetime(date_added) DESC, s.sort_title COLLATE NOCASE ASC
         LIMIT 48`,
      )
      .all() as SeriesRow[]
  ).map(mapSeries);

  // Featured Hero: rotate daily across any NOT-YET-PLAYED movie downloaded in the last 14 days
  // (preferring titles with a wide backdrop, with graceful fallbacks if none match).
  const unplayedMovies = unwatchedMovies.filter((movie) => (movie.resumePositionSeconds ?? 0) <= 0);
  const recentUnplayedMovies = unplayedMovies.filter((movie) => isFresh(movie.dateAdded, 14));
  const recentUnplayedWithArt = recentUnplayedMovies.filter((movie) => movie.backdropUrl);
  const unplayedWithArt = unplayedMovies.filter((movie) => movie.backdropUrl);
  const unwatchedWithArt = unwatchedMovies.filter((movie) => movie.backdropUrl);
  const heroPool = recentUnplayedWithArt.length
    ? recentUnplayedWithArt
    : recentUnplayedMovies.length
      ? recentUnplayedMovies
      : unplayedWithArt.length
        ? unplayedWithArt
        : unplayedMovies.length
          ? unplayedMovies
          : unwatchedWithArt.length
            ? unwatchedWithArt
            : unwatchedMovies;
  const hero =
    pickDailyFeatured(heroPool) ??
    newReleases.find((item) => item.type === 'movie' && item.backdropUrl) ??
    newReleases[0] ??
    null;

  // Landscape "Your Next Watch": newest NOT-YET-PLAYED movies for this profile
  // (never duplicates Continue Watching in-progress items or today's featured Hero)
  const yourNextWatch = unplayedMovies
    .filter((movie) => !hero || movie.id !== hero.id)
    .slice(0, 16)
    .map((movie) => ({
      ...movie,
      isNew: isFresh(movie.dateAdded),
      cardStyle: 'landscape' as const,
    }));

  const downloading = paths ? await getActiveDownloads(paths) : [];

  return {
    profileId: pid,
    hero,
    downloading,
    rows: [
      {
        id: 'next',
        title: 'Your Next Watch',
        items: yourNextWatch,
        layout: 'landscape',
      },
      { id: 'continue', title: 'Continue Watching', items: continueWatching },
      { id: 'new', title: 'New Releases', items: newReleases, emphasis: true },
      { id: 'movies', title: 'Movies', items: movies },
      { id: 'series', title: 'Television Series', items: series },
      {
        id: 'downloading',
        title: 'Downloading',
        items: downloading,
        emphasis: true,
      },
    ].filter((row) => row.items.length > 0),
  };
}

export async function getTvMovies(
  sort: 'recent' | 'alpha' = 'alpha',
  paths?: AppPaths,
  profileId?: number,
) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const order =
    sort === 'recent'
      ? 'datetime(m.date_added) DESC'
      : 'm.sort_title COLLATE NOCASE ASC, m.title COLLATE NOCASE ASC';
  const movies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY ${order}`,
      )
      .all(pid) as MovieRow[]
  ).map(mapMovie);
  const downloading = paths
    ? (await getActiveDownloads(paths)).filter((item) => item.type === 'movie')
    : [];
  return { items: movies, downloading };
}

export function getTvMovie(id: number, profileId?: number) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const movie = db
    .prepare(
      `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
              m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
              m.tmdb_id, m.file_size, m.container,
              COALESCE(w.watched, 0) AS watched,
              COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
       FROM movies m
       LEFT JOIN profile_watch_state w
         ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
       WHERE m.id = ?`,
    )
    .get(pid, id) as
    | (MovieRow & { tmdb_id: number | null; file_size: number | null; container: string | null })
    | undefined;
  if (!movie) return null;
  const resolvedContainer = mediaContainer(movie.file_path, movie.container);
  return {
    ...mapMovie(movie),
    tmdbId: movie.tmdb_id ?? null,
    fileSize: movie.file_size ?? null,
    container: resolvedContainer || movie.container || null,
    browserPlayable: browserPlayableFor(movie.file_path, movie.container),
  };
}

export async function getTvSeriesList(paths?: AppPaths) {
  const db = getDb();
  const series = (
    db
      .prepare(
        `SELECT id, title, year, overview, genres, poster_path, backdrop_path, date_added, watched
         FROM series
         ORDER BY sort_title COLLATE NOCASE ASC, title COLLATE NOCASE ASC`,
      )
      .all() as SeriesRow[]
  ).map(mapSeries);
  const downloading = paths
    ? (await getActiveDownloads(paths)).filter((item) => item.type === 'series')
    : [];
  return { items: series, downloading };
}

export function getTvSeries(id: number, profileId?: number) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const series = db
    .prepare(
      `SELECT id, title, year, overview, genres, poster_path, backdrop_path, date_added, watched
       FROM series WHERE id = ?`,
    )
    .get(id) as SeriesRow | undefined;
  if (!series) return null;

  const episodes = db
    .prepare(
      `SELECT e.id, e.season_number, e.episode_number, e.title, e.overview, e.runtime_minutes,
              COALESCE(w.watched, 0) AS watched,
              COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds,
              e.file_path
       FROM episodes e
       LEFT JOIN profile_watch_state w
         ON w.profile_id = ? AND w.media_type = 'episode' AND w.media_id = e.id
       WHERE e.series_id = ?
       ORDER BY e.season_number ASC, e.episode_number ASC`,
    )
    .all(pid, id) as Array<Record<string, unknown>>;

  return {
    ...mapSeries(series),
    episodes: episodes.map((episode) => {
      const filePath = String(episode.file_path || '');
      const container = fastContainer(filePath);
      return {
        id: episode.id as number,
        season: episode.season_number as number,
        episode: episode.episode_number as number,
        title: episode.title as string | null,
        overview: episode.overview as string | null,
        runtimeMinutes: episode.runtime_minutes as number | null,
        watched: Boolean(episode.watched),
        resumePositionSeconds: (episode.resume_position_seconds as number) ?? 0,
        container,
        browserPlayable: fastBrowserPlayable(filePath),
        playUrl: `/media/episode/${episode.id}`,
      };
    }),
  };
}

export function searchTvCatalog(query: string, profileId?: number) {
  const q = `%${query.trim()}%`;
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const movies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         WHERE m.title LIKE ? OR m.genres LIKE ? OR m.overview LIKE ?
         ORDER BY m.title COLLATE NOCASE ASC
         LIMIT 40`,
      )
      .all(pid, q, q, q) as MovieRow[]
  ).map(mapMovie);

  const series = (
    db
      .prepare(
        `SELECT id, title, year, overview, genres, poster_path, backdrop_path, date_added, watched
         FROM series
         WHERE title LIKE ? OR genres LIKE ? OR overview LIKE ?
         ORDER BY title COLLATE NOCASE ASC
         LIMIT 40`,
      )
      .all(q, q, q) as SeriesRow[]
  ).map(mapSeries);

  return { query, items: [...movies, ...series] };
}

export function getMovieFilePath(id: number): string | null {
  const row = getDb().prepare('SELECT file_path FROM movies WHERE id = ?').get(id) as
    | { file_path: string }
    | undefined;
  if (!row?.file_path) return null;
  return resolvePlayablePath(row.file_path);
}

export function getEpisodeFilePath(id: number): string | null {
  const row = getDb().prepare('SELECT file_path FROM episodes WHERE id = ?').get(id) as
    | { file_path: string }
    | undefined;
  if (!row?.file_path) return null;
  return resolvePlayablePath(row.file_path);
}

/** Create/refresh a browser-friendly remux (AAC audio) for Chrome/Silk preview. */
export function prepareBrowserPlayback(filePath: string): string | null {
  return ensureBrowserRemux(filePath);
}

function normalizeProgress(
  positionSeconds: number,
  durationSeconds?: number,
): { position: number; watched: number } {
  const pos = Math.max(0, Number(positionSeconds) || 0);
  const dur = durationSeconds && durationSeconds > 0 ? durationSeconds : 0;
  // Near the end → treat as finished and clear resume so next play starts at 0.
  const nearEnd = dur > 0 && (pos / dur >= 0.9 || dur - pos <= 45);
  if (nearEnd) return { position: 0, watched: 1 };
  return { position: pos, watched: 0 };
}

function upsertWatchProgress(
  profileId: number,
  mediaType: 'movie' | 'episode',
  mediaId: number,
  positionSeconds: number,
  durationSeconds?: number,
) {
  const { position, watched } = normalizeProgress(positionSeconds, durationSeconds);
  getDb()
    .prepare(
      `INSERT INTO profile_watch_state (profile_id, media_type, media_id, watched, resume_position_seconds, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(profile_id, media_type, media_id) DO UPDATE SET
         resume_position_seconds = excluded.resume_position_seconds,
         watched = CASE WHEN excluded.watched = 1 THEN 1 ELSE profile_watch_state.watched END,
         updated_at = datetime('now')`,
    )
    .run(profileId, mediaType, mediaId, watched, position);
}

function upsertWatchedFlag(
  profileId: number,
  mediaType: 'movie' | 'episode',
  mediaId: number,
  watched: boolean,
) {
  const flag = watched ? 1 : 0;
  getDb()
    .prepare(
      `INSERT INTO profile_watch_state (profile_id, media_type, media_id, watched, resume_position_seconds, updated_at)
       VALUES (?, ?, ?, ?, 0, datetime('now'))
       ON CONFLICT(profile_id, media_type, media_id) DO UPDATE SET
         watched = excluded.watched,
         resume_position_seconds = CASE WHEN excluded.watched = 1 THEN 0 ELSE profile_watch_state.resume_position_seconds END,
         updated_at = datetime('now')`,
    )
    .run(profileId, mediaType, mediaId, flag);
}

export function updateMovieProgress(
  id: number,
  positionSeconds: number,
  durationSeconds?: number,
  profileId?: number,
) {
  upsertWatchProgress(effectiveProfileId(profileId), 'movie', id, positionSeconds, durationSeconds);
}

export function updateEpisodeProgress(
  id: number,
  positionSeconds: number,
  durationSeconds?: number,
  profileId?: number,
) {
  upsertWatchProgress(effectiveProfileId(profileId), 'episode', id, positionSeconds, durationSeconds);
}

export function setMovieWatched(id: number, watched: boolean, profileId?: number) {
  upsertWatchedFlag(effectiveProfileId(profileId), 'movie', id, watched);
}

export function setEpisodeWatched(id: number, watched: boolean, profileId?: number) {
  upsertWatchedFlag(effectiveProfileId(profileId), 'episode', id, watched);
}

export function getEpisode(id: number, profileId?: number) {
  const pid = effectiveProfileId(profileId);
  const row = getDb()
    .prepare(
      `SELECT e.id, e.series_id, e.season_number, e.episode_number, e.title, e.overview, e.runtime_minutes,
              COALESCE(w.watched, 0) AS watched,
              COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds,
              e.file_path
       FROM episodes e
       LEFT JOIN profile_watch_state w
         ON w.profile_id = ? AND w.media_type = 'episode' AND w.media_id = e.id
       WHERE e.id = ?`,
    )
    .get(pid, id) as
    | {
        id: number;
        series_id: number;
        season_number: number;
        episode_number: number;
        title: string | null;
        overview: string | null;
        runtime_minutes: number | null;
        watched: number;
        resume_position_seconds: number;
        file_path: string;
      }
    | undefined;
  if (!row) return null;
  const container = mediaContainer(row.file_path);
  return {
    id: row.id,
    seriesId: row.series_id,
    season: row.season_number,
    episode: row.episode_number,
    title: row.title,
    overview: row.overview,
    runtimeMinutes: row.runtime_minutes,
    watched: Boolean(row.watched),
    resumePositionSeconds: row.resume_position_seconds ?? 0,
    container,
    browserPlayable: browserPlayableFor(row.file_path),
    playUrl: `/media/episode/${row.id}`,
  };
}
