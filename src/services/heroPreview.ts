import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb } from '../db/database.js';
import { getEpisodeFilePath, getMovieFilePath } from './tvCatalog.js';
import { safeUnlinkSync } from './deleteGuard.js';

export type HeroPreviewType = 'movie' | 'series';

const CLIP_DURATION_SEC = 5;
const MIN_VALID_BYTES = 20_000;
const FAILED_COOLDOWN_MS = 10 * 60 * 1000;
const FFMPEG_TIMEOUT_MS = 25_000;

const inFlight = new Set<string>();
const failedAt = new Map<string, number>();
const pendingQueue: Array<{ key: string; paths: AppPaths; type: HeroPreviewType; id: number }> = [];
let activeJobs = 0;

function resolvePreviewDir(paths: AppPaths): string {
  const baseDir = paths.database ? path.dirname(path.resolve(paths.database)) : path.resolve('data');
  const dir = path.join(baseDir, 'hero-previews');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** v2 clips keep a light AAC track so Home hero can play sound when unmuted. */
function previewCachePath(paths: AppPaths, type: HeroPreviewType, id: number): string {
  return path.join(resolvePreviewDir(paths), `${type}-${id}-v2.mp4`);
}

function resolveSourceMedia(type: HeroPreviewType, id: number): { filePath: string; durationSeconds: number | null } | null {
  try {
    const db = getDb();
    if (type === 'movie') {
      const filePath = getMovieFilePath(id);
      if (!filePath || !existsSync(filePath)) return null;
      const row = db
        .prepare('SELECT runtime_minutes, duration_seconds FROM movies WHERE id = ?')
        .get(id) as { runtime_minutes?: number | null; duration_seconds?: number | null } | undefined;
      const dur =
        row?.duration_seconds && row.duration_seconds > 0
          ? row.duration_seconds
          : row?.runtime_minutes && row.runtime_minutes > 0
            ? row.runtime_minutes * 60
            : null;
      return { filePath, durationSeconds: dur };
    }

    const episodes = db
      .prepare(
        `SELECT id, runtime_minutes
         FROM episodes
         WHERE series_id = ?
         ORDER BY season_number ASC, episode_number ASC`,
      )
      .all(id) as Array<{ id: number; runtime_minutes?: number | null }>;
    for (const ep of episodes) {
      const filePath = getEpisodeFilePath(ep.id);
      if (!filePath || !existsSync(filePath)) continue;
      const dur =
        ep.runtime_minutes && ep.runtime_minutes > 0 ? ep.runtime_minutes * 60 : null;
      return { filePath, durationSeconds: dur };
    }
    return null;
  } catch {
    return null;
  }
}

function pickStartOffsetSeconds(durationSeconds: number | null): number {
  if (!durationSeconds || !Number.isFinite(durationSeconds) || durationSeconds < 30) {
    return 180;
  }
  // Sample ~18% into the title to skip studio logos/opening credits, safely away from the end.
  const target = Math.round(durationSeconds * 0.18);
  const maxSafe = Math.max(10, Math.floor(durationSeconds - CLIP_DURATION_SEC - 10));
  return Math.max(15, Math.min(target, 1200, maxSafe));
}

export function getCachedHeroPreviewPath(
  paths: AppPaths,
  type: HeroPreviewType,
  id: number,
): string | null {
  try {
    const file = previewCachePath(paths, type, id);
    if (!existsSync(file)) return null;
    const st = statSync(file);
    return st.size >= MIN_VALID_BYTES ? file : null;
  } catch {
    return null;
  }
}

function generateClipFile(srcFile: string, outFile: string, startOffsetSec: number): Promise<boolean> {
  return new Promise((resolve) => {
    const tmpFile = `${outFile}.tmp-${Date.now()}.mp4`;
    const args = [
      '-y',
      '-v',
      'error',
      '-ss',
      String(startOffsetSec),
      '-i',
      srcFile,
      '-t',
      String(CLIP_DURATION_SEC),
      '-sn',
      '-dn',
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-vf',
      "scale='min(960,iw)':-2",
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '27',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-b:a',
      '96k',
      '-ac',
      '2',
      '-ar',
      '44100',
      '-movflags',
      '+faststart',
      tmpFile,
    ];

    const child = spawn('ffmpeg', args, {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'ignore'],
    });

    let finished = false;
    const cleanupTmp = () => {
      try {
        if (existsSync(tmpFile)) safeUnlinkSync(tmpFile);
      } catch {
        /* ignore */
      }
    };

    const done = (ok: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!ok) cleanupTmp();
      resolve(ok);
    };

    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      done(false);
    }, FFMPEG_TIMEOUT_MS);

    child.on('error', () => done(false));
    child.on('close', (code) => {
      if (code === 0 && existsSync(tmpFile)) {
        try {
          const st = statSync(tmpFile);
          if (st.size >= MIN_VALID_BYTES) {
            renameSync(tmpFile, outFile);
            done(true);
            return;
          }
        } catch {
          /* fall through */
        }
      }
      done(false);
    });
  });
}

function drainQueue(): void {
  if (activeJobs >= 1 || pendingQueue.length === 0) return;
  const next = pendingQueue.shift();
  if (!next) return;
  activeJobs += 1;

  void (async () => {
    try {
      const existing = getCachedHeroPreviewPath(next.paths, next.type, next.id);
      if (existing) return;

      const source = resolveSourceMedia(next.type, next.id);
      if (!source) {
        failedAt.set(next.key, Date.now());
        return;
      }

      const outFile = previewCachePath(next.paths, next.type, next.id);
      const offset = pickStartOffsetSeconds(source.durationSeconds);
      let ok = await generateClipFile(source.filePath, outFile, offset);
      // If seeking deep failed (e.g. shorter file than metadata claimed), retry near the start.
      if (!ok && offset > 20) {
        ok = await generateClipFile(source.filePath, outFile, 12);
      }
      if (!ok) {
        failedAt.set(next.key, Date.now());
      } else {
        failedAt.delete(next.key);
      }
    } catch {
      failedAt.set(next.key, Date.now());
    } finally {
      inFlight.delete(next.key);
      activeJobs -= 1;
      drainQueue();
    }
  })();
}

/**
 * Trigger non-blocking background generation of a 5-second hero preview clip
 * (video + optional AAC audio). Returns availability immediately without blocking.
 */
export function prewarmHeroPreview(
  paths: AppPaths,
  type: HeroPreviewType,
  id: number,
): 'ready' | 'generating' | 'unavailable' {
  if (!Number.isFinite(id) || id <= 0) return 'unavailable';
  const cached = getCachedHeroPreviewPath(paths, type, id);
  if (cached) return 'ready';

  const key = `${type}:${id}`;
  const lastFail = failedAt.get(key);
  if (lastFail && Date.now() - lastFail < FAILED_COOLDOWN_MS) {
    return 'unavailable';
  }
  if (inFlight.has(key)) return 'generating';

  const source = resolveSourceMedia(type, id);
  if (!source) {
    failedAt.set(key, Date.now());
    return 'unavailable';
  }

  inFlight.add(key);
  // Keep queue small so rapid navigation never builds a backlog.
  if (pendingQueue.length >= 4) {
    const dropped = pendingQueue.shift();
    if (dropped) inFlight.delete(dropped.key);
  }
  pendingQueue.push({ key, paths, type, id });
  drainQueue();
  return 'generating';
}
