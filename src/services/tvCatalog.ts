import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb } from '../db/database.js';
import { getCachedActiveDownloads } from './activeDownloads.js';
import { getDefaultProfileId } from './profiles.js';
import {
  getCachedStreamProbe,
  isBrowserPlayableCodecs,
  resolvePlayablePath,
} from './mediaCompat.js';
import {
  NEW_RELEASES_LIMIT,
  getConfiguredNewWindowDays,
  isInArchiveFolder,
  isItemNew,
  isWithinDays,
  parseSqliteDateMs,
} from './freshness.js';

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
  import_source?: string | null;
  collection_id?: number | null;
  collection_name?: string | null;
};

export type UserRatingValue = 'okay' | 'good' | 'great';

function getUserRating(
  profileId: number,
  mediaType: 'movie' | 'series' | 'episode',
  mediaId: number,
): UserRatingValue | null {
  const row = getDb()
    .prepare(
      `SELECT rating FROM profile_ratings WHERE profile_id = ? AND media_type = ? AND media_id = ?`,
    )
    .get(profileId, mediaType, mediaId) as { rating: string } | undefined;
  if (row?.rating === 'okay' || row?.rating === 'good' || row?.rating === 'great') {
    return row.rating;
  }
  return null;
}

export function setMediaRating(
  mediaType: 'movie' | 'series' | 'episode',
  mediaId: number,
  rating: UserRatingValue | null,
  profileId?: number,
): { rating: UserRatingValue | null } {
  const pid = effectiveProfileId(profileId);
  const db = getDb();
  if (!rating) {
    db.prepare(
      `DELETE FROM profile_ratings WHERE profile_id = ? AND media_type = ? AND media_id = ?`,
    ).run(pid, mediaType, mediaId);
    return { rating: null };
  }
  db.prepare(
    `INSERT INTO profile_ratings (profile_id, media_type, media_id, rating, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(profile_id, media_type, media_id) DO UPDATE SET
       rating = excluded.rating,
       updated_at = datetime('now')`,
  ).run(pid, mediaType, mediaId, rating);
  return { rating };
}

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
  tmdb_id?: number | null;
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

/** Pure DB/extension check — ZERO filesystem or ffprobe calls (safe for 1,000+ NAS catalog lists). */
function fastContainer(filePath: string, container?: string | null): string {
  const fromDb = String(container || '').trim().toLowerCase();
  if (fromDb) return fromDb;
  return path.extname(filePath || '').replace('.', '').toLowerCase();
}

/** Fill a rail from latest additions + latest release years, then sort newest → oldest. */
function mergeReleaseRail<
  T extends { id: number; year?: number | null; dateAdded?: string },
