import { execFile } from 'node:child_process';
import { open, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { getDb, logActivity } from '../db/database.js';
import { runInBatches } from './batchRunner.js';

const execFileAsync = promisify(execFile);

export type MediaHealthCode = 'ok' | 'missing' | 'empty' | 'incomplete' | 'corrupt';

export type MediaHealthResult = {
  ok: boolean;
  code: MediaHealthCode;
  reason: string;
  sizeBytes: number;
  mtimeMs?: number;
  durationSeconds?: number | null;
  videoCodec?: string | null;
  audioCodec?: string | null;
};

export type FaultyMediaItem = {
  id: number;
  mediaType: 'movie' | 'episode';
  title: string;
  subtitle: string;
  seriesId?: number;
  filePath: string;
  sizeBytes: number;
  code: Exclude<MediaHealthCode, 'ok'>;
  reason: string;
};

export type LibraryHealthReport = {
  checkedAt: string;
  durationMs: number;
  totalMovies: number;
  totalEpisodes: number;
  healthyCount: number;
  faultyCount: number;
  uncheckedCount: number;
  skippedCachedCount: number;
  items: FaultyMediaItem[];
};

export type HealthScanProgress = {
  running: boolean;
  cancelled: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  limit: number;
  forceRecheck: boolean;
  totalInRun: number;
  processed: number;
  batchIndex: number;
  totalBatches: number;
  healthyInRun: number;
  faultyInRun: number;
  skippedCached: number;
  remainingUnchecked: number;
  totalCatalog: number;
  verifiedTotal: number;
  currentTitle: string | null;
};

const SAMPLE_CHUNK_BYTES = 4096;
const LARGE_FILE_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MB

// Conservative defaults so NAS SMB + CPU + TV streaming stay completely smooth
export const DEFAULT_HEALTH_SCAN_LIMIT = 100;
const HEALTH_MINI_BATCH_SIZE = 20;
const HEALTH_CONCURRENCY = 2;
const HEALTH_PAUSE_BETWEEN_BATCHES_MS = 120;

function isBufferAllZero(buf: Buffer, length: number): boolean {
  for (let i = 0; i < length; i += 1) {
    if (buf[i] !== 0) return false;
  }
  return true;
}

/**
 * Sample 5 strategic offsets (header, 25%, 50%, 75%, tail) to quickly catch
 * pre-allocated / zero-filled / incomplete torrent files before running ffprobe.
 */
async function checkZeroFill(
  filePath: string,
  fileSize: number,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const handle = await open(filePath, 'r');
  try {
    const chunk = Buffer.alloc(SAMPLE_CHUNK_BYTES);
    const headerRead = await handle.read(chunk, 0, Math.min(SAMPLE_CHUNK_BYTES, fileSize), 0);
    if (headerRead.bytesRead > 0 && isBufferAllZero(chunk, headerRead.bytesRead)) {
      return {
        ok: false,
        reason: 'File header is all zeroes (incomplete or pre-allocated download)',
      };
    }

    if (fileSize >= LARGE_FILE_THRESHOLD_BYTES) {
      const offsets = [
        Math.floor(fileSize * 0.25),
        Math.floor(fileSize * 0.5),
        Math.floor(fileSize * 0.75),
        Math.max(0, fileSize - SAMPLE_CHUNK_BYTES),
      ];
      let zeroRegions = 0;
      for (const offset of offsets) {
        const readLen = Math.min(SAMPLE_CHUNK_BYTES, Math.max(0, fileSize - offset));
        if (readLen <= 0) continue;
        const res = await handle.read(chunk, 0, readLen, offset);
        if (res.bytesRead > 0 && isBufferAllZero(chunk, res.bytesRead)) {
          zeroRegions += 1;
        }
      }
      if (zeroRegions >= 3) {
        return {
          ok: false,
          reason: 'Large zero-filled gaps found inside file (incomplete download)',
        };
      }
    }

    return { ok: true };
  } finally {
    await handle.close();
  }
}

type FfprobeStream = {
  codec_type?: string;
  codec_name?: string;
  duration?: string;
};

type FfprobeOutput = {
  format?: {
    duration?: string;
    format_name?: string;
  };
  streams?: FfprobeStream[];
};

function cleanFfprobeError(raw: string): string {
  const lines = String(raw || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const tail = lines[lines.length - 1] || 'Invalid or unreadable container';
  const colonIdx = tail.indexOf(': ');
  if (colonIdx > 0 && /^[a-zA-Z]:\\|^\//.test(tail)) {
    const afterDrive = tail.indexOf(': ', 3);
    if (afterDrive > 0) return tail.slice(afterDrive + 2).trim();
  }
  return tail.slice(0, 140);
}

/**
 * Verify that a video file exists on disk (100% async — never blocks the event loop),
 * is not zero-filled/incomplete, and parses cleanly in ffprobe with a playable video stream.
 */
export async function verifyMediaFile(filePath: string): Promise<MediaHealthResult> {
  if (!filePath) {
    return {
      ok: false,
      code: 'missing',
      reason: 'File path is missing',
      sizeBytes: 0,
    };
  }

  let sizeBytes = 0;
  let mtimeMs = 0;
  try {
    const st = await stat(filePath);
    sizeBytes = st.size;
    mtimeMs = Math.floor(st.mtimeMs);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    return {
      ok: false,
      code: 'missing',
      reason:
        err?.code === 'ENOENT'
          ? 'File not found on disk'
          : `Cannot read file: ${error instanceof Error ? error.message : String(error)}`,
      sizeBytes: 0,
    };
  }

  if (sizeBytes <= 0) {
    return {
      ok: false,
      code: 'empty',
      reason: 'File is empty (0 bytes)',
      sizeBytes: 0,
      mtimeMs,
    };
  }

  try {
    const zeroCheck = await checkZeroFill(filePath, sizeBytes);
    if (!zeroCheck.ok) {
      return {
        ok: false,
        code: 'incomplete',
        reason: zeroCheck.reason,
        sizeBytes,
        mtimeMs,
      };
    }
  } catch (error) {
    return {
      ok: false,
      code: 'corrupt',
      reason: `Failed reading file bytes: ${error instanceof Error ? error.message : String(error)}`,
      sizeBytes,
      mtimeMs,
    };
  }

  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration,format_name:stream=codec_type,codec_name,duration',
        '-of',
        'json',
        filePath,
      ],
      {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 12_000,
        maxBuffer: 2 * 1024 * 1024,
      },
    );

    const parsed = JSON.parse(stdout || '{}') as FfprobeOutput;
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === 'video');
    const audioStream = streams.find((s) => s.codec_type === 'audio');

    if (!videoStream) {
      return {
        ok: false,
        code: 'corrupt',
        reason: 'No playable video stream detected inside container',
        sizeBytes,
        mtimeMs,
      };
    }

    const rawDuration = parsed.format?.duration ?? videoStream.duration;
    const durationNum = rawDuration != null ? Number(rawDuration) : null;
    if (durationNum !== null && Number.isFinite(durationNum) && durationNum <= 0) {
      return {
        ok: false,
        code: 'corrupt',
        reason: 'Video reports 0s duration (corrupt container)',
        sizeBytes,
        mtimeMs,
      };
    }

    // Partial torrents often keep full duration in the header while only a few
    // dozen MB of payload exist. Reject those before they enter the catalogue.
    if (
      durationNum != null &&
      Number.isFinite(durationNum) &&
      durationNum >= 600 &&
      sizeBytes / durationNum < 40_000
    ) {
      return {
        ok: false,
        code: 'incomplete',
        reason: `File is too small for its length (${Math.round(sizeBytes / 1024 / 1024)} MB for ${Math.round(durationNum / 60)} min) — incomplete download`,
        sizeBytes,
        mtimeMs,
        durationSeconds: durationNum,
        videoCodec: videoStream.codec_name ?? null,
        audioCodec: audioStream?.codec_name ?? null,
      };
    }

    return {
      ok: true,
      code: 'ok',
      reason: 'Playable',
      sizeBytes,
      mtimeMs,
      durationSeconds: durationNum && Number.isFinite(durationNum) ? durationNum : null,
      videoCodec: videoStream.codec_name ?? null,
      audioCodec: audioStream?.codec_name ?? null,
    };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string };
    if (err.code === 'ENOENT') {
      return {
        ok: true,
        code: 'ok',
        reason: 'Header check passed (ffprobe unavailable)',
        sizeBytes,
        mtimeMs,
      };
    }
    const detail = cleanFfprobeError(err.stderr || err.message || '');
    return {
      ok: false,
      code: 'corrupt',
      reason: `Unplayable or corrupt media (${detail})`,
      sizeBytes,
      mtimeMs,
    };
  }
}

