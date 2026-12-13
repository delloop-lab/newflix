import { existsSync } from 'node:fs';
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

export class AutoLibraryService {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private libraryScanTicks = 0;
  private readonly paths: AppPaths;
  private readonly autoRoots: string[];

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

  private async scanDownloadFoldersIntoQueue(): Promise<void> {
    for (const root of this.autoRoots) {
      if (isLikelyRemotePath(root)) {
        if (!(await probePathReachable(root, 2500))) continue;
      } else if (!existsSync(root)) {
        continue;
      }
      for (const filePath of await this.listVideos(root)) {
        if (isLibraryPathExcluded(filePath)) continue;
        if (!(await this.isFileStable(filePath))) continue;
        if (this.isAlreadyInLibrary(filePath)) continue;
        const health = await verifyMediaFile(filePath);
        if (!health.ok) {
          // Leave pre-allocated / incomplete downloads untouched until they finish.
          if (health.code === 'incomplete') continue;
          this.enqueue(filePath, 'review', `Faulty download detected: ${health.reason}`);
          continue;
        }
        this.enqueue(filePath, 'pending', 'Discovered verified download during folder scan');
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
        else if (entry.isFile() && isVideoFile(full)) {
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
      // Skip brand-new files (< 45s) so we don't grab active downloads
      if (Date.now() - first.mtimeMs < 45_000) return false;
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
          `SELECT id FROM movies
           WHERE lower(title) = lower(?)
             AND (? IS NULL OR year = ?)`,
        )
        .get(movieParsed.title, movieParsed.year, movieParsed.year);
      return Boolean(row);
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
        `SELECT id, source_path FROM processing_queue
         WHERE status = 'pending'
         ORDER BY id ASC
         LIMIT 5`,
      )
      .all() as Array<{ id: number; source_path: string }>;

    for (const row of rows) {
      if (!this.shouldAutoProcess(row.source_path)) continue;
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

    const health = await verifyMediaFile(filePath);
    if (!health.ok) {
      if (health.code === 'incomplete') {
        // Still downloading / pre-allocated zeroes — keep pending and retry on future tick.
        db.prepare(
          `UPDATE processing_queue
           SET error_message = ?, updated_at = datetime('now')
           WHERE id = ?`,
        ).run(`Waiting for download to complete (${health.reason})`, queueId);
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
    const episodeParsed = parseEpisodeFilename(filePath);
    if (episodeParsed) {
      const result = await importEpisodeFromFile(this.paths, filePath, {
        copyIntoLibrary: true,
        moveSource: true,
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
      moveSource: true,
    });
    return {
      ok: result.ok,
      message: result.message,
      title: result.title,
      kind: 'movie',
    };
  }
}
