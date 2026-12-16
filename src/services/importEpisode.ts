import { existsSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isVideoFile } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import {
  searchTvShows,
  pickBestTvMatch,
  getTvDetails,
  getTvEpisode,
  downloadTvPoster,
  downloadTvBackdrop,
  downloadTvStill,
} from './tmdbTv.js';
import {
  copyMediaIntoLibrary,
  relocateMediaFile,
  replaceMediaFileWithLarger,
  isUnderDirectory,
  cleanupDownloadReleaseFolder,
} from './fileOrganize.js';
import { syncSubtitlesForMedia } from './subtitles.js';
import { verifyMediaFile } from './mediaHealth.js';
import { toSqliteUtc } from './freshness.js';
import { shouldUpgradeLibraryCopy } from './downloadImportGuards.js';
import { safeUnlink } from './deleteGuard.js';

export type EpisodeImportResult = {
  ok: boolean;
  seriesId?: number;
  episodeId?: number;
  showTitle?: string;
  season?: number;
  episode?: number;
  episodeTitle?: string;
  organisedPath?: string;
  message: string;
  filePath: string;
};

function seasonFolderName(season: number): string {
  return `Season ${String(season).padStart(2, '0')}`;
}

function organisedEpisodePath(
  tvRoot: string,
  showTitle: string,
  season: number,
  episode: number,
  episodeTitle: string | null,
  extension: string,
): string {
  const showFolder = path.join(tvRoot, showTitle);
  const seasonFolder = path.join(showFolder, seasonFolderName(season));
  const epCode = `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
  const safeEpisodeTitle = (episodeTitle ?? '')
    .replace(/[<>:"/\\|?*]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const fileName = safeEpisodeTitle
    ? `${showTitle} - ${epCode} - ${safeEpisodeTitle}${extension}`
    : `${showTitle} - ${epCode}${extension}`;
  return path.join(seasonFolder, fileName);
}

export async function importEpisodeFromFile(
  paths: AppPaths,
  filePath: string,
  options: { copyIntoLibrary?: boolean; moveSource?: boolean; verifyMedia?: boolean } = {},
): Promise<EpisodeImportResult> {
  const copyIntoLibrary = options.copyIntoLibrary ?? true;
  const moveSource = options.moveSource ?? false;
  const shouldVerify = options.verifyMedia ?? (copyIntoLibrary || moveSource);

  // Library files live on the NAS — async stat so a slow share can't freeze the server.
  if (!(await stat(filePath).then(() => true, () => false))) {
    return { ok: false, filePath, message: 'File does not exist' };
  }
  if (!isVideoFile(filePath)) {
    return { ok: false, filePath, message: 'Not a supported video file' };
  }

  if (shouldVerify) {
    const health = await verifyMediaFile(filePath);
    if (!health.ok) {
      logActivity('warn', 'import', 'Rejected faulty or incomplete episode file', {
        filePath,
        code: health.code,
        reason: health.reason,
      });
      return { ok: false, filePath, message: health.reason };
    }
  }

  const parsed = parseEpisodeFilename(filePath);
  if (!parsed) {
    return { ok: false, filePath, message: 'Could not parse TV episode filename (need SxxExx)' };
  }

  const search = await searchTvShows(parsed.showTitle, parsed.year);
  const best = pickBestTvMatch(search, parsed.showTitle, parsed.year);
  if (!best) {
    logActivity('warn', 'import', 'No TMDB TV match', { filePath, parsed });
    return {
      ok: false,
      filePath,
      showTitle: parsed.showTitle,
      season: parsed.season,
      episode: parsed.episode,
      message: `No TMDB match for "${parsed.showTitle}"`,
    };
  }

  const details = await getTvDetails(best.id);
  const episodeDetails = await getTvEpisode(best.id, parsed.season, parsed.episode);
  const genres = (details.genres ?? []).map((g) => g.name).join(', ');
  const year = details.first_air_date ? Number(details.first_air_date.slice(0, 4)) : parsed.year;

  const posterStem = `tmdb-tv-${details.id}`;
  const cachedPoster = path.join(paths.artworkCache, `${posterStem}${path.extname(details.poster_path || '.jpg') || '.jpg'}`);
  let posterPath: string | null = null;
  if (details.poster_path) {
    posterPath = existsSync(cachedPoster)
      ? cachedPoster
      : await downloadTvPoster(details.poster_path, paths.artworkCache, posterStem);
  }

  const cachedBackdrop = path.join(paths.artworkCache, `${posterStem}-backdrop${path.extname(details.backdrop_path || '.jpg') || '.jpg'}`);
  let backdropPath: string | null = null;
  if (details.backdrop_path) {
    backdropPath = existsSync(cachedBackdrop)
      ? cachedBackdrop
      : await downloadTvBackdrop(details.backdrop_path, paths.artworkCache, posterStem);
  }

  const stillStem = `tmdb-tv-${details.id}-s${parsed.season}e${parsed.episode}`;
  const cachedStill = path.join(
    paths.artworkCache,
    `${stillStem}-still${path.extname(episodeDetails.still_path || '.jpg') || '.jpg'}`,
  );
  let stillPath: string | null = null;
  if (episodeDetails.still_path) {
    stillPath = existsSync(cachedStill)
      ? cachedStill
      : await downloadTvStill(episodeDetails.still_path, paths.artworkCache, stillStem);
  }

  const extension = path.extname(filePath);
  const targetPath = organisedEpisodePath(
    paths.tv,
    details.name,
    parsed.season,
    parsed.episode,
    episodeDetails.name || parsed.episodeTitle,
    extension,
  );

  let finalPath = filePath;
  if (copyIntoLibrary && !isUnderDirectory(filePath, paths.tv)) {
    await mkdir(path.dirname(targetPath), { recursive: true });
    if (await stat(targetPath).then(() => true, () => false)) {
      const destSize = (await stat(targetPath)).size;
      const srcSize = (await stat(filePath)).size;
      if (
        shouldUpgradeLibraryCopy(srcSize, destSize) &&
        path.normalize(filePath).toLowerCase() !== path.normalize(targetPath).toLowerCase()
      ) {
        finalPath = await replaceMediaFileWithLarger(filePath, targetPath, {
          keepSource: !moveSource,
        });
        logActivity('info', 'import', 'Upgraded episode file with larger finished download', {
          show: details.name,
          previousBytes: destSize,
          newBytes: srcSize,
          path: finalPath,
          keepSource: !moveSource,
        });
      } else {
        // Already organised — catalogue the existing file.
        finalPath = targetPath;
        if (
          moveSource &&
          path.normalize(filePath).toLowerCase() !== path.normalize(targetPath).toLowerCase()
        ) {
          await safeUnlink(filePath).catch(() => {
            /* leave download copy if locked */
          });
        }
      }
    } else if (moveSource) {
      finalPath = await relocateMediaFile(filePath, targetPath);
    } else {
      // External/qBit downloads: copy into library, never steal the client's file.
      finalPath = await copyMediaIntoLibrary(filePath, targetPath);
    }
  }

  const stats = await stat(finalPath);
  const db = getDb();

  let series = db.prepare('SELECT id FROM series WHERE tmdb_id = ?').get(details.id) as
    | { id: number }
    | undefined;

  if (!series) {
    const folderPath = path.join(paths.tv, details.name);
    const existingFolder = db.prepare('SELECT id FROM series WHERE folder_path = ?').get(folderPath) as
      | { id: number }
      | undefined;
    if (existingFolder) {
      series = existingFolder;
      db.prepare(
        `UPDATE series SET title = ?, sort_title = ?, year = ?, overview = ?, genres = ?, poster_path = ?, backdrop_path = ?, tmdb_id = ?, identified = 1 WHERE id = ?`,
      ).run(
        details.name,
        details.name.replace(/^(The|A|An)\s+/i, ''),
        year,
        details.overview ?? null,
        genres || null,
        posterPath,
        backdropPath,
        details.id,
        existingFolder.id,
      );
    } else {
      const info = db
        .prepare(
          `INSERT INTO series (title, sort_title, year, overview, genres, poster_path, backdrop_path, tmdb_id, folder_path, identified)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        )
        .run(
          details.name,
          details.name.replace(/^(The|A|An)\s+/i, ''),
          year,
          details.overview ?? null,
          genres || null,
          posterPath,
          backdropPath,
          details.id,
          folderPath,
        );
      series = { id: Number(info.lastInsertRowid) };
    }
  } else {
    if (posterPath) {
      db.prepare('UPDATE series SET poster_path = COALESCE(poster_path, ?) WHERE id = ?').run(
        posterPath,
        series.id,
      );
    }
    if (backdropPath) {
      db.prepare(
        `UPDATE series SET backdrop_path = ?
         WHERE id = ? AND (backdrop_path IS NULL OR backdrop_path LIKE '/%')`,
      ).run(backdropPath, series.id);
    }
  }

  const existingEpisode = db
    .prepare(
      `SELECT id FROM episodes WHERE series_id = ? AND season_number = ? AND episode_number = ? AND file_path = ?`,
    )
    .get(series.id, parsed.season, parsed.episode, finalPath) as { id: number } | undefined;

  let episodeId: number;
  if (existingEpisode) {
    db.prepare(
      `UPDATE episodes SET title = ?, overview = ?, runtime_minutes = ?, file_size = ?, still_path = COALESCE(?, still_path) WHERE id = ?`,
    ).run(
      episodeDetails.name,
      episodeDetails.overview ?? null,
      episodeDetails.runtime ?? null,
      stats.size,
      stillPath,
      existingEpisode.id,
    );
    episodeId = existingEpisode.id;
  } else {
    const byPath = db.prepare('SELECT id FROM episodes WHERE file_path = ?').get(finalPath) as
      | { id: number }
      | undefined;
    if (byPath) {
      if (stillPath) {
        db.prepare(`UPDATE episodes SET still_path = COALESCE(still_path, ?) WHERE id = ?`).run(
          stillPath,
          byPath.id,
        );
      }
      episodeId = byPath.id;
    } else {
      const isNewDownload = copyIntoLibrary || moveSource;
      const importSource = isNewDownload ? 'download' : 'catalog_scan';
      const dateAdded = isNewDownload ? toSqliteUtc(new Date()) : toSqliteUtc(new Date(stats.mtimeMs));
      const info = db
        .prepare(
          `INSERT INTO episodes (series_id, season_number, episode_number, title, overview, runtime_minutes, still_path, file_path, file_size, date_added, import_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          series.id,
          parsed.season,
          parsed.episode,
          episodeDetails.name,
          episodeDetails.overview ?? null,
          episodeDetails.runtime ?? null,
          stillPath,
          finalPath,
          stats.size,
          dateAdded,
          importSource,
        );
      episodeId = Number(info.lastInsertRowid);
    }
  }

  await syncSubtitlesForMedia(paths, {
    mediaType: 'episode',
    mediaId: episodeId,
    videoPath: finalPath,
    alsoScanPaths: [filePath],
    title: details.name,
    year,
    season: parsed.season,
    episode: parsed.episode,
    tmdbId: details.id,
    // Keep imports fast and protect OpenSubtitles daily quota; embedded/API subs load on first play.
    localOnly: true,
  });

  if (moveSource && finalPath !== filePath) {
    cleanupDownloadReleaseFolder(filePath, paths.downloadWatchFolders);
  }

  logActivity('info', 'import', `Imported TV episode ${details.name} S${parsed.season}E${parsed.episode}`, {
    seriesId: series.id,
    episodeId,
    finalPath,
  });

  return {
    ok: true,
    seriesId: series.id,
    episodeId,
    showTitle: details.name,
    season: parsed.season,
    episode: parsed.episode,
    episodeTitle: episodeDetails.name,
    organisedPath: finalPath,
    filePath,
    message: `Imported ${details.name} S${String(parsed.season).padStart(2, '0')}E${String(parsed.episode).padStart(2, '0')} — ${episodeDetails.name}`,
  };
}