type CacheRow = {
  media_type: 'movie' | 'episode';
  media_id: number;
  file_size: number;
  file_mtime_ms: number;
  code: MediaHealthCode;
  reason: string | null;
  checked_at: string;
};

let lastReport: LibraryHealthReport | null = null;
let cancelRequested = false;

const progressState: HealthScanProgress = {
  running: false,
  cancelled: false,
  startedAt: null,
  finishedAt: null,
  limit: DEFAULT_HEALTH_SCAN_LIMIT,
  forceRecheck: false,
  totalInRun: 0,
  processed: 0,
  batchIndex: 0,
  totalBatches: 0,
  healthyInRun: 0,
  faultyInRun: 0,
  skippedCached: 0,
  remainingUnchecked: 0,
  totalCatalog: 0,
  verifiedTotal: 0,
  currentTitle: null,
};

function buildReportFromCache(durationMs = 0, skippedCachedCount = 0): LibraryHealthReport {
  const db = getDb();
  const movies = db
    .prepare('SELECT id, title, year, file_path FROM movies ORDER BY title ASC')
    .all() as Array<{ id: number; title: string; year: number | null; file_path: string }>;
  const episodes = db
    .prepare(
      `SELECT e.id, e.series_id, s.title AS series_title,
              e.season_number, e.episode_number, e.title, e.file_path
       FROM episodes e
       JOIN series s ON s.id = e.series_id
       ORDER BY s.title ASC, e.season_number ASC, e.episode_number ASC`,
    )
    .all() as Array<{
      id: number;
      series_id: number;
      series_title: string;
      season_number: number;
      episode_number: number;
      title: string | null;
      file_path: string;
    }>;

  const cacheRows = db
    .prepare('SELECT media_type, media_id, file_size, file_mtime_ms, code, reason, checked_at FROM media_health_cache')
    .all() as CacheRow[];
  const cacheMap = new Map<string, CacheRow>();
  let latestCheckedAt = '';
  for (const row of cacheRows) {
    cacheMap.set(`${row.media_type}:${row.media_id}`, row);
    if (row.checked_at > latestCheckedAt) latestCheckedAt = row.checked_at;
  }

  let healthyCount = 0;
  let uncheckedCount = 0;
  const faulty: FaultyMediaItem[] = [];

  for (const m of movies) {
    const cached = cacheMap.get(`movie:${m.id}`);
    if (!cached) {
      uncheckedCount += 1;
    } else if (cached.code === 'ok') {
      healthyCount += 1;
    } else {
      faulty.push({
        id: m.id,
        mediaType: 'movie',
        title: m.title,
        subtitle: m.year ? `Movie · ${m.year}` : 'Movie',
        filePath: m.file_path,
        sizeBytes: cached.file_size,
        code: cached.code as Exclude<MediaHealthCode, 'ok'>,
        reason: cached.reason || 'Unplayable media',
      });
    }
  }

  for (const ep of episodes) {
    const cached = cacheMap.get(`episode:${ep.id}`);
    if (!cached) {
      uncheckedCount += 1;
    } else if (cached.code === 'ok') {
      healthyCount += 1;
    } else {
      const epCode = `S${String(ep.season_number).padStart(2, '0')}E${String(ep.episode_number).padStart(2, '0')}`;
      faulty.push({
        id: ep.id,
        mediaType: 'episode',
        title: `${ep.series_title} · ${epCode}`,
        subtitle: ep.title ? `TV Episode · ${ep.title}` : 'TV Episode',
        seriesId: ep.series_id,
        filePath: ep.file_path,
        sizeBytes: cached.file_size,
        code: cached.code as Exclude<MediaHealthCode, 'ok'>,
        reason: cached.reason || 'Unplayable media',
      });
    }
  }

  return {
    checkedAt: latestCheckedAt ? `${latestCheckedAt.replace(' ', 'T')}Z` : new Date().toISOString(),
    durationMs,
    totalMovies: movies.length,
    totalEpisodes: episodes.length,
    healthyCount,
    faultyCount: faulty.length,
    uncheckedCount,
    skippedCachedCount,
    items: faulty,
  };
}

