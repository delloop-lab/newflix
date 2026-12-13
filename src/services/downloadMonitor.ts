import { watch, type FSWatcher } from 'chokidar';
import { statSync, existsSync } from 'node:fs';
import { readdir as readdirAsync, stat as statAsync } from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { getAllocatedBytes, isEffectivelyComplete } from './sparseFile.js';
import { verifyMediaFile } from './mediaHealth.js';
import { isFileActiveInTorlnk } from './torlnk.js';
import { isIgnoredSidecarOrExtra } from './filenameParse.js';
import { isLikelyRemotePath, probePathReachable } from './nasGuard.js';

const VIDEO_EXTENSIONS = new Set([
  '.mkv',
  '.mp4',
  '.avi',
  '.m4v',
  '.mov',
  '.wmv',
  '.ts',
  '.m2ts',
]);

const PARTIAL_HINTS = ['.part', '.!ut', '.crdownload', '.tmp', '.bc!', '.download'];

type TrackedFile = {
  path: string;
  lastSize: number;
  lastAllocated: number;
  stableChecks: number;
};

type StableHandler = (filePath: string, size: number) => void | Promise<void>;

export class DownloadMonitor {
  private watcher: FSWatcher | null = null;
  private tracked = new Map<string, TrackedFile>();
  private probing = new Set<string>();
  private lastWarnReason = new Map<string, string>();
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;
  private watchFolders: string[] = [];
  private readonly paths: AppPaths;
  private readonly onStable: StableHandler | null;

  constructor(paths: AppPaths, onStable?: StableHandler) {
    this.paths = paths;
    this.onStable = onStable ?? null;
  }

