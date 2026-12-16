import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { parseMovieFilename, isVideoFile } from './filenameParse.js';
import {
  searchMoviesFlexible,
  pickBestMatch,
  getMovieDetails,
  downloadPoster,
  downloadBackdrop,
} from './tmdb.js';
import {
  copyMediaIntoLibrary,
  relocateMediaFile,
  replaceMediaFileWithLarger,
  safeFileName,
  isUnderDirectory,
  cleanupDownloadReleaseFolder,
} from './fileOrganize.js';
import { syncSubtitlesForMedia } from './subtitles.js';
import { verifyMediaFile } from './mediaHealth.js';
import { toSqliteUtc } from './freshness.js';
import { shouldUpgradeLibraryCopy } from './downloadImportGuards.js';
import { safeUnlink } from './deleteGuard.js';

export type ImportResult = {
  ok: boolean;
  movieId?: number;
  title?: string;
  year?: number | null;
  tmdbId?: number;
  posterPath?: string | null;
  backdropPath?: string | null;
  filePath: string;
  organisedPath?: string;
  message: string;
};

async function fileExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

function organisedMoviePath(
  moviesRoot: string,
  title: string,
  year: number | null,
  extension: string,
): string {
  const folderName = year ? `${safeFileName(title)} (${year})` : safeFileName(title);
  const fileName = `${folderName}${extension}`;
  return path.join(moviesRoot, folderName, fileName);
}

