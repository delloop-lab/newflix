import { existsSync, statSync } from 'node:fs';
import { readdir as readdirAsync } from 'node:fs/promises';
import path from 'node:path';
import { getAllMovieFolders, type AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isVideoFile, parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { importMovieFromFile } from './importMovie.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { isUnderDirectory } from './fileOrganize.js';
import { getAllocatedBytes, isEffectivelyComplete } from './sparseFile.js';
import { scanLibraryFolders, isLibraryScanRunning } from './libraryScanner.js';
import { verifyMediaFile } from './mediaHealth.js';
import { isLibraryPathExcluded } from './libraryExclusions.js';
import { isLikelyRemotePath, probePathReachable } from './nasGuard.js';
import {
  hasIncompleteDownloadSuffix,
  minQuietAgeMs,
  shouldUpgradeLibraryCopy,
  verifyBackoffMs,
} from './downloadImportGuards.js';
import { isFileLockedByAnotherWriter } from './fileLock.js';
import { isFileActiveInTorlnk } from './torlnk.js';

export class AutoLibraryService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private libraryScanTicks = 0;
  private readonly paths: AppPaths;
  private readonly autoRoots: string[];
  /** Skip re-verify / re-enqueue until this time (path → epoch ms). */
  private readonly nextScanProbeAt = new Map<string, number>();

  constructor(paths: AppPaths) {
    this.paths = paths;
    const roots = new Set<string>();
    for (const folder of paths.downloadWatchFolders) {
      if (folder) roots.add(path.resolve(folder));
    }
    // Do not existsSync(mediaRoot/downloads) here — mediaRoot is often Z:\.
    const defaultDownloads = path.join(paths.mediaRoot, 'downloads');
    roots.add(path.resolve(defaultDownloads));
    this.autoRoots = [...roots];
  }

  start(): void {
    logActivity('info', 'auto', 'Automatic library organiser started', {
      roots: this.autoRoots,
    });
    // Delay the first NAS sweep so HTTP / Fire TV stay responsive right after boot.
    this.timer = setTimeout(() => {
      void this.tick();
      this.timer = setInterval(() => {
        void this.tick();
      }, 20_000);
    }, 15_000);
  }

  stop(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      clearInterval(this.timer);
    }
    this.timer = null;
  }

  /** Called by download monitor when a file looks finished. */
  async handleStableDownload(filePath: string): Promise<void> {
    if (!this.shouldAutoProcess(filePath)) {
      this.enqueue(filePath, 'review', 'Outside auto-import folders — needs manual review');
      return;
    }
    this.enqueue(filePath, 'pending', 'Stable download ready for automatic import');
    await this.processFile(filePath);
  }

  private shouldAutoProcess(filePath: string): boolean {
    if (!isVideoFile(filePath)) return false;
    if (hasIncompleteDownloadSuffix(filePath)) return false;
    for (const movieFolder of getAllMovieFolders(this.paths)) {
      if (isUnderDirectory(filePath, movieFolder)) return false;
    }
    if (isUnderDirectory(filePath, this.paths.tv)) return false;
    return this.autoRoots.some((root) => isUnderDirectory(filePath, root));
  }

  private async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.scanDownloadFoldersIntoQueue();
      await this.processPendingQueue();
      // Scan organised library folders once at boot, then every 30 minutes (90 × 20s ticks),
      // staying quiet in Activity unless new files were actually imported or failed.
      this.libraryScanTicks += 1;
      if (!isLibraryScanRunning() && (this.libraryScanTicks === 1 || this.libraryScanTicks % 90 === 0)) {
        await scanLibraryFolders(this.paths, { limit: 50, quietWhenEmpty: true });
      }
    } catch (error) {
      logActivity('error', 'auto', 'Automatic library tick failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.running = false;
    }
  }

  /**
   * Discover settled downloads. Does NOT ffprobe here — that lives in
   * processQueueItem / downloadMonitor so we do not hammer SMB every 20s.
   */
  private async scanDownloadFoldersIntoQueue(): Promise<void> {
    for (const root of this.autoRoots) {
      if (isLikelyRemotePath(root)) {
        if (!(await probePathReachable(root, 2500))) continue;
      } else if (!existsSync(root)) {
        continue;
      }
      for (const filePath of await this.listVideos(root)) {
        if (isLibraryPathExcluded(filePath)) continue;
        if (hasIncompleteDownloadSuffix(filePath)) continue;
        if (isFileActiveInTorlnk(filePath)) continue;
        const backoffUntil = this.nextScanProbeAt.get(filePath) || 0;
        if (Date.now() < backoffUntil) continue;
        if (!(await this.isFileStable(filePath))) continue;
        if (await isFileLockedByAnotherWriter(filePath)) {
          this.nextScanProbeAt.set(
            filePath,
            Date.now() + verifyBackoffMs(isLikelyRemotePath(filePath)),
          );
          continue;
        }
        if (this.isAlreadyInLibrary(filePath)) continue;
        this.enqueue(filePath, 'pending', 'Discovered settled download during folder scan');
      }
    }
  }

  private async listVideos(folder: string): Promise<string[]> {
    const found: string[] = [];
    let visited = 0;
    const walk = async (dir: string, depth: number) => {
      if (depth > 5) return;
      let entries;
      try {
        entries = await readdirAsync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full, depth + 1);
        else if (entry.isFile() && isVideoFile(full) && !hasIncompleteDownloadSuffix(full)) {
          found.push(full);
        }
        visited += 1;
        if (visited % 20 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    };
    await walk(folder, 0);
    return found;
  }

  private async isFileStable(filePath: string): Promise<boolean> {
    try {
      // Prefer async stat so SMB stalls hit the threadpool, not the HTTP loop.
      const { stat } = await import('node:fs/promises');
      const first = await stat(filePath);
      if (first.size <= 0) return false;
      // On NAS, allocated-bytes ≈ logical size always — do not treat that as "complete".
      // Require a long quiet mtime AND an unchanged size across a second sample.
      const remote = isLikelyRemotePath(filePath);
      if (Date.now() - first.mtimeMs < minQuietAgeMs(remote)) return false;
      if (remote) {
        await new Promise<void>((resolve) => setTimeout(resolve, 8_000));
        const second = await stat(filePath);
        if (second.size !== first.size || second.mtimeMs !== first.mtimeMs) return false;
        return true;
      }
      const allocated = await getAllocatedBytes(filePath, first.size);
      return isEffectivelyComplete(allocated, first.size);
    } catch {
      return false;
    }
  }

  private isAlreadyInLibrary(filePath: string): boolean {
    const db = getDb();
    const movie = db.prepare('SELECT id FROM movies WHERE file_path = ?').get(filePath);
    if (movie) return true;
    const episode = db.prepare('SELECT id FROM episodes WHERE file_path = ?').get(filePath);
    if (episode) return true;

    const parsedEpisode = parseEpisodeFilename(filePath);
    if (parsedEpisode) {
      const row = db
        .prepare(
          `SELECT e.id
           FROM episodes e
           JOIN series s ON s.id = e.series_id
           WHERE lower(s.title) = lower(?)
             AND e.season_number = ?
             AND e.episode_number = ?`,
        )
        .get(parsedEpisode.showTitle, parsedEpisode.season, parsedEpisode.episode);
      return Boolean(row);
    }

    const movieParsed = parseMovieFilename(filePath);
    if (movieParsed.title) {
      const row = db
        .prepare(
          `SELECT id, file_path, file_size FROM movies
           WHERE lower(title) = lower(?)
             AND (? IS NULL OR year = ?)`,
        )
        .get(movieParsed.title, movieParsed.year, movieParsed.year) as
        | { id: number; file_path: string; file_size: number | null }
        | undefined;
      if (!row) return false;
      // Allow re-import when the download is meaningfully larger than the library
      // copy (fixes premature imports that left a partial file in the catalogue).
      try {
        const incomingBytes = statSync(filePath).size;
        let libraryBytes = Number(row.file_size) || 0;
        if (libraryBytes <= 0 && row.file_path && existsSync(row.file_path)) {
          libraryBytes = statSync(row.file_path).size;
        }
        if (shouldUpgradeLibraryCopy(incomingBytes, libraryBytes)) return false;
      } catch {
        return true;
      }
      return true;
    }

    return false;
  }

  private enqueue(filePath: string, status: 'pending' | 'review', notes: string): void {
    const db = getDb();
    const existing = db
      .prepare(
        `SELECT id, status FROM processing_queue
         WHERE source_path = ? AND status IN ('pending', 'review', 'processing')`,
      )
      .get(filePath) as { id: number; status: string } | undefined;

    if (existing) return;

    const titleGuess = path.basename(filePath, path.extname(filePath));
    const episode = parseEpisodeFilename(filePath);
    db.prepare(
      `INSERT INTO processing_queue
        (source_path, status, media_guess, title_guess, requires_confirmation)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(
      filePath,
      status,
      episode ? 'episode' : 'movie',
      titleGuess,
      status === 'review' ? 1 : 0,
    );

    logActivity('info', 'queue', notes, { filePath, status, titleGuess });
  }

  private async processPendingQueue(): Promise<void> {
    const db = getDb();
    const rows = db
      .prepare(
        `SELECT id, source_path, error_message, updated_at FROM processing_queue
         WHERE status = 'pending'
         ORDER BY id ASC
         LIMIT 5`,
      )
      .all() as Array<{
      id: number;
      source_path: string;
      error_message: string | null;
      updated_at: string;
    }>;

    for (const row of rows) {
      if (!this.shouldAutoProcess(row.source_path)) continue;
      // Waiting rows: do not re-ffprobe every 20s (SMB thrash / EMFILE).
      if (row.error_message && /^Waiting/i.test(row.error_message)) {
        const remote = isLikelyRemotePath(row.source_path);
        const updatedMs = Date.parse(String(row.updated_at).replace(' ', 'T') + 'Z');
        if (Number.isFinite(updatedMs) && Date.now() - updatedMs < verifyBackoffMs(remote)) {
          continue;
        }
      }
      await this.processQueueItem(row.id, row.source_path);
    }
  }

  private async processQueueItem(queueId: number, filePath: string): Promise<void> {
    const db = getDb();
    if (!existsSync(filePath)) {
      db.prepare(
        `UPDATE processing_queue
         SET status = 'skipped', error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run('Source file no longer exists', queueId);
      return;
    }

    if (isFileActiveInTorlnk(filePath)) {
      db.prepare(
        `UPDATE processing_queue
         SET error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run('Waiting — torlnk job still active', queueId);
      return;
    }

    // qBittorrent still has the file open → never ffprobe / move / delete it.
    if (await isFileLockedByAnotherWriter(filePath)) {
      db.prepare(
        `UPDATE processing_queue
         SET error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run('Waiting — download client still has the file open (not finished)', queueId);
      this.nextScanProbeAt.set(
        filePath,
        Date.now() + verifyBackoffMs(isLikelyRemotePath(filePath)),
      );
      return;
    }

    // Re-check quiet window in case the file was enqueued too early.
    if (!(await this.isFileStable(filePath))) {
      db.prepare(
        `UPDATE processing_queue
         SET error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run('Waiting — download still settling (size/mtime not quiet long enough)', queueId);
      return;
    }

    const health = await verifyMediaFile(filePath);
    if (!health.ok) {
      if (health.code === 'incomplete') {
        // Still downloading / pre-allocated zeroes — keep pending and retry later.
        db.prepare(
          `UPDATE processing_queue
           SET error_message = ?, updated_at = datetime('now')
           WHERE id = ?`,
        ).run(`Waiting for download to complete (${health.reason})`, queueId);
        this.nextScanProbeAt.set(
          filePath,
          Date.now() + verifyBackoffMs(isLikelyRemotePath(filePath)),
        );
        return;
      }
      db.prepare(
        `UPDATE processing_queue
         SET status = 'review', error_message = ?, requires_confirmation = 1,
             updated_at = datetime('now')
         WHERE id = ?`,
      ).run(health.reason, queueId);
      logActivity('warn', 'auto', 'Blocked faulty download from entering library', {
        filePath,
        code: health.code,
        reason: health.reason,
      });
      return;
    }

    db.prepare(
      `UPDATE processing_queue
       SET status = 'processing', updated_at = datetime('now')
       WHERE id = ?`,
    ).run(queueId);

    try {
      const result = await this.processFile(filePath);
      if (result.ok) {
        db.prepare(
          `UPDATE processing_queue
           SET status = 'done', title_guess = ?, media_guess = ?, error_message = NULL,
               updated_at = datetime('now')
           WHERE id = ?`,
        ).run(result.title ?? path.basename(filePath), result.kind, queueId);
        this.nextScanProbeAt.delete(filePath);
      } else {
        db.prepare(
          `UPDATE processing_queue
           SET status = 'review', error_message = ?, requires_confirmation = 1,
               updated_at = datetime('now')
           WHERE id = ?`,
        ).run(result.message, queueId);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      db.prepare(
        `UPDATE processing_queue
         SET status = 'error', error_message = ?, updated_at = datetime('now')
         WHERE id = ?`,
      ).run(message, queueId);
      logActivity('error', 'auto', 'Failed processing download', { filePath, message });
    }
  }

  private async processFile(
    filePath: string,
  ): Promise<{ ok: boolean; message: string; title?: string; kind: string }> {
    if (isLibraryPathExcluded(filePath)) {
      return {
        ok: false,
        message: 'Skipped — this title was removed from the catalogue and is excluded from auto-import',
        kind: 'excluded',
      };
    }
    // Never move/rename out from under qBittorrent (or any client) — that causes
    // "Errored: The system cannot open the file". Copy into the library instead;
    // the torrent client keeps its own path until the user removes the torrent.
    const episodeParsed = parseEpisodeFilename(filePath);
    if (episodeParsed) {
      const result = await importEpisodeFromFile(this.paths, filePath, {
        copyIntoLibrary: true,
        moveSource: false,
      });
      return {
        ok: result.ok,
        message: result.message,
        title: result.showTitle
          ? `${result.showTitle} S${String(result.season).padStart(2, '0')}E${String(result.episode).padStart(2, '0')}`
          : undefined,
        kind: 'episode',
      };
    }

    const result = await importMovieFromFile(this.paths, filePath, {
      organiseIntoLibrary: true,
      moveSource: false,
    });
    return {
      ok: result.ok,
      message: result.message,
      title: result.title,
      kind: 'movie',
    };
  }
}