  start(): void {
    // Do not filter with existsSync — that freezes Node when Z:\ is wedged.
    // Caller should only invoke start() after a killable NAS probe succeeds.
    const folders = this.paths.downloadWatchFolders.filter(Boolean);
    this.watchFolders = folders;
    if (folders.length === 0) {
      logActivity('warn', 'downloads', 'No download watch folders exist yet');
      return;
    }

    // Use polling so Windows mapped SMB/NAS drives (e.g. Z:\downloads) never trigger
    // native fs.watch UNKNOWN (-4094) errors under Node 24 / chokidar.
    this.watcher = watch(folders, {
      persistent: true,
      ignoreInitial: true,
      usePolling: true,
      interval: 8000,
      binaryInterval: 8000,
      awaitWriteFinish: {
        stabilityThreshold: 8000,
        pollInterval: 2000,
      },
      depth: 4,
    });

    this.watcher.on('add', (filePath) => {
      void this.onMaybeVideo(filePath, 'add');
    });
    this.watcher.on('change', (filePath) => {
      void this.onMaybeVideo(filePath, 'change');
    });
    this.watcher.on('unlink', (filePath) => this.onRemoved(filePath));
    this.watcher.on('error', (error: unknown) => {
      logActivity('warn', 'downloads', 'Download folder watcher error (continuing with periodic scan)', {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    this.timer = setInterval(() => {
      this.tickCount += 1;
      if (this.tickCount % 3 === 0 && this.watchFolders.length) {
        void this.seedExistingVideos(this.watchFolders);
      }
      void this.checkStability();
    }, 15_000);
    // Delay first NAS walk so the HTTP server can accept health/TV requests immediately.
    setTimeout(() => {
      void this.seedExistingVideos(folders);
    }, 20_000);
    logActivity('info', 'downloads', 'Download monitor started', { folders, polling: true });
  }

  /** Track videos already present so stability/import still works after restart. */
  private async seedExistingVideos(folders: string[]): Promise<void> {
    let visited = 0;
    const walk = async (dir: string, depth: number) => {
      if (depth > 4) return;
      if (isLikelyRemotePath(dir)) {
        if (!(await probePathReachable(dir, 2000))) return;
      } else if (!existsSync(dir)) {
        return;
      }
      let entries;
      try {
        entries = await readdirAsync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full, depth + 1);
        } else if (entry.isFile()) {
          await this.onMaybeVideo(full, 'add');
        }
        visited += 1;
        if (visited % 20 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
    };
    for (const folder of folders) await walk(folder, 0);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    void this.watcher?.close();
    this.watcher = null;
  }

  private isVideoCandidate(filePath: string): boolean {
    const lower = filePath.toLowerCase();
    if (PARTIAL_HINTS.some((hint) => lower.endsWith(hint) || lower.includes(hint))) {
      return false;
    }
    if (isIgnoredSidecarOrExtra(filePath)) return false;
    return VIDEO_EXTENSIONS.has(path.extname(lower));
  }

  private async onMaybeVideo(filePath: string, eventType: 'add' | 'change'): Promise<void> {
    if (!this.isVideoCandidate(filePath)) return;

    let size = 0;
    try {
      size = isLikelyRemotePath(filePath)
        ? (await statAsync(filePath)).size
        : statSync(filePath).size;
    } catch {
      return;
    }

    const allocated = await getAllocatedBytes(filePath, size);
    const existing = this.tracked.get(filePath);
    if (!existing) {
      this.tracked.set(filePath, {
        path: filePath,
        lastSize: size,
        lastAllocated: allocated,
        stableChecks: 0,
      });
      this.recordEvent(filePath, eventType, false, allocated, 'Detected potential media file');
      return;
    }

    if (existing.lastSize !== size || existing.lastAllocated !== allocated) {
      existing.lastSize = size;
      existing.lastAllocated = allocated;
      existing.stableChecks = 0;
      this.recordEvent(filePath, eventType, false, allocated, 'Download still writing data');
    }
  }

  private onRemoved(filePath: string): void {
    this.probing.delete(filePath);
    this.lastWarnReason.delete(filePath);
    if (this.tracked.delete(filePath)) {
      this.recordEvent(filePath, 'unlink', false, null, 'File disappeared from watch folder');
    }
  }

  private async checkStability(): Promise<void> {
    for (const tracked of this.tracked.values()) {
      let size = 0;
      try {
        size = isLikelyRemotePath(tracked.path)
          ? (await statAsync(tracked.path)).size
          : existsSync(tracked.path)
            ? statSync(tracked.path).size
            : 0;
        if (!size && !isLikelyRemotePath(tracked.path) && !existsSync(tracked.path)) {
          this.tracked.delete(tracked.path);
          continue;
        }
      } catch {
        this.tracked.delete(tracked.path);
        continue;
      }
      const allocated = await getAllocatedBytes(tracked.path, size);

      if (isFileActiveInTorlnk(tracked.path)) {
        tracked.stableChecks = 0;
        continue;
      }

      if (size === tracked.lastSize && allocated === tracked.lastAllocated && size > 0) {
        tracked.stableChecks += 1;
      } else {
        tracked.lastSize = size;
        tracked.lastAllocated = allocated;
        tracked.stableChecks = 0;
        continue;
      }

      // Sparse torrents keep a fixed logical size while still downloading.
      // Only import when allocated data is ~complete, stable for ~30s, AND passes
      // media header/ffprobe validation (rejects pre-allocated zero-filled files).
      if (
        tracked.stableChecks >= 3 &&
        isEffectivelyComplete(allocated, size) &&
        !this.probing.has(tracked.path)
      ) {
        this.probing.add(tracked.path);
        const filePath = tracked.path;
        void verifyMediaFile(filePath)
          .then((health) => {
            this.probing.delete(filePath);
            if (!this.tracked.has(filePath)) return;
            if (!health.ok) {
              tracked.stableChecks = 0;
              if (this.lastWarnReason.get(filePath) !== health.reason) {
                this.lastWarnReason.set(filePath, health.reason);
                this.recordEvent(
                  filePath,
                  'incomplete',
                  false,
                  allocated,
                  `Waiting — file not playable yet (${health.reason})`,
                );
                logActivity('warn', 'downloads', 'Skipped incomplete or unplayable download', {
                  path: filePath,
                  code: health.code,
                  reason: health.reason,
                });
              }
              return;
            }

            this.lastWarnReason.delete(filePath);
            this.tracked.delete(filePath);
            this.enqueueForReview(filePath, size);
            this.recordEvent(
              filePath,
              'stable',
              true,
              allocated,
              'Download verified playable — queued for library import',
            );
            if (this.onStable) {
              void Promise.resolve(this.onStable(filePath, size)).catch((error: unknown) => {
                logActivity('error', 'downloads', 'Stable-download handler failed', {
                  path: filePath,
                  error: error instanceof Error ? error.message : String(error),
                });
              });
            }
          })
          .catch(() => {
            this.probing.delete(filePath);
          });
      }
    }
  }

  private enqueueForReview(filePath: string, size: number): void {
    const db = getDb();
    const existing = db
      .prepare(
        `SELECT id FROM processing_queue
         WHERE source_path = ? AND status IN ('pending', 'review', 'processing')`,
      )
      .get(filePath) as { id: number } | undefined;

    if (existing) return;

    const titleGuess = path.basename(filePath, path.extname(filePath));
    db.prepare(
      `INSERT INTO processing_queue
        (source_path, status, media_guess, title_guess, requires_confirmation)
       VALUES (?, 'pending', 'unknown', ?, 0)`,
    ).run(filePath, titleGuess);

    logActivity('info', 'queue', 'New completed download queued for automatic import', {
      filePath,
      size,
      titleGuess,
    });
  }

  private recordEvent(
    filePath: string,
    eventType: string,
    stable: boolean,
    size: number | null,
    notes: string,
  ): void {
    getDb()
      .prepare(
        `INSERT INTO download_events (path, event_type, stable, size_bytes, notes)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(filePath, eventType, stable ? 1 : 0, size, notes);
  }
}