export function getLastLibraryHealthReport(): LibraryHealthReport | null {
  if (lastReport) return lastReport;
  const db = getDb();
  const cachedCount = (db.prepare('SELECT COUNT(*) AS c FROM media_health_cache').get() as { c: number }).c;
  if (cachedCount > 0) {
    lastReport = buildReportFromCache();
    return lastReport;
  }
  return null;
}

export function getLibraryHealthStatus(): {
  progress: HealthScanProgress;
  report: LibraryHealthReport | null;
} {
  const report = getLastLibraryHealthReport();
  if (!progressState.running) {
    const db = getDb();
    const totalMovies = (db.prepare('SELECT COUNT(*) AS c FROM movies').get() as { c: number }).c;
    const totalEpisodes = (db.prepare('SELECT COUNT(*) AS c FROM episodes').get() as { c: number }).c;
    const totalCatalog = totalMovies + totalEpisodes;
    const verifiedTotal = (
      db.prepare(`SELECT COUNT(*) AS c FROM media_health_cache WHERE code = 'ok'`).get() as { c: number }
    ).c;
    const checkedTotal = (db.prepare(`SELECT COUNT(*) AS c FROM media_health_cache`).get() as { c: number }).c;
    progressState.totalCatalog = totalCatalog;
    progressState.verifiedTotal = Math.min(totalCatalog, verifiedTotal);
    progressState.remainingUnchecked = Math.max(0, totalCatalog - checkedTotal);
  }
  return {
    progress: { ...progressState },
    report,
  };
}