export async function importMovieFromFile(
  paths: AppPaths,
  filePath: string,
  options: { organiseIntoLibrary?: boolean; moveSource?: boolean; verifyMedia?: boolean } = {},
): Promise<ImportResult> {
  const organiseIntoLibrary = options.organiseIntoLibrary ?? false;
  const moveSource = options.moveSource ?? false;
  // Always verify downloads before moving/importing; skip heavy SMB ffprobe on existing library bulk scans.
  const shouldVerify = options.verifyMedia ?? (organiseIntoLibrary || moveSource);
  if (!(await fileExists(filePath))) {
    return { ok: false, filePath, message: 'File does not exist' };
  }
  if (!isVideoFile(filePath)) {
    return { ok: false, filePath, message: 'Not a supported video file' };
  }

  if (shouldVerify) {
    const health = await verifyMediaFile(filePath);
    if (!health.ok) {
      logActivity('warn', 'import', 'Rejected faulty or incomplete movie file', {
        filePath,
        code: health.code,
        reason: health.reason,
      });
      return { ok: false, filePath, message: health.reason };
    }
  }

  const parsed = parseMovieFilename(filePath);
  const { results: searchResults, matchedWithYear } = await searchMoviesFlexible(
    parsed.title,
    parsed.year,
  );
  const best = pickBestMatch(searchResults, parsed.title, parsed.year);

  if (!best) {
    logActivity('warn', 'import', 'No TMDB match found', { filePath, parsed });
    return {
      ok: false,
      filePath,
      title: parsed.title,
      year: parsed.year,
      message: `No TMDB match for "${parsed.title}"${parsed.year ? ` (${parsed.year})` : ''}`,
    };
  }

  if (parsed.year && !matchedWithYear) {
    logActivity('info', 'import', 'TMDB match found after dropping filename year filter', {
      filePath,
      parsedYear: parsed.year,
      tmdbId: best.id,
      tmdbTitle: best.title,
      tmdbYear: best.release_date?.slice(0, 4) ?? null,
    });
  }

  const details = await getMovieDetails(best.id);
  const year = details.release_date ? Number(details.release_date.slice(0, 4)) : parsed.year;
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

  let finalPath = filePath;
  let organisedPath: string | undefined;
  if (organiseIntoLibrary && !isUnderDirectory(filePath, paths.movies)) {
    const targetPath = organisedMoviePath(
      paths.movies,
      details.title,
      year,
      path.extname(filePath),
    );
    await mkdir(path.dirname(targetPath), { recursive: true });
    if (await fileExists(targetPath)) {
      const destSize = (await stat(targetPath)).size;
      const srcSize = (await stat(filePath)).size;
      if (
        shouldUpgradeLibraryCopy(srcSize, destSize) &&
        path.normalize(filePath).toLowerCase() !== path.normalize(targetPath).toLowerCase()
      ) {
        // Premature/smaller library copy — replace from finished download.
        // keepSource when not moving so qBit/external clients keep their path.
        finalPath = await replaceMediaFileWithLarger(filePath, targetPath, {
          keepSource: !moveSource,
        });
        logActivity('info', 'import', `Upgraded library file with larger finished download`, {
          title: details.title,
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
    organisedPath = finalPath;
  }

  const stats = await stat(finalPath);
  const db = getDb();
  const isNewDownload = organiseIntoLibrary || moveSource;
  const importSource = isNewDownload ? 'download' : 'catalog_scan';
  // Use current time for genuine new downloads; preserve real NAS file mtime for existing catalog scans.
  const dateAdded = isNewDownload ? toSqliteUtc(new Date()) : toSqliteUtc(new Date(stats.mtimeMs));

  const existingByPath = db
    .prepare('SELECT id, file_path, file_size FROM movies WHERE LOWER(file_path) = LOWER(?) OR LOWER(file_path) = LOWER(?)')
    .get(filePath, finalPath) as { id: number; file_path: string; file_size: number | null } | undefined;

  // Prevent duplicate movie cards when a second copy (or moved/renamed file) resolves to the same TMDB movie.
  const existingByTmdb =
    !existingByPath && details.id
      ? (db
          .prepare('SELECT id, file_path, file_size FROM movies WHERE tmdb_id = ? ORDER BY id ASC LIMIT 1')
          .get(details.id) as { id: number; file_path: string; file_size: number | null } | undefined)
      : undefined;

  if (existingByTmdb) {
    const prevExists = Boolean(existingByTmdb.file_path && (await fileExists(existingByTmdb.file_path)));
    const prevSize = Number(existingByTmdb.file_size) || 0;
    const isSamePath =
      path.normalize(existingByTmdb.file_path || '').toLowerCase() ===
      path.normalize(finalPath).toLowerCase();

    if (prevExists && !isSamePath) {
      // Record duplicate pair (without duplicating entries in `duplicates`)
      const alreadyLogged = db
        .prepare(
          `SELECT id FROM duplicates
           WHERE media_type = 'movie' AND resolved = 0
             AND ((LOWER(path_a) = LOWER(?) AND LOWER(path_b) = LOWER(?))
               OR (LOWER(path_a) = LOWER(?) AND LOWER(path_b) = LOWER(?)))
           LIMIT 1`,
        )
        .get(existingByTmdb.file_path, finalPath, finalPath, existingByTmdb.file_path);
      if (!alreadyLogged) {
        db.prepare(
          `INSERT INTO duplicates (media_type, title, path_a, path_b, reason)
           VALUES ('movie', ?, ?, ?, ?)`,
        ).run(
          details.title,
          existingByTmdb.file_path,
          finalPath,
          `Duplicate TMDB match (#${details.id}) — kept single movie card`,
        );
      }

      // If existing copy is already as large/better, keep it and skip inserting a duplicate row!
      if (!shouldUpgradeLibraryCopy(stats.size, prevSize)) {
        logActivity('info', 'import', `Skipped duplicate copy of "${details.title}" (kept existing library file)`, {
          movieId: existingByTmdb.id,
          tmdbId: details.id,
          keptPath: existingByTmdb.file_path,
          skippedPath: finalPath,
        });
        return {
          ok: true,
          movieId: existingByTmdb.id,
          title: details.title,
          year,
          tmdbId: details.id,
          posterPath: localPoster,
          backdropPath: localBackdrop,
          filePath: existingByTmdb.file_path,
          message: `"${details.title}" is already in the library (kept existing copy)`,
        };
      }
      // Otherwise fall through and upgrade existingByTmdb to the higher-quality (larger) copy!
      if (
        moveSource &&
        path.normalize(existingByTmdb.file_path).toLowerCase() !==
          path.normalize(finalPath).toLowerCase() &&
        prevExists
      ) {
        await safeUnlink(existingByTmdb.file_path).catch(() => {
          /* old path may be locked — DB will point at the new file anyway */
        });
      }
    }
  }

  const existing = existingByPath ?? existingByTmdb;

  const payload = {
    title: details.title,
    sort_title: details.title.replace(/^(The|A|An)\s+/i, ''),
    year,
    overview: details.overview ?? null,
    runtime_minutes: details.runtime ?? null,
    rating: details.vote_average ?? null,
    genres: genres || null,
    poster_path: localPoster,
    backdrop_path: localBackdrop,
    tmdb_id: details.id,
    collection_id: details.belongs_to_collection?.id ?? 0,
    collection_name: details.belongs_to_collection?.name ?? null,
    file_path: finalPath,
    file_size: stats.size,
    container: path.extname(finalPath).replace('.', '').toLowerCase(),
    date_added: dateAdded,
    import_source: importSource,
    identified: 1,
    notes: organiseIntoLibrary ? 'Auto-imported and organised via TMDB' : 'Imported via TMDB match',
  };

  let movieId: number;
  if (existing) {
    db.prepare(
      `UPDATE movies SET
        title = @title,
        sort_title = @sort_title,
        year = @year,
        overview = @overview,
        runtime_minutes = @runtime_minutes,
        rating = @rating,
        genres = @genres,
        poster_path = @poster_path,
        backdrop_path = @backdrop_path,
        tmdb_id = @tmdb_id,
        collection_id = @collection_id,
        collection_name = @collection_name,
        file_path = @file_path,
        file_size = @file_size,
        container = @container,
        identified = @identified,
        notes = @notes,
        date_modified = datetime('now')
       WHERE id = @id`,
    ).run({ ...payload, id: existing.id });
    movieId = existing.id;
  } else {
    const info = db
      .prepare(
        `INSERT INTO movies (
          title, sort_title, year, overview, runtime_minutes, rating, genres,
          poster_path, backdrop_path, tmdb_id, collection_id, collection_name,
          file_path, file_size, container,
          date_added, import_source, identified, notes
        ) VALUES (
          @title, @sort_title, @year, @overview, @runtime_minutes, @rating, @genres,
          @poster_path, @backdrop_path, @tmdb_id, @collection_id, @collection_name,
          @file_path, @file_size, @container,
          @date_added, @import_source, @identified, @notes
        )`,
      )
      .run(payload);
    movieId = Number(info.lastInsertRowid);
  }

  const subtitles = await syncSubtitlesForMedia(paths, {
    mediaType: 'movie',
    mediaId: movieId,
    videoPath: finalPath,
    alsoScanPaths: [filePath],
    title: details.title,
    year,
    tmdbId: details.id,
    // Keep imports fast and protect OpenSubtitles daily quota; embedded/API subs load on first play.
    localOnly: true,
  });

  if (moveSource && finalPath !== filePath) {
    cleanupDownloadReleaseFolder(filePath, paths.downloadWatchFolders);
  }

  logActivity('info', 'import', `Imported "${details.title}"`, {
    movieId,
    tmdbId: details.id,
    filePath: finalPath,
    organisedPath,
    poster: localPoster,
    backdrop: localBackdrop,
    subtitles: subtitles.length,
  });

  return {
    ok: true,
    movieId,
    title: details.title,
    year,
    tmdbId: details.id,
    posterPath: localPoster,
    backdropPath: localBackdrop,
    filePath: finalPath,
    organisedPath,
    message: `Imported "${details.title}"${year ? ` (${year})` : ''} from TMDB`,
  };
}
