import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { getDb, logActivity } from '../db/database.js';

const execFileAsync = promisify(execFile);

export type MediaHealthCode = 'ok' | 'missing' | 'empty' | 'incomplete' | 'corrupt';

export type MediaHealthResult = {
  ok: boolean;
  code: MediaHealthCode;
  reason: string;
  sizeBytes: number;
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
  items: FaultyMediaItem[];
};

const SAMPLE_CHUNK_BYTES = 4096;
const LARGE_FILE_THRESHOLD_BYTES = 10 * 1024 * 1024; // 10 MB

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
  // Strip noisy full file path prefix if ffprobe repeated it
  const colonIdx = tail.indexOf(': ');
  if (colonIdx > 0 && /^[a-zA-Z]:\\|^\//.test(tail)) {
    const afterDrive = tail.indexOf(': ', 3);
    if (afterDrive > 0) return tail.slice(afterDrive + 2).trim();
  }
  return tail.slice(0, 140);
}

/**
 * Verify that a video file exists on disk, is not zero-filled/incomplete,
 * and parses cleanly in ffprobe with at least one playable video stream.
 */
export async function verifyMediaFile(filePath: string): Promise<MediaHealthResult> {
  if (!filePath || !existsSync(filePath)) {
    return {
      ok: false,
      code: 'missing',
      reason: 'File not found on disk',
      sizeBytes: 0,
    };
  }

  let sizeBytes = 0;
  try {
    const st = await stat(filePath);
    sizeBytes = st.size;
  } catch (error) {
    return {
      ok: false,
      code: 'missing',
      reason: `Cannot read file: ${error instanceof Error ? error.message : String(error)}`,
      sizeBytes: 0,
    };
  }

  if (sizeBytes <= 0) {
    return {
      ok: false,
      code: 'empty',
      reason: 'File is empty (0 bytes)',
      sizeBytes: 0,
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
      };
    }
  } catch (error) {
    return {
      ok: false,
      code: 'corrupt',
      reason: `Failed reading file bytes: ${error instanceof Error ? error.message : String(error)}`,
      sizeBytes,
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
      };
    }

    return {
      ok: true,
      code: 'ok',
      reason: 'Playable',
      sizeBytes,
      durationSeconds: durationNum && Number.isFinite(durationNum) ? durationNum : null,
      videoCodec: videoStream.codec_name ?? null,
      audioCodec: audioStream?.codec_name ?? null,
    };
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stderr?: string };
    // If ffprobe binary itself is missing on the machine, don't falsely mark every file corrupt
    if (err.code === 'ENOENT') {
      return {
        ok: true,
        code: 'ok',
        reason: 'Header check passed (ffprobe unavailable)',
        sizeBytes,
      };
    }
    const detail = cleanFfprobeError(err.stderr || err.message || '');
    return {
      ok: false,
      code: 'corrupt',
      reason: `Unplayable or corrupt media (${detail})`,
      sizeBytes,
    };
  }
}

let lastReport: LibraryHealthReport | null = null;
let scanInFlight: Promise<LibraryHealthReport> | null = null;

export function getLastLibraryHealthReport(): LibraryHealthReport | null {
  return lastReport;
}

export function removeFaultyItemFromHealthCache(
  mediaType: 'movie' | 'episode',
  id: number,
): void {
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

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let idx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = items[idx];
      idx += 1;
      await worker(current);
    }
  });
  await Promise.all(runners);
}

/**
 * Scan every movie and TV episode currently catalogued in SQLite and return a
 * report of missing, incomplete/zero-filled, or corrupt media files.
 */
export async function scanLibraryHealth(): Promise<LibraryHealthReport> {
  if (scanInFlight) return scanInFlight;

  scanInFlight = (async () => {
    const startedAt = Date.now();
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

    const faulty: FaultyMediaItem[] = [];
    let healthyCount = 0;

    type WorkItem =
      | { kind: 'movie'; row: (typeof movies)[number] }
      | { kind: 'episode'; row: (typeof episodes)[number] };

    const work: WorkItem[] = [
      ...movies.map((row) => ({ kind: 'movie' as const, row })),
      ...episodes.map((row) => ({ kind: 'episode' as const, row })),
    ];

    await runWithConcurrency(work, 4, async (item) => {
      const result = await verifyMediaFile(item.row.file_path);
      if (result.ok) {
        healthyCount += 1;
        return;
      }

      if (item.kind === 'movie') {
        faulty.push({
          id: item.row.id,
          mediaType: 'movie',
          title: item.row.title,
          subtitle: item.row.year ? `Movie · ${item.row.year}` : 'Movie',
          filePath: item.row.file_path,
          sizeBytes: result.sizeBytes,
          code: result.code as Exclude<MediaHealthCode, 'ok'>,
          reason: result.reason,
        });
      } else {
        const epCode = `S${String(item.row.season_number).padStart(2, '0')}E${String(item.row.episode_number).padStart(2, '0')}`;
        faulty.push({
          id: item.row.id,
          mediaType: 'episode',
          title: `${item.row.series_title} · ${epCode}`,
          subtitle: item.row.title ? `TV Episode · ${item.row.title}` : 'TV Episode',
          seriesId: item.row.series_id,
          filePath: item.row.file_path,
          sizeBytes: result.sizeBytes,
          code: result.code as Exclude<MediaHealthCode, 'ok'>,
          reason: result.reason,
        });
      }
    });

    const report: LibraryHealthReport = {
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      totalMovies: movies.length,
      totalEpisodes: episodes.length,
      healthyCount,
      faultyCount: faulty.length,
      items: faulty,
    };

    lastReport = report;
    logActivity(
      faulty.length > 0 ? 'warn' : 'info',
      'health',
      faulty.length > 0
        ? `Media health check found ${faulty.length} faulty file(s)`
        : `Media health check passed (${healthyCount} playable files)`,
      {
        totalMovies: movies.length,
        totalEpisodes: episodes.length,
        faultyCount: faulty.length,
        durationMs: report.durationMs,
      },
    );

    return report;
  })();

  try {
    return await scanInFlight;
  } finally {
    scanInFlight = null;
  }
}