export function removeFaultyItemFromHealthCache(
  mediaType: 'movie' | 'episode',
  id: number,
): void {
  try {
    getDb()
      .prepare('DELETE FROM media_health_cache WHERE media_type = ? AND media_id = ?')
      .run(mediaType, id);
  } catch {
    /* ignore if DB unavailable */
  }
  if (!lastReport) return;
  const before = lastReport.items.length;
  lastReport.items = lastReport.items.filter(
    (item) => !(item.mediaType === mediaType && item.id === id),
  );
  if (lastReport.items.length !== before) {
    lastReport.faultyCount = lastReport.items.length;
    if (mediaType === 'movie') lastReport.totalMovies = Math.max(0, lastReport.totalMovies - 1);
    else lastReport.totalEpisodes = Math.max(0, lastReport.totalEpisodes - 1);
  }
}

export function stopLibraryHealthScan(): { stopped: boolean; progress: HealthScanProgress } {
  if (!progressState.running) {
    return { stopped: false, progress: { ...progressState } };
  }
  cancelRequested = true;
  progressState.cancelled = true;
  return { stopped: true, progress: { ...progressState } };
}

export type HealthScanOptions = {
  /** Max files to verify in this run (0 = all unchecked files, still processed in mini-batches of 20). */
  limit?: number;
  /** When true, re-verify even files previously cached as healthy. */
  forceRecheck?: boolean;
};