>(byAdded: T[], byReleased: T[], limit: number): T[] {
  if (limit <= 0) return [];
  const out: T[] = [];
  const seen = new Set<number>();
  const half = Math.ceil(limit / 2);

  for (const item of byAdded) {
    if (out.length >= half) break;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  for (const item of byReleased) {
    if (out.length >= limit) break;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  for (const item of byAdded) {
    if (out.length >= limit) break;
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }

  // Always present newest year/month first. Year is the release year; dateAdded
  // supplies month ordering when the year matches (or when year is missing).
  return out.sort((a, b) => {
    const yearA = Number(a.year) || 0;
    const yearB = Number(b.year) || 0;
    if (yearB !== yearA) return yearB - yearA;
    return (parseSqliteDateMs(b.dateAdded) || 0) - (parseSqliteDateMs(a.dateAdded) || 0);
  });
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

/** Uses the cached ffprobe result; the first request falls back to the container guess. */
function browserPlayableFor(filePath: string, container?: string | null): boolean {
  const playablePath = resolvePlayablePath(filePath);
  const probe = getCachedStreamProbe(playablePath);
  if (probe && (probe.audioCodec || probe.videoCodec)) return isBrowserPlayableCodecs(probe);
  return fastBrowserPlayable(playablePath, playablePath === filePath ? container : null);
}

function mapMovie(movie: MovieRow, paths?: AppPaths) {
  const container = fastContainer(movie.file_path, movie.container);
  const watched = Boolean(movie.watched);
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
    watched,
    resumePositionSeconds: movie.resume_position_seconds ?? 0,
    durationSeconds: movie.duration_seconds,
    container,
    browserPlayable: fastBrowserPlayable(movie.file_path, movie.container),
    playUrl: `/media/movie/${movie.id}`,
    collectionId: movie.collection_id && movie.collection_id > 0 ? movie.collection_id : null,
    collectionName: movie.collection_id && movie.collection_id > 0 ? movie.collection_name ?? null : null,
    isNew: isItemNew({
      dateAdded: movie.date_added,
      watched,
      importSource: movie.import_source,
      filePath: movie.file_path,
      paths,
    }),
    isArchive: isInArchiveFolder(movie.file_path, paths),
  };
}

function mapSeries(series: SeriesRow) {
  const watched = Boolean(series.watched);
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
    watched,
    isNew: isItemNew({
      dateAdded: series.date_added,
      watched,
    }),
  };
}

export async function getTvHome(paths?: AppPaths, profileId?: number) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);

  const continueMovies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.container, m.import_source,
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
  ).map((m) => mapMovie(m, paths));

  const continueEpisodes = (
    db
      .prepare(
        `SELECT e.id AS episode_id, e.season_number, e.episode_number, e.title AS episode_title,
                e.overview AS episode_overview, e.runtime_minutes, e.still_path,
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
        still_path: string | null;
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
    const runtimeMinutes = row.runtime_minutes;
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
      runtimeMinutes,
      durationSeconds: runtimeMinutes && runtimeMinutes > 0 ? runtimeMinutes * 60 : null,
      stillUrl: artworkUrl(row.still_path),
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
      cardStyle: 'landscape' as const,
    };
  });

  // Also surface "Up Next" episodes for series where this profile finished an episode
  // and has a subsequent unwatched episode (when no episode is already mid-resume for that show).
  const activeSeriesIds = new Set(continueEpisodes.map((ep) => ep.seriesId));
  const recentlyWatchedSeries = db
    .prepare(
      `SELECT e.series_id, MAX(datetime(w.updated_at)) AS last_watched_at
       FROM profile_watch_state w
       JOIN episodes e ON e.id = w.media_id
       WHERE w.profile_id = ? AND w.media_type = 'episode' AND w.watched = 1
       GROUP BY e.series_id
       ORDER BY last_watched_at DESC
       LIMIT 20`,
    )
    .all(pid) as Array<{ series_id: number; last_watched_at: string }>;

  const upNextEpisodes: typeof continueEpisodes = [];
  for (const entry of recentlyWatchedSeries) {
    if (activeSeriesIds.has(entry.series_id)) continue;
    const nextRow = db
      .prepare(
        `SELECT e.id AS episode_id, e.season_number, e.episode_number, e.title AS episode_title,
                e.overview AS episode_overview, e.runtime_minutes, e.still_path,
                0 AS watched, 0 AS resume_position_seconds,
                e.file_path, e.date_added,
                s.id AS series_id, s.title AS series_title, s.year, s.genres,
                s.poster_path, s.backdrop_path
         FROM episodes e
         JOIN series s ON s.id = e.series_id
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'episode' AND w.media_id = e.id
         WHERE e.series_id = ? AND COALESCE(w.watched, 0) = 0
         ORDER BY e.season_number ASC, e.episode_number ASC
         LIMIT 1`,
      )
      .get(pid, entry.series_id) as
      | {
          episode_id: number;
          season_number: number;
          episode_number: number;
          episode_title: string | null;
          episode_overview: string | null;
          runtime_minutes: number | null;
          still_path: string | null;
          watched: number;
          resume_position_seconds: number;
          file_path: string;
          date_added: string;
          series_id: number;
          series_title: string;
          year: number | null;
          genres: string | null;
          poster_path: string | null;
          backdrop_path: string | null;
        }
      | undefined;
    if (!nextRow) continue;
    const container = fastContainer(nextRow.file_path);
    const code = `S${String(nextRow.season_number).padStart(2, '0')}E${String(nextRow.episode_number).padStart(2, '0')}`;
    const runtimeMinutes = nextRow.runtime_minutes;
    upNextEpisodes.push({
      id: nextRow.episode_id,
      type: 'episode' as const,
      seriesId: nextRow.series_id,
      title: nextRow.series_title,
      episodeTitle: nextRow.episode_title,
      season: nextRow.season_number,
      episode: nextRow.episode_number,
      year: nextRow.year,
      overview: nextRow.episode_overview,
      genres: nextRow.genres,
      runtimeMinutes,
      durationSeconds: runtimeMinutes && runtimeMinutes > 0 ? runtimeMinutes * 60 : null,
      stillUrl: artworkUrl(nextRow.still_path),
      posterUrl: artworkUrl(nextRow.poster_path),
      backdropUrl: artworkUrl(nextRow.backdrop_path),
      dateAdded: nextRow.date_added,
      watchUpdatedAt: entry.last_watched_at || nextRow.date_added,
      watched: false,
      resumePositionSeconds: 0,
      container,
      browserPlayable: container === 'mp4' || container === 'm4v' || container === 'webm',
      playUrl: `/media/episode/${nextRow.episode_id}`,
      subtitle: `Up Next · ${code}${nextRow.episode_title ? ` · ${nextRow.episode_title}` : ''}`,
      cardStyle: 'landscape' as const,
    });
  }

  const continueWatching = [...continueMovies, ...continueEpisodes, ...upNextEpisodes]
    .sort((a, b) => {
      const aTime = Date.parse(String(a.watchUpdatedAt || a.dateAdded).replace(' ', 'T') + 'Z') || 0;
      const bTime = Date.parse(String(b.watchUpdatedAt || b.dateAdded).replace(' ', 'T') + 'Z') || 0;
      return bTime - aTime;
    })
    .slice(0, 15)
    .map((item) => ({ ...item, cardStyle: 'landscape' as const }));

  // New Movie Releases: fill one rail from latest library additions AND newest release years.
  const moviesByAdded = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY datetime(m.date_added) DESC, m.id DESC
         LIMIT 36`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, paths));
  const moviesByReleased = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         WHERE m.year IS NOT NULL
         ORDER BY m.year DESC, datetime(m.date_added) DESC, m.id DESC
         LIMIT 36`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, paths));
  const newMovieReleases = mergeReleaseRail(moviesByAdded, moviesByReleased, NEW_RELEASES_LIMIT);

  // New TV Releases: only shows that actually gained a new episode recently.
  // Sorted newest release year → oldest, then by when that episode arrived.
  const tvNewWindowDays = getConfiguredNewWindowDays();
  const seriesWithNewEpisode = (
    db
      .prepare(
        `SELECT s.id, s.title, s.year, s.overview, s.genres, s.poster_path, s.backdrop_path,
                (
                  SELECT e.date_added FROM episodes e
                  WHERE e.series_id = s.id
                  ORDER BY datetime(e.date_added) DESC LIMIT 1
                ) AS date_added,
                s.watched
         FROM series s
         WHERE EXISTS (
           SELECT 1 FROM episodes e WHERE e.series_id = s.id
         )
         ORDER BY COALESCE(s.year, 0) DESC, datetime(date_added) DESC
         LIMIT 60`,
      )
      .all() as SeriesRow[]
  )
    .map(mapSeries)
    .filter((series) => isWithinDays(series.dateAdded, tvNewWindowDays))
    .slice(0, NEW_RELEASES_LIMIT);
  const newTvReleases = seriesWithNewEpisode;

  // Combined pool still used for hero fallbacks / New page helpers.
  const newReleases = [...newMovieReleases, ...newTvReleases].sort(
    (a, b) => (parseSqliteDateMs(b.dateAdded) || 0) - (parseSqliteDateMs(a.dateAdded) || 0),
  );

  const totalMovieCount = (
    db.prepare('SELECT COUNT(*) AS c FROM movies').get() as { c: number }
  ).c;

  const movies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY datetime(m.date_added) DESC, m.sort_title COLLATE NOCASE ASC
         LIMIT 16`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, paths));

  // Top Rated Movies rail (for libraries with >= 12 movies, surfaces classics cleanly without NEW noise)
  const topRatedMovies =
    totalMovieCount >= 12
      ? (
          db
            .prepare(
              `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                      m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                      COALESCE(w.watched, 0) AS watched,
                      COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
               FROM movies m
               LEFT JOIN profile_watch_state w
                 ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
               WHERE m.rating IS NOT NULL AND m.rating >= 6.8
               ORDER BY m.rating DESC, m.year DESC
               LIMIT 16`,
            )
            .all(pid) as MovieRow[]
        ).map((m) => mapMovie(m, paths))
      : [];

  // Mood rail: "Under 100 Minutes" (unwatched quick weeknight watches)
  const shortUnwatched = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         WHERE COALESCE(w.watched, 0) = 0
           AND m.runtime_minutes IS NOT NULL
           AND m.runtime_minutes > 40
           AND m.runtime_minutes <= 100
         ORDER BY COALESCE(m.rating, 0) DESC, datetime(m.date_added) DESC
         LIMIT 15`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, paths));
  const under100Minutes = shortUnwatched.length >= 4 ? shortUnwatched : [];

  // Mood rail: "From the Vault" (older acclaimed unwatched gems, rotated daily for 1,000-movie catalogs)
  const vaultCutoffYear = new Date().getFullYear() - 8;
  const vaultCandidates =
    totalMovieCount >= 20
      ? (
          db
            .prepare(
              `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                      m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                      COALESCE(w.watched, 0) AS watched,
                      COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
               FROM movies m
               LEFT JOIN profile_watch_state w
                 ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
               WHERE COALESCE(w.watched, 0) = 0
                 AND m.year IS NOT NULL
                 AND m.year <= ?
               ORDER BY COALESCE(m.rating, 0) DESC, m.year ASC
               LIMIT 45`,
            )
            .all(pid, vaultCutoffYear) as MovieRow[]
        ).map((m) => mapMovie(m, paths))
      : [];
  const daySeed = Math.floor(
    Date.UTC(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) / 86_400_000,
  );
  const fromTheVault =
    vaultCandidates.length >= 4
      ? (() => {
          const start = (daySeed * 7) % vaultCandidates.length;
          const rotated = [
            ...vaultCandidates.slice(start),
            ...vaultCandidates.slice(0, start),
          ];
          return rotated.slice(0, 15);
        })()
      : [];

  // Dynamic Genre Spotlight rails for large libraries (>= 40 movies): daily-rotated pair of top genres
  const genreSpotlightRows: Array<{ id: string; title: string; items: ReturnType<typeof mapMovie>[] }> = [];
  if (totalMovieCount >= 40) {
    const genreCounts = new Map<string, number>();
    const rawGenres = db
      .prepare(`SELECT genres FROM movies WHERE genres IS NOT NULL AND genres != ''`)
      .all() as Array<{ genres: string }>;
    for (const row of rawGenres) {
      for (const g of row.genres.split(',')) {
        const clean = g.trim();
        if (clean) genreCounts.set(clean, (genreCounts.get(clean) ?? 0) + 1);
      }
    }
    const topGenres = [...genreCounts.entries()]
      .filter(([, count]) => count >= 8)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([name]) => name);

    if (topGenres.length) {
      const chosen: string[] = [];
      for (let i = 0; i < Math.min(2, topGenres.length); i += 1) {
        chosen.push(topGenres[(daySeed * 2 + i) % topGenres.length]);
      }
      for (const genreName of chosen) {
        const genreItems = (
          db
            .prepare(
              `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                      m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                      COALESCE(w.watched, 0) AS watched,
                      COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
               FROM movies m
               LEFT JOIN profile_watch_state w
                 ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
               WHERE m.genres LIKE ?
               ORDER BY COALESCE(m.rating, 0) DESC, datetime(m.date_added) DESC
               LIMIT 15`,
            )
            .all(pid, `%${genreName}%`) as MovieRow[]
        ).map((m) => mapMovie(m, paths));
        if (genreItems.length) {
          genreSpotlightRows.push({
            id: `genre-${genreName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            title: `${genreName} Movies`,
            items: genreItems,
          });
        }
      }
    }
  }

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
         LIMIT 16`,
      )
      .all() as SeriesRow[]
  ).map(mapSeries);

  // Featured Hero: always the most recently downloaded movie from this calendar year.
  // Prefer a backdrop; fall back to any year if nothing from this year is in the library yet.
  const currentYear = new Date().getFullYear();
  const moviesByDownload = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY datetime(m.date_added) DESC, m.id DESC
         LIMIT 80`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, paths));
  const thisYearDownloads = moviesByDownload.filter((movie) => Number(movie.year) === currentYear);
  const pickHeroMovie = (pool: typeof moviesByDownload) =>
    pool.find((movie) => movie.backdropUrl) ?? pool[0] ?? null;

  /** Up to 10 Home hero titles — prefer this-year downloads with backdrops, then fill. */
  const buildHeroCarousel = (limit = 10): typeof moviesByDownload => {
    const seen = new Set<number>();
    const out: typeof moviesByDownload = [];
    const pushPool = (pool: typeof moviesByDownload) => {
      const ranked = [
        ...pool.filter((m) => m.backdropUrl),
        ...pool.filter((m) => !m.backdropUrl),
      ];
      for (const movie of ranked) {
        if (out.length >= limit) break;
        if (seen.has(movie.id)) continue;
        seen.add(movie.id);
        out.push(movie);
      }
    };
    pushPool(thisYearDownloads);
    pushPool(moviesByDownload);
    if (out.length < limit) pushPool(movies);
    return out;
  };

  const heroes = buildHeroCarousel(10);
  const hero =
    heroes[0] ??
    pickHeroMovie(thisYearDownloads) ??
    pickHeroMovie(moviesByDownload) ??
    newReleases.find((item) => item.type === 'movie' && item.backdropUrl) ??
    movies.find((item) => item.backdropUrl) ??
    movies[0] ??
    null;

  // Cache-only: never walk download NAS folders on the Fire TV home request path.
  const downloading = paths ? getCachedActiveDownloads() : [];
  const watchlist = getWatchlistItems(pid, paths);

  // Mark hero carousel membership for My List toggles on Home.
  const watchlistKeys = new Set(watchlist.map((item) => `${item.type}:${item.id}`));
  for (const item of heroes) {
    (item as { inWatchlist?: boolean }).inWatchlist = watchlistKeys.has(`${item.type}:${item.id}`);
  }
  if (hero) {
    (hero as { inWatchlist?: boolean }).inWatchlist = watchlistKeys.has(`${hero.type}:${hero.id}`);
  }

  return {
    profileId: pid,
    hero,
    heroes,
    downloading,
    rows: [
      {
        id: 'continue',
        title: 'Continue Watching',
        items: continueWatching,
        layout: 'landscape',
      },
      {
        id: 'new-movies',
        title: 'New Movie Releases',
        items: newMovieReleases,
        emphasis: true,
      },
      {
        id: 'new-tv',
        title: 'New TV Releases',
        items: newTvReleases,
        emphasis: true,
      },
      {
        id: 'watchlist',
        title: 'My List',
        items: watchlist,
      },
      { id: 'vault', title: 'From the Vault', items: fromTheVault },
      { id: 'under-100', title: 'Under 100 Minutes', items: under100Minutes },
      { id: 'top-rated', title: 'Top Rated', items: topRatedMovies },
      { id: 'movies', title: totalMovieCount >= 40 ? 'Recently Added Movies' : 'Movies', items: movies },
      { id: 'series', title: 'Television Series', items: series },
      ...genreSpotlightRows,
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
  sort: 'recent' | 'alpha' | 'rating' = 'alpha',
  paths?: AppPaths,
  profileId?: number,
) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const order =
    sort === 'recent'
      ? 'datetime(m.date_added) DESC, m.id DESC'
      : sort === 'rating'
        ? 'COALESCE(m.rating, 0) DESC, m.title COLLATE NOCASE ASC'
        : 'm.sort_title COLLATE NOCASE ASC, m.title COLLATE NOCASE ASC';
  const movies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
         ORDER BY ${order}`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, paths));
  const downloading = paths
    ? getCachedActiveDownloads().filter((item) => item.type === 'movie')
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
              m.tmdb_id, m.file_size, m.container, m.collection_id, m.collection_name,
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

  let collection: {
    id: number;
    name: string;
    items: Array<ReturnType<typeof mapMovie>>;
  } | null = null;
  let nextInCollection: ReturnType<typeof mapMovie> | null = null;

  if (movie.collection_id && movie.collection_id > 0) {
    const colRows = (
      db
        .prepare(
          `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                  m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
                  m.import_source, m.collection_id, m.collection_name,
                  COALESCE(w.watched, 0) AS watched,
                  COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
           FROM movies m
           LEFT JOIN profile_watch_state w
             ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
           WHERE m.collection_id = ?
           ORDER BY COALESCE(m.year, 9999) ASC, m.sort_title COLLATE NOCASE ASC`,
        )
        .all(pid, movie.collection_id) as MovieRow[]
    ).map((m) => mapMovie(m));

    if (colRows.length > 1) {
      collection = {
        id: movie.collection_id,
        name: movie.collection_name || 'Collection',
        items: colRows,
      };
      const curIdx = colRows.findIndex((m) => m.id === movie.id);
      if (curIdx >= 0 && curIdx + 1 < colRows.length) {
        nextInCollection = colRows[curIdx + 1];
      }
    }
  }

  return {
    ...mapMovie(movie),
    tmdbId: movie.tmdb_id ?? null,
    fileSize: movie.file_size ?? null,
    container: resolvedContainer || movie.container || null,
    browserPlayable: browserPlayableFor(movie.file_path, movie.container),
    userRating: getUserRating(pid, 'movie', movie.id),
    inWatchlist: isOnWatchlist(pid, 'movie', movie.id),
    collection,
    nextInCollection,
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
    ? getCachedActiveDownloads().filter((item) => item.type === 'series')
    : [];
  return { items: series, downloading };
}

export function getTvSeries(id: number, profileId?: number) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const series = db
    .prepare(
      `SELECT id, title, year, overview, genres, poster_path, backdrop_path, date_added, watched, tmdb_id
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
    tmdbId: series.tmdb_id ?? null,
    userRating: getUserRating(pid, 'series', series.id),
    inWatchlist: isOnWatchlist(pid, 'series', series.id),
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

function matchesDecade(year: number | null | undefined, decade: string): boolean {
  if (!decade || decade === 'all') return true;
  if (!year || !Number.isFinite(year)) return false;
  if (decade === 'classic') return year < 1990;
  const start = Number(decade.replace(/s$/i, ''));
  if (!Number.isFinite(start)) return true;
  return year >= start && year < start + 10;
}

export type TvSearchOptions = {
  type?: 'all' | 'movie' | 'series';
  genre?: string;
  decade?: string;
  paths?: AppPaths;
};

export function searchTvCatalog(
  query: string,
  profileId?: number,
  options: TvSearchOptions = {},
) {
  const rawQuery = query.trim();
  const qLower = rawQuery.toLowerCase();
  const type = options.type === 'movie' || options.type === 'series' ? options.type : 'all';
  const genreFilter = (options.genre || '').trim().toLowerCase();
  const decadeFilter = (options.decade || '').trim().toLowerCase();
  const hasFilters = Boolean(rawQuery || (genreFilter && genreFilter !== 'all') || (decadeFilter && decadeFilter !== 'all') || type !== 'all');

  const db = getDb();
  const pid = effectiveProfileId(profileId);

  const allMovieRows = db
    .prepare(
      `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
              m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds,
              m.import_source, m.collection_id, m.collection_name,
              COALESCE(w.watched, 0) AS watched,
              COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
       FROM movies m
       LEFT JOIN profile_watch_state w
         ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id`,
    )
    .all(pid) as MovieRow[];

  const allSeriesRows = db
    .prepare(
      `SELECT id, title, year, overview, genres, poster_path, backdrop_path, date_added, watched
       FROM series`,
    )
    .all() as SeriesRow[];

  // Build genre counts & available decades across the whole catalog for instant discovery chips
  const genreCounts = new Map<string, number>();
  const decadeCounts = new Map<string, number>();
  const tally = (genresStr: string | null, year: number | null) => {
    if (genresStr) {
      for (const g of genresStr.split(',')) {
        const clean = g.trim();
        if (clean) genreCounts.set(clean, (genreCounts.get(clean) ?? 0) + 1);
      }
    }
    if (year && Number.isFinite(year)) {
      const label = year < 1990 ? 'classic' : `${Math.floor(year / 10) * 10}s`;
      decadeCounts.set(label, (decadeCounts.get(label) ?? 0) + 1);
    }
  };
  for (const m of allMovieRows) tally(m.genres, m.year);
  for (const s of allSeriesRows) tally(s.genres, s.year);

  const genres = [...genreCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 16)
    .map(([name, count]) => ({ name, count }));

  const decadeOrder = ['2020s', '2010s', '2000s', '1990s', 'classic'];
  const decades = decadeOrder.filter((d) => (decadeCounts.get(d) ?? 0) > 0);

  const rankItem = (
    title: string,
    year: number | null,
    genresStr: string | null,
    overview: string | null,
    collectionName?: string | null,
  ): { rank: number; viaCollection: boolean } => {
    if (!qLower) return { rank: 1, viaCollection: false };
    const t = title.toLowerCase();
    const c = (collectionName || '').toLowerCase();
    const g = (genresStr || '').toLowerCase();
    const o = (overview || '').toLowerCase();
    const y = year != null ? String(year) : '';
    const colMatches = Boolean(c && (c.includes(qLower) || (qLower.length >= 3 && c.split(/[\s:–—-]+/).some((w) => w.startsWith(qLower)))));
    if (t === qLower) return { rank: 0, viaCollection: colMatches };
    if (t.startsWith(qLower)) return { rank: 1, viaCollection: colMatches };
    if (colMatches) return { rank: 1.5, viaCollection: true };
    // Word-boundary prefix match (e.g. "advocate" matches "The Devil's Advocate")
    if (t.split(/[\s:–—-]+/).some((word) => word.startsWith(qLower))) return { rank: 2, viaCollection: false };
    if (t.includes(qLower)) return { rank: 3, viaCollection: false };
    if (y === qLower || y.startsWith(qLower)) return { rank: 4, viaCollection: false };
    if (g.includes(qLower)) return { rank: 5, viaCollection: false };
    if (o.includes(qLower)) return { rank: 6, viaCollection: false };
    return { rank: -1, viaCollection: false };
  };

  const passesFacets = (genresStr: string | null, year: number | null): boolean => {
    if (genreFilter && genreFilter !== 'all') {
      const list = (genresStr || '').toLowerCase().split(',').map((s) => s.trim());
      if (!list.includes(genreFilter)) return false;
    }
    if (decadeFilter && decadeFilter !== 'all' && !matchesDecade(year, decadeFilter)) {
      return false;
    }
    return true;
  };

  type MappedItem = ReturnType<typeof mapMovie> | ReturnType<typeof mapSeries>;
  const scored: Array<{
    rank: number;
    rating: number;
    year: number;
    title: string;
    viaCollection: boolean;
    collectionName: string | null;
    item: MappedItem;
  }> = [];
  const collectionHits = new Map<string, number>();

  if (hasFilters) {
    if (type === 'all' || type === 'movie') {
      for (const m of allMovieRows) {
        if (!passesFacets(m.genres, m.year)) continue;
        const { rank, viaCollection } = rankItem(m.title, m.year, m.genres, m.overview, m.collection_name);
        if (rank < 0) continue;
        if (viaCollection && m.collection_name) {
          collectionHits.set(m.collection_name, (collectionHits.get(m.collection_name) ?? 0) + 1);
        }
        scored.push({
          rank,
          rating: m.rating ?? 0,
          year: m.year ?? 9999,
          title: m.title,
          viaCollection,
          collectionName: m.collection_name ?? null,
          item: mapMovie(m, options.paths),
        });
      }
    }
    if (type === 'all' || type === 'series') {
      for (const s of allSeriesRows) {
        if (!passesFacets(s.genres, s.year)) continue;
        const { rank } = rankItem(s.title, s.year, s.genres, s.overview);
        if (rank < 0) continue;
        scored.push({
          rank,
          rating: 7.2,
          year: s.year ?? 9999,
          title: s.title,
          viaCollection: false,
          collectionName: null,
          item: mapSeries(s),
        });
      }
    }
    // If multiple items match a franchise/collection (e.g. "James Bond" or "Godfather"),
    // sort collection entries chronologically by year ASC so Part I -> Part II -> Part III line up!
    const hasCollectionGroup = [...collectionHits.values()].some((count) => count >= 2);
    scored.sort((a, b) => {
      if (hasCollectionGroup && a.viaCollection && b.viaCollection) {
        if (a.collectionName && b.collectionName && a.collectionName !== b.collectionName) {
          return a.collectionName.localeCompare(b.collectionName);
        }
        return a.year - b.year || a.title.localeCompare(b.title);
      }
      return a.rank - b.rank || b.rating - a.rating || a.title.localeCompare(b.title);
    });
  }

  const matchedCollections = [...collectionHits.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([name, count]) => ({ name, count }));

  const totalMatches = scored.length;
  const items = scored.slice(0, 80).map((entry) => entry.item);

  // Suggestions for empty search state OR zero-match fallback (mix of fresh arrivals + top-rated picks)
  let suggestions: MappedItem[] = [];
  if (!hasFilters || items.length === 0) {
    const mappedMovies = allMovieRows.map((m) => mapMovie(m, options.paths));
    const mappedSeries = allSeriesRows.map(mapSeries);
    const pool = [...mappedMovies, ...mappedSeries].sort((a, b) => {
      const aNew = a.isNew ? 1 : 0;
      const bNew = b.isNew ? 1 : 0;
      if (aNew !== bNew) return bNew - aNew;
      const aRating = 'rating' in a && typeof a.rating === 'number' ? a.rating : 7;
      const bRating = 'rating' in b && typeof b.rating === 'number' ? b.rating : 7;
      return bRating - aRating || (parseSqliteDateMs(b.dateAdded) || 0) - (parseSqliteDateMs(a.dateAdded) || 0);
    });
    suggestions = pool.slice(0, 24);
  }

  return {
    query: rawQuery,
    type,
    genre: options.genre || 'all',
    decade: options.decade || 'all',
    totalMatches,
    totalLibrary: {
      movies: allMovieRows.length,
      series: allSeriesRows.length,
    },
    genres,
    decades,
    matchedCollections,
    items,
    suggestions,
  };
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

export type WatchlistMediaType = 'movie' | 'series';

export function isOnWatchlist(
  profileId: number | undefined,
  mediaType: WatchlistMediaType,
  mediaId: number,
): boolean {
  const pid = effectiveProfileId(profileId);
  const row = getDb()
    .prepare(
      `SELECT 1 AS ok FROM profile_watchlist
       WHERE profile_id = ? AND media_type = ? AND media_id = ?`,
    )
    .get(pid, mediaType, mediaId) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

export function setWatchlist(
  mediaType: WatchlistMediaType,
  mediaId: number,
  onList: boolean,
  profileId?: number,
): { ok: true; inWatchlist: boolean } {
  const pid = effectiveProfileId(profileId);
  const id = Number(mediaId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error('Invalid media id');
  }
  if (mediaType !== 'movie' && mediaType !== 'series') {
    throw new Error('Invalid media type');
  }
  const db = getDb();
  if (onList) {
    const exists =
      mediaType === 'movie'
        ? db.prepare(`SELECT 1 AS ok FROM movies WHERE id = ?`).get(id)
        : db.prepare(`SELECT 1 AS ok FROM series WHERE id = ?`).get(id);
    if (!exists) throw new Error('Title not found');
    db.prepare(
      `INSERT INTO profile_watchlist (profile_id, media_type, media_id, created_at)
       VALUES (?, ?, ?, datetime('now'))
       ON CONFLICT(profile_id, media_type, media_id) DO NOTHING`,
    ).run(pid, mediaType, id);
  } else {
    db.prepare(
      `DELETE FROM profile_watchlist
       WHERE profile_id = ? AND media_type = ? AND media_id = ?`,
    ).run(pid, mediaType, id);
  }
  return { ok: true, inWatchlist: onList };
}

/** Newest-added My List titles for the Home rail (movies + series). */
export function getWatchlistItems(profileId?: number, paths?: AppPaths) {
  const pid = effectiveProfileId(profileId);
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT media_type, media_id, created_at
       FROM profile_watchlist
       WHERE profile_id = ?
       ORDER BY datetime(created_at) DESC
       LIMIT 40`,
    )
    .all(pid) as Array<{ media_type: string; media_id: number; created_at: string }>;

  const items: Array<ReturnType<typeof mapMovie> | ReturnType<typeof mapSeries>> = [];
  for (const row of rows) {
    if (row.media_type === 'movie') {
      const movie = db
        .prepare(
          `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                  m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                  COALESCE(w.watched, 0) AS watched,
                  COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
           FROM movies m
           LEFT JOIN profile_watch_state w
             ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id
           WHERE m.id = ?`,
        )
        .get(pid, row.media_id) as MovieRow | undefined;
      if (movie) {
        const mapped = mapMovie(movie, paths) as ReturnType<typeof mapMovie> & { inWatchlist?: boolean };
        mapped.inWatchlist = true;
        items.push(mapped);
      }
    } else if (row.media_type === 'series') {
      const series = db
        .prepare(
          `SELECT id, title, year, overview, genres, poster_path, backdrop_path, date_added, watched
           FROM series WHERE id = ?`,
        )
        .get(row.media_id) as SeriesRow | undefined;
      if (series) {
        const mapped = mapSeries(series) as ReturnType<typeof mapSeries> & { inWatchlist?: boolean };
        mapped.inWatchlist = true;
        items.push(mapped);
      }
    }
  }
  return items;
}

export function getEpisode(id: number, profileId?: number) {
  const pid = effectiveProfileId(profileId);
  const db = getDb();
  const row = db
    .prepare(
      `SELECT e.id, e.series_id, e.season_number, e.episode_number, e.title, e.overview, e.runtime_minutes,
              COALESCE(w.watched, 0) AS watched,
              COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds,
              e.file_path,
              s.title AS series_title,
              s.backdrop_path AS series_backdrop_path,
              s.poster_path AS series_poster_path
       FROM episodes e
       JOIN series s ON s.id = e.series_id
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
        series_title: string;
        series_backdrop_path: string | null;
        series_poster_path: string | null;
      }
    | undefined;
  if (!row) return null;

  const nextRow = db
    .prepare(
      `SELECT e.id, e.season_number, e.episode_number, e.title, e.overview, e.runtime_minutes,
              COALESCE(w.watched, 0) AS watched,
              COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds,
              e.file_path
       FROM episodes e
       LEFT JOIN profile_watch_state w
         ON w.profile_id = ? AND w.media_type = 'episode' AND w.media_id = e.id
       WHERE e.series_id = ?
         AND (e.season_number > ? OR (e.season_number = ? AND e.episode_number > ?))
       ORDER BY e.season_number ASC, e.episode_number ASC
       LIMIT 1`,
    )
    .get(pid, row.series_id, row.season_number, row.season_number, row.episode_number) as
    | {
        id: number;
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

  const container = mediaContainer(row.file_path);
  return {
    id: row.id,
    seriesId: row.series_id,
    seriesTitle: row.series_title,
    backdropUrl: artworkUrl(row.series_backdrop_path),
    posterUrl: artworkUrl(row.series_poster_path),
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
    userRating: getUserRating(pid, 'episode', row.id),
    nextEpisode: nextRow
      ? {
          id: nextRow.id,
          seriesId: row.series_id,
          seriesTitle: row.series_title,
          season: nextRow.season_number,
          episode: nextRow.episode_number,
          title: nextRow.title,
          overview: nextRow.overview,
          runtimeMinutes: nextRow.runtime_minutes,
          watched: Boolean(nextRow.watched),
          resumePositionSeconds: nextRow.resume_position_seconds ?? 0,
          container: fastContainer(nextRow.file_path),
          browserPlayable: fastBrowserPlayable(nextRow.file_path),
          playUrl: `/media/episode/${nextRow.id}`,
        }
      : null,
  };
}

export type PickForMeOptions = {
  count?: number;
  maxRuntime?: number;
  minRating?: number;
  genre?: string;
  decade?: string;
  excludeIds?: number[];
  paths?: AppPaths;
};

/**
 * Surface 1–6 random unwatched movies so users with 1,000+ titles can beat choice paralysis.
 * Falls back gracefully to including watched titles only if no unwatched matches exist.
 */
export function getPickForMe(profileId?: number, options: PickForMeOptions = {}) {
  const db = getDb();
  const pid = effectiveProfileId(profileId);
  const count = Math.max(1, Math.min(6, Math.round(options.count ?? 3)));
  const genre = (options.genre || '').trim().toLowerCase();
  const decade = (options.decade || '').trim().toLowerCase();
  const maxRuntime = Number(options.maxRuntime) > 0 ? Number(options.maxRuntime) : 0;
  const minRating = Number(options.minRating) > 0 ? Number(options.minRating) : 0;
  const excludeSet = new Set((options.excludeIds || []).filter((n) => Number.isFinite(n) && n > 0));

  const allMovies = (
    db
      .prepare(
        `SELECT m.id, m.title, m.year, m.overview, m.genres, m.runtime_minutes, m.rating,
                m.poster_path, m.backdrop_path, m.date_added, m.file_path, m.duration_seconds, m.import_source,
                COALESCE(w.watched, 0) AS watched,
                COALESCE(w.resume_position_seconds, 0) AS resume_position_seconds
         FROM movies m
         LEFT JOIN profile_watch_state w
           ON w.profile_id = ? AND w.media_type = 'movie' AND w.media_id = m.id`,
      )
      .all(pid) as MovieRow[]
  ).map((m) => mapMovie(m, options.paths));

  const unwatchedAll = allMovies.filter((m) => !m.watched);

  const matchesFilters = (m: ReturnType<typeof mapMovie>) => {
    if (maxRuntime > 0 && (!m.runtimeMinutes || m.runtimeMinutes > maxRuntime)) return false;
    if (minRating > 0 && (!m.rating || m.rating < minRating)) return false;
    if (genre && genre !== 'all') {
      const genres = (m.genres || '')
        .split(',')
        .map((g) => g.trim().toLowerCase());
      if (!genres.includes(genre)) return false;
    }
    if (decade && decade !== 'all' && !matchesDecade(m.year, decade)) return false;
    return true;
  };

  let pool = unwatchedAll.filter(matchesFilters);
  let usedFallback = false;
  if (!pool.length) {
    pool = allMovies.filter(matchesFilters);
    usedFallback = true;
  }

  // Prefer fresh picks not in excludeIds when enough candidates exist
  const freshPool = pool.filter((m) => !excludeSet.has(m.id));
  const working = freshPool.length >= count ? [...freshPool] : [...pool];

  // Fisher-Yates shuffle
  for (let i = working.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [working[i], working[j]] = [working[j], working[i]];
  }

  return {
    items: working.slice(0, count),
    poolSize: pool.length,
    unwatchedTotal: unwatchedAll.length,
    totalMovies: allMovies.length,
    usedFallback,
  };
}