async function runHealthScanWorker(options: HealthScanOptions): Promise<LibraryHealthReport> {
  const startedAt = Date.now();
  const db = getDb();
  const limit =
    options.limit !== undefined && Number.isFinite(Number(options.limit))
      ? Math.max(0, Math.floor(Number(options.limit)))
      : DEFAULT_HEALTH_SCAN_LIMIT;
  const forceRecheck = Boolean(options.forceRecheck);

  const movies = db
    .prepare('SELECT id, title, year, file_path FROM movies ORDER BY datetime(date_added) DESC, id DESC')
    .all() as Array<{ id: number; title: string; year: number | null; file_path: string }>;

  const episodes = db
    .prepare(
      `SELECT e.id, e.series_id, s.title AS series_title,
              e.season_number, e.episode_number, e.title, e.file_path
       FROM episodes e
       JOIN series s ON s.id = e.series_id
       ORDER BY datetime(e.date_added) DESC, e.id DESC`,
    )
    .all() as Array<{
      id: number;
      series_id: number;
      series_title: string;
      season_number: number;
      episode_number: number;
      title: string | null;
      file_path: string;
    }>;

  const existingCache = new Map<string, CacheRow>();
  if (!forceRecheck) {
    const rows = db
      .prepare('SELECT media_type, media_id, file_size, file_mtime_ms, code, reason, checked_at FROM media_health_cache')
      .all() as CacheRow[];
    for (const r of rows) {
      existingCache.set(`${r.media_type}:${r.media_id}`, r);
    }
  }

  type WorkItem =
    | { kind: 'movie'; id: number; label: string; row: (typeof movies)[number] }
    | { kind: 'episode'; id: number; label: string; row: (typeof episodes)[number] };

  const allWork: WorkItem[] = [
    ...movies.map((row) => ({ kind: 'movie' as const, id: row.id, label: row.title, row })),
    ...episodes.map((row) => {
      const epCode = `S${String(row.season_number).padStart(2, '0')}E${String(row.episode_number).padStart(2, '0')}`;
      return {
        kind: 'episode' as const,
        id: row.id,
        label: `${row.series_title} · ${epCode}`,
        row,
      };
    }),
  ];

  // Prioritize unchecked or previously-faulty files first; skip already-verified healthy files unless forceRecheck
  let skippedCached = 0;
  const pendingWork: WorkItem[] = [];
  for (const item of allWork) {
    const cached = existingCache.get(`${item.kind}:${item.id}`);
    if (!forceRecheck && cached && cached.code === 'ok') {
      skippedCached += 1;
      continue;
    }
    pendingWork.push(item);
  }

  const runItems = limit > 0 ? pendingWork.slice(0, limit) : pendingWork;
  const remainingAfterThisRun = Math.max(0, pendingWork.length - runItems.length);

  progressState.running = true;
  progressState.cancelled = false;
  progressState.startedAt = new Date().toISOString();
  progressState.finishedAt = null;
  progressState.limit = limit;
  progressState.forceRecheck = forceRecheck;
  progressState.totalInRun = runItems.length;
  progressState.processed = 0;
  progressState.batchIndex = 0;
  progressState.totalBatches =
    runItems.length === 0 ? 0 : Math.ceil(runItems.length / HEALTH_MINI_BATCH_SIZE);
  progressState.healthyInRun = 0;
  progressState.faultyInRun = 0;
  progressState.skippedCached = skippedCached;
  progressState.totalCatalog = allWork.length;
  progressState.verifiedTotal = skippedCached;
  progressState.remainingUnchecked = pendingWork.length;
  progressState.currentTitle = runItems[0]?.label ?? null;

  const upsertCache = db.prepare(`
    INSERT INTO media_health_cache (media_type, media_id, file_size, file_mtime_ms, code, reason, checked_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(media_type, media_id) DO UPDATE SET
      file_size = excluded.file_size,
      file_mtime_ms = excluded.file_mtime_ms,
      code = excluded.code,
      reason = excluded.reason,
      checked_at = datetime('now')
  `);

  let updatesSinceReportRefresh = 0;

  await runInBatches(
    runItems,
    {
      batchSize: HEALTH_MINI_BATCH_SIZE,
      concurrency: HEALTH_CONCURRENCY,
      pauseBetweenBatchesMs: HEALTH_PAUSE_BETWEEN_BATCHES_MS,
      shouldCancel: () => cancelRequested,
      onProgress: (p) => {
        progressState.processed = p.processed;
        progressState.batchIndex = p.batchIndex;
        progressState.totalBatches = p.totalBatches;
        progressState.cancelled = p.cancelled;
        progressState.remainingUnchecked = Math.max(0, pendingWork.length - p.processed);
      },
    },
    async (item) => {
      progressState.currentTitle = item.label;
      const result = await verifyMediaFile(item.row.file_path);
      upsertCache.run(
        item.kind,
        item.id,
        result.sizeBytes ?? 0,
        result.mtimeMs ?? 0,
        result.code,
        result.reason,
      );
      if (result.ok) {
        progressState.healthyInRun += 1;
        progressState.verifiedTotal += 1;
      } else {
        progressState.faultyInRun += 1;
      }
      updatesSinceReportRefresh += 1;
      if (!result.ok || updatesSinceReportRefresh >= 10) {
        updatesSinceReportRefresh = 0;
        lastReport = buildReportFromCache(Date.now() - startedAt, skippedCached);
      }
    },
  );

  const report = buildReportFromCache(Date.now() - startedAt, skippedCached);
  lastReport = report;
  progressState.running = false;
  progressState.finishedAt = new Date().toISOString();
  progressState.currentTitle = null;
  progressState.remainingUnchecked = Math.max(
    remainingAfterThisRun,
    report.uncheckedCount,
  );
  cancelRequested = false;

  logActivity(
    report.faultyCount > 0 ? 'warn' : 'info',
    'health',
    progressState.cancelled
      ? `Media health scan stopped after ${progressState.processed}/${runItems.length} file(s) (${report.faultyCount} faulty)`
      : `Media health check checked ${progressState.processed} file(s) (${skippedCached} cached ok, ${report.faultyCount} faulty, ${report.uncheckedCount} remaining)`,
    {
      checkedInRun: progressState.processed,
      skippedCached,
      faultyCount: report.faultyCount,
      uncheckedCount: report.uncheckedCount,
      durationMs: report.durationMs,
    },
  );

  return report;
}

/**
 * Starts a non-blocking, strictly batched background health scan and returns immediately
 * so the Admin UI and TV server never stall even with 1,000+ NAS files.
 */
export function startLibraryHealthScan(options: HealthScanOptions = {}): {
  started: boolean;
  progress: HealthScanProgress;
  report: LibraryHealthReport | null;
} {
  if (progressState.running) {
    return { started: false, ...getLibraryHealthStatus() };
  }
  cancelRequested = false;
  progressState.running = true;
  void runHealthScanWorker(options).catch((error) => {
    progressState.running = false;
    progressState.finishedAt = new Date().toISOString();
    progressState.currentTitle = null;
    logActivity('error', 'health', `Media health scan failed: ${error instanceof Error ? error.message : String(error)}`);
  });
  return { started: true, ...getLibraryHealthStatus() };
}

/** Legacy awaitable wrapper (now still strictly batched and cached). */
export async function scanLibraryHealth(options: HealthScanOptions = {}): Promise<LibraryHealthReport> {
  if (progressState.running) {
    return getLastLibraryHealthReport() ?? buildReportFromCache();
  }
  cancelRequested = false;
  progressState.running = true;
  return runHealthScanWorker(options);
}
