import { execFile, spawn, type ChildProcess } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { access, readdir, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { getProjectRoot, type AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { isUnderDirectory } from './fileOrganize.js';
import { isVideoFile, parseMovieFilename } from './filenameParse.js';
import { importEpisodeFromFile } from './importEpisode.js';
import { importMovieFromFile } from './importMovie.js';
import { deleteEpisode, deleteMovie } from './libraryManage.js';
import { verifyMediaFile } from './mediaHealth.js';
import { clearImportFailure, recordImportFailure } from './queueActions.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { safeRm, safeUnlinkSync } from './deleteGuard.js';

const execFileAsync = promisify(execFile);

const TORLNK_HOST = '127.0.0.1';
const TORLNK_PORT = Number(process.env.NEWFLIX_TORLNK_PORT || 9161);
const TORLNK_BASE_URL = `http://${TORLNK_HOST}:${TORLNK_PORT}`;

const DOWNLOADS_CACHE_TTL_MS = 1500;
const SEARCH_CACHE_TTL_MS = 2.5 * 60 * 1000;
const TOP_CACHE_TTL_MS = 3 * 60 * 1000;
const STALL_THRESHOLD_MS = 90 * 1000;
const SUPERVISOR_INTERVAL_MS = 5000;
const HEALTH_FAIL_RESTART_THRESHOLD = 3;

export type TorlnkCategory = 'movies' | 'tv' | 'all';

export type TorlnkSourceReport = {
  ok: boolean;
  count: number;
  error: string | null;
  code: string | null;
};

export type TorlnkLibraryStatus = 'movie_owned' | 'episode_owned' | 'show_only' | null;

export type TorlnkSearchItem = {
  infoHash: string;
  name: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  numFiles: number;
  source: string;
  magnet?: string;
  link?: string;
  added?: number;
  inLibrary: boolean;
  libraryStatus: TorlnkLibraryStatus;
  libraryMatch: string | null;
};

export type TorlnkSearchResponse = {
  query: string;
  category: TorlnkCategory;
  count: number;
  durationMs: number;
  sources: Record<string, TorlnkSourceReport>;
  failedSources: Array<{ name: string; error: string }>;
  results: TorlnkSearchItem[];
};

export type RawTorlnkDownload = {
  id?: string;
  infoHash?: string;
  name?: string;
  status?: string;
  progress?: number;
  peers?: number;
  speed?: number;
  uploaded?: number;
  trackerError?: string;
  seedTimeMs?: number;
  seedUntil?: number | null;
  stalled?: boolean;
  stalledSec?: number;
  moving?: boolean;
};

export type TorlnkDownloadsSnapshot = {
  serving: boolean;
  downloadDir: string | null;
  stagingDir: string | null;
  items: RawTorlnkDownload[];
  seeds: RawTorlnkDownload[];
};

type TorlnkJobRow = {
  id: string;
  info_hash: string | null;
  name: string;
  magnet: string | null;
  link: string | null;
  status: string;
  progress: number;
  last_error: string | null;
  retries: number;
};

let currentPaths: AppPaths | null = null;
let managedChild: ChildProcess | null = null;
let managedStagingDir: string | null = null;
let targetIncomingDir: string | null = null;
let lastDaemonError: string | null = null;
let shuttingDown = false;

let supervisorTimer: NodeJS.Timeout | null = null;
let supervisorBusy = false;
let restartBackoffTimer: NodeJS.Timeout | null = null;
let restartAttempts = 0;
let consecutiveHealthFails = 0;
let healthySinceMs = 0;

let startInFlight: Promise<{ started: boolean; downloadDir: string; stagingDir: string }> | null = null;
let downloadsInFlight: Promise<TorlnkDownloadsSnapshot> | null = null;
let downloadsCache: { at: number; data: TorlnkDownloadsSnapshot } | null = null;

let activeTorlnkNames = new Set<string>();
const movingJobIds = new Set<string>();
const movingJobNames = new Map<string, string>();
const progressWatch = new Map<string, { progress: number; at: number }>();

const searchCache = new Map<string, { at: number; response: TorlnkSearchResponse }>();
const searchInFlight = new Map<string, Promise<TorlnkSearchResponse>>();
const topCache = new Map<'movies' | 'tv', { at: number; response: TorlnkSearchResponse }>();

const TORLNK_DEFAULT_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://tracker.openbittorrent.com:6969/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.dler.org:6969/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'http://tracker.openbittorrent.com:80/announce',
  'http://tracker.dler.org:6969/announce',
  'https://tracker.tamersunion.org:443/announce',
];

const YTS_DOMAINS = ['yts.mx', 'yts.am', 'yts.rs'];

export function isFileActiveInTorlnk(filePath: string): boolean {
  if (!activeTorlnkNames.size) return false;
  const base = path.basename(filePath).toLowerCase();
  const normalized = path.normalize(filePath).toLowerCase();
  if (base.endsWith('.picsee-part')) return true;
  for (const name of activeTorlnkNames) {
    if (!name) continue;
    if (base === name || normalized.includes(name)) return true;
  }
  return false;
}

function resolveTorlnkCliPath(): string | null {
  const candidate = path.join(getProjectRoot(), 'node_modules', 'torlnk', 'dist', 'cli.cjs');
  return existsSync(candidate) ? candidate : null;
}

function getTorlnkVersion(): string | null {
  try {
    const pkgPath = path.join(getProjectRoot(), 'node_modules', 'torlnk', 'package.json');
    if (!existsSync(pkgPath)) return null;
    const raw = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: string };
    return raw.version ?? null;
  } catch {
    return null;
  }
}

function resolveIncomingDir(paths: AppPaths): string {
  // Never existsSync()/mkdirSync() mapped NAS paths here — a wedged SMB share
  // freezes the whole Node process and makes admin/Fire TV look "crashed".
  return paths.downloadWatchFolders?.[0] || paths.temp;
}

/**
 * Always stage active BitTorrent piece writes on local SSD (next to SQLite DB)
 * rather than directly onto a Windows SMB/NAS drive (Z:\), preventing random-I/O stalls
 * and locked partial files in downloadWatchFolders.
 */
function resolveStagingDir(paths: AppPaths): string {
  const baseDir = paths.database
    ? path.dirname(path.resolve(paths.database))
    : path.join(getProjectRoot(), 'data');
  const dir = path.join(baseDir, 'torlnk-staging');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function resolvePidFile(paths: AppPaths): string {
  const baseDir = paths.database
    ? path.dirname(path.resolve(paths.database))
    : path.join(getProjectRoot(), 'data');
  mkdirSync(baseDir, { recursive: true });
  return path.join(baseDir, 'torlnk.pid');
}

function readRecordedPid(paths: AppPaths): number | null {
  try {
    const file = resolvePidFile(paths);
    if (!existsSync(file)) return null;
    const raw = readFileSync(file, 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function writeRecordedPid(paths: AppPaths, pid: number | null): void {
  try {
    const file = resolvePidFile(paths);
    if (pid == null) {
      if (existsSync(file)) safeUnlinkSync(file);
      return;
    }
    writeFileSync(file, `${pid}\n`, 'utf8');
  } catch {
    /* ignore pid file write errors */
  }
}

function tryKillPid(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid);
    return true;
  } catch {
    return false;
  }
}

function extractInfoHashFromMagnet(magnet: string): string | null {
  const match = magnet.match(/xt=urn:btih:([a-fA-F0-9]{40}|[a-zA-Z2-7]{32})/i);
  return match ? match[1].toLowerCase() : null;
}

function enrichMagnetWithTrackers(magnet: string): string {
  if (!magnet.startsWith('magnet:?')) return magnet;
  const lower = magnet.toLowerCase();
  const additions: string[] = [];
  for (const tracker of TORLNK_DEFAULT_TRACKERS) {
    const encoded = encodeURIComponent(tracker);
    if (!lower.includes(encoded.toLowerCase()) && !lower.includes(tracker.toLowerCase())) {
      additions.push(`&tr=${encoded}`);
    }
  }
  return additions.length ? `${magnet}${additions.join('')}` : magnet;
}

function upsertTorlnkJob(input: {
  id: string;
  infoHash?: string | null;
  name: string;
  magnet?: string | null;
  link?: string | null;
  status: string;
  progress?: number;
  lastError?: string | null;
}): void {
  try {
    const db = getDb();
    db.prepare(
      `INSERT INTO torlnk_jobs (id, info_hash, name, magnet, link, status, progress, last_error, updated_at)
       VALUES (@id, @infoHash, @name, @magnet, @link, @status, @progress, @lastError, datetime('now'))
       ON CONFLICT(id) DO UPDATE SET
         info_hash = COALESCE(excluded.info_hash, torlnk_jobs.info_hash),
         name = CASE WHEN excluded.name != '' THEN excluded.name ELSE torlnk_jobs.name END,
         magnet = COALESCE(excluded.magnet, torlnk_jobs.magnet),
         link = COALESCE(excluded.link, torlnk_jobs.link),
         status = excluded.status,
         progress = MAX(torlnk_jobs.progress, excluded.progress),
         last_error = excluded.last_error,
         completed_at = CASE WHEN excluded.status = 'completed' THEN datetime('now') ELSE torlnk_jobs.completed_at END,
         updated_at = datetime('now')`,
    ).run({
      id: input.id,
      infoHash: input.infoHash ?? null,
      name: input.name || input.id,
      magnet: input.magnet ?? null,
      link: input.link ?? null,
      status: input.status,
      progress: Math.max(0, Math.min(100, Math.round(input.progress ?? 0))),
      lastError: input.lastError ?? null,
    });
  } catch {
    /* DB may not be ready during early boot */
  }
}

function updateTorlnkJobStatus(id: string, status: string, progress?: number, lastError?: string | null): void {
  try {
    const db = getDb();
    db.prepare(
      `UPDATE torlnk_jobs
       SET status = @status,
           progress = COALESCE(@progress, progress),
           last_error = @lastError,
           completed_at = CASE WHEN @status = 'completed' THEN datetime('now') ELSE completed_at END,
           updated_at = datetime('now')
       WHERE id = @id OR LOWER(info_hash) = LOWER(@id)`,
    ).run({
      id,
      status,
      progress: typeof progress === 'number' ? Math.max(0, Math.min(100, Math.round(progress))) : null,
      lastError: lastError ?? null,
    });
  } catch {
    /* ignore */
  }
}

function getTorlnkJobById(id: string): TorlnkJobRow | null {
  try {
    const db = getDb();
    const row = db
      .prepare(
        `SELECT id, info_hash, name, magnet, link, status, progress, last_error, retries
         FROM torlnk_jobs
         WHERE id = ? OR LOWER(info_hash) = LOWER(?)
         LIMIT 1`,
      )
      .get(id, id) as TorlnkJobRow | undefined;
    return row ?? null;
  } catch {
    return null;
  }
}

function listIncompleteTorlnkJobs(): TorlnkJobRow[] {
  try {
    const db = getDb();
    return db
      .prepare(
        `SELECT id, info_hash, name, magnet, link, status, progress, last_error, retries
         FROM torlnk_jobs
         WHERE status IN ('queued', 'downloading', 'stalled')
         ORDER BY created_at ASC`,
      )
      .all() as TorlnkJobRow[];
  } catch {
    return [];
  }
}

function normalizeTitleKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildLibraryIndex(): {
  movieKeys: Map<string, string>;
  movieTitlesOnly: Map<string, string>;
  seriesKeys: Map<string, string>;
  ownedEpisodes: Map<string, string>;
} {
  const db = getDb();
  const movieKeys = new Map<string, string>();
  const movieTitlesOnly = new Map<string, string>();
  const seriesKeys = new Map<string, string>();
  const ownedEpisodes = new Map<string, string>();

  const movies = db.prepare('SELECT title, year FROM movies').all() as Array<{
    title: string;
    year: number | null;
  }>;
  for (const m of movies) {
    const norm = normalizeTitleKey(m.title);
    if (!norm) continue;
    const label = m.year ? `${m.title} (${m.year})` : m.title;
    if (m.year) movieKeys.set(`${norm}|${m.year}`, label);
    if (!movieTitlesOnly.has(norm)) movieTitlesOnly.set(norm, label);
  }

  const series = db.prepare('SELECT title, year FROM series').all() as Array<{
    title: string;
    year: number | null;
  }>;
  for (const s of series) {
    const norm = normalizeTitleKey(s.title);
    if (!norm) continue;
    const label = s.year ? `${s.title} (${s.year})` : s.title;
    if (!seriesKeys.has(norm)) seriesKeys.set(norm, label);
  }

  const episodes = db
    .prepare(
      `SELECT s.title AS show_title, e.season_number, e.episode_number, e.file_size, e.runtime_minutes
       FROM episodes e
       JOIN series s ON s.id = e.series_id`,
    )
    .all() as Array<{
      show_title: string;
      season_number: number;
      episode_number: number;
      file_size: number | null;
      runtime_minutes: number | null;
    }>;
  for (const ep of episodes) {
    const norm = normalizeTitleKey(ep.show_title);
    if (!norm) continue;
    // Ignore discarded/partial imports that still have a catalogue row.
    const size = Number(ep.file_size) || 0;
    const runtimeMin = Number(ep.runtime_minutes) || 0;
    if (runtimeMin >= 20 && size > 0 && size < 50 * 1024 * 1024) continue;
    if (runtimeMin >= 20 && size > 0 && size / (runtimeMin * 60) < 40_000) continue;
    const code = `S${String(ep.season_number).padStart(2, '0')}E${String(ep.episode_number).padStart(2, '0')}`;
    ownedEpisodes.set(`${norm}|${ep.season_number}:${ep.episode_number}`, `${ep.show_title} ${code}`);
  }

  return { movieKeys, movieTitlesOnly, seriesKeys, ownedEpisodes };
}

function checkLibraryMatch(
  releaseName: string,
  category: TorlnkCategory,
  index: ReturnType<typeof buildLibraryIndex>,
): { inLibrary: boolean; libraryStatus: TorlnkLibraryStatus; libraryMatch: string | null } {
  const parsedEp = parseEpisodeFilename(`${releaseName}.mkv`);
  if (parsedEp?.showTitle) {
    const normShow = normalizeTitleKey(parsedEp.showTitle);
    const epKey = `${normShow}|${parsedEp.season}:${parsedEp.episode}`;
    const exactEp = index.ownedEpisodes.get(epKey);
    if (exactEp) {
      return { inLibrary: true, libraryStatus: 'episode_owned', libraryMatch: exactEp };
    }
    const showHit = index.seriesKeys.get(normShow);
    if (showHit) {
      const code = `S${String(parsedEp.season).padStart(2, '0')}E${String(parsedEp.episode).padStart(2, '0')}`;
      return {
        inLibrary: false,
        libraryStatus: 'show_only',
        libraryMatch: `${showHit} · New Ep (${code})`,
      };
    }
    if (category === 'tv') {
      return { inLibrary: false, libraryStatus: null, libraryMatch: null };
    }
  }

  const parsedMovie = parseMovieFilename(`${releaseName}.mkv`);
  const norm = normalizeTitleKey(parsedMovie.title || releaseName);
  if (category !== 'tv') {
    if (parsedMovie.year) {
      const exact = index.movieKeys.get(`${norm}|${parsedMovie.year}`);
      if (exact) return { inLibrary: true, libraryStatus: 'movie_owned', libraryMatch: exact };
    }
    const titleHit = index.movieTitlesOnly.get(norm);
    if (titleHit) return { inLibrary: true, libraryStatus: 'movie_owned', libraryMatch: titleHit };
  }
  const seriesHit = index.seriesKeys.get(norm);
  if (seriesHit) {
    return { inLibrary: false, libraryStatus: 'show_only', libraryMatch: seriesHit };
  }
  return { inLibrary: false, libraryStatus: null, libraryMatch: null };
}

export async function isTorlnkServeHealthy(timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(`${TORLNK_BASE_URL}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function isTcpPortOpen(host: string, port: number, timeoutMs = 800): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let done = false;
    const finish = (open: boolean) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function getTorlnkStatus(paths: AppPaths) {
  currentPaths = paths;
  const cliPath = resolveTorlnkCliPath();
  const installed = Boolean(cliPath);
  const serving = installed ? await isTorlnkServeHealthy() : false;
  if (serving) {
    lastDaemonError = null;
  }
  const stagingDir = resolveStagingDir(paths);
  const incomingDir = resolveIncomingDir(paths);
  return {
    installed,
    version: installed ? getTorlnkVersion() : null,
    serving,
    managedByNewflix: Boolean(managedChild && !managedChild.killed),
    apiUrl: TORLNK_BASE_URL,
    downloadDir: incomingDir,
    stagingDir,
    neverSeedEnforced: true,
    lastError: lastDaemonError,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function scheduleDaemonRestart(): void {
  if (shuttingDown || !currentPaths || restartBackoffTimer) return;
  const delayMs = Math.min(30_000, 2000 * Math.pow(2, Math.min(restartAttempts, 4)));
  restartAttempts += 1;
  restartBackoffTimer = setTimeout(() => {
    restartBackoffTimer = null;
    if (shuttingDown || !currentPaths) return;
    void ensureTorlnkServe(currentPaths).catch((err) => {
      lastDaemonError = err instanceof Error ? err.message : String(err);
      scheduleDaemonRestart();
    });
  }, delayMs);
}

async function rehydrateIncompleteTorlnkJobs(): Promise<void> {
  const incomplete = listIncompleteTorlnkJobs();
  if (!incomplete.length) return;
  let existingHashes = new Set<string>();
  try {
    const snap = await getTorlnkDownloads({ force: true });
    if (!snap.serving) return;
    existingHashes = new Set(
      snap.items
        .map((i) => String(i.infoHash || i.id || '').toLowerCase())
        .filter(Boolean),
    );
  } catch {
    return;
  }

  for (const job of incomplete) {
    const key = String(job.info_hash || job.id || '').toLowerCase();
    if (key && existingHashes.has(key)) continue;
    const magnet = job.magnet ? enrichMagnetWithTrackers(job.magnet) : '';
    const link = job.link || '';
    if (!magnet && !link) continue;
    try {
      const res = await fetch(`${TORLNK_BASE_URL}/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(magnet ? { magnet, seedTime: '1s' } : { link, seedTime: '1s' }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        logActivity('info', 'torlnk', `Auto-resumed saved download after restart (never-seed): ${job.name}`);
      }
    } catch {
      /* will retry on next supervisor cycle if needed */
    }
  }
}

export async function ensureTorlnkServe(
  paths: AppPaths,
): Promise<{ started: boolean; downloadDir: string; stagingDir: string }> {
  currentPaths = paths;
  if (startInFlight) return startInFlight;
  startInFlight = ensureTorlnkServeInternal(paths).finally(() => {
    startInFlight = null;
  });
  return startInFlight;
}

async function ensureTorlnkServeInternal(
  paths: AppPaths,
): Promise<{ started: boolean; downloadDir: string; stagingDir: string }> {
  const cliPath = resolveTorlnkCliPath();
  if (!cliPath) {
    throw new Error('torlnk is not installed. Run "npm install torlnk" first.');
  }

  const incomingDir = resolveIncomingDir(paths);
  const stagingDir = resolveStagingDir(paths);
  targetIncomingDir = incomingDir;

  // If our managed child is running with a different stagingDir, restart cleanly.
  if (managedChild && !managedChild.killed && managedStagingDir && managedStagingDir !== stagingDir) {
    try {
      managedChild.kill();
    } catch {
      /* ignore */
    }
    managedChild = null;
    managedStagingDir = null;
    await sleep(500);
  }

  if (await isTorlnkServeHealthy(3000)) {
    managedStagingDir = managedStagingDir || stagingDir;
    lastDaemonError = null;
    consecutiveHealthFails = 0;
    if (!healthySinceMs) healthySinceMs = Date.now();
    startSupervisor();
    return { started: false, downloadDir: incomingDir, stagingDir };
  }

  // If port 9161 is already bound, wait briefly in case it's starting up;
  // if wedged and matches our recorded PID, safely terminate only our stale child.
  if (await isTcpPortOpen(TORLNK_HOST, TORLNK_PORT)) {
    for (let i = 0; i < 10; i += 1) {
      await sleep(350);
      if (await isTorlnkServeHealthy(2000)) {
        managedStagingDir = managedStagingDir || stagingDir;
        lastDaemonError = null;
        consecutiveHealthFails = 0;
        if (!healthySinceMs) healthySinceMs = Date.now();
        startSupervisor();
        return { started: false, downloadDir: incomingDir, stagingDir };
      }
    }

    const oldPid = readRecordedPid(paths);
    if (oldPid && tryKillPid(oldPid)) {
      logActivity('warn', 'torlnk', `Recovered unresponsive torlnk serve process (PID ${oldPid}) on port ${TORLNK_PORT}`);
      writeRecordedPid(paths, null);
      await sleep(700);
    }

    if (await isTcpPortOpen(TORLNK_HOST, TORLNK_PORT)) {
      throw new Error(
        `Port ${TORLNK_HOST}:${TORLNK_PORT} is already in use by another unresponsive process. Close it or set NEWFLIX_TORLNK_PORT.`,
      );
    }
  }

  lastDaemonError = null;
  // Always download into fast local SSD stagingDir with --seed-time 1s + --no-playlist.
  const args = [
    cliPath,
    'serve',
    '--host',
    TORLNK_HOST,
    '--port',
    String(TORLNK_PORT),
    '--to',
    stagingDir,
    '--seed-time',
    '1s',
    '--no-playlist',
  ];

  const child = spawn(process.execPath, args, {
    cwd: getProjectRoot(),
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      TORLINK_NO_PLAYLIST: '1',
    },
  });

  managedChild = child;
  managedStagingDir = stagingDir;
  if (child.pid) writeRecordedPid(paths, child.pid);
  let sawAddrInUse = false;

  child.stderr?.on('data', (buf: Buffer) => {
    const text = buf.toString('utf8').trim();
    if (!text) return;
    if (text.includes('EADDRINUSE')) {
      sawAddrInUse = true;
    }
    lastDaemonError = text.slice(0, 300);
  });

  child.on('exit', (code) => {
    if (managedChild === child) {
      managedChild = null;
      healthySinceMs = 0;
      writeRecordedPid(paths, null);
      if (!shuttingDown && !sawAddrInUse) {
        if (code && code !== 0) {
          lastDaemonError = lastDaemonError || `torlnk serve exited with code ${code}`;
          logActivity('warn', 'torlnk', `torlnk serve exited unexpectedly (code ${code}) — scheduling auto-restart`);
        }
        scheduleDaemonRestart();
      }
    }
  });

  for (let i = 0; i < 30; i += 1) {
    await sleep(250);
    if (await isTorlnkServeHealthy(1500)) {
      lastDaemonError = null;
      consecutiveHealthFails = 0;
      restartAttempts = 0;
      healthySinceMs = Date.now();
      logActivity(
        'info',
        'torlnk',
        `Started local torlnk serve on ${TORLNK_BASE_URL} (downloads to ${stagingDir}, then copied into Movies / TV; never-seed enforced)`,
      );
      startSupervisor();
      void rehydrateIncompleteTorlnkJobs();
      return { started: true, downloadDir: incomingDir, stagingDir };
    }
    if (!managedChild) break;
  }

  if (sawAddrInUse && (await isTorlnkServeHealthy(2500))) {
    lastDaemonError = null;
    consecutiveHealthFails = 0;
    restartAttempts = 0;
    healthySinceMs = Date.now();
    startSupervisor();
    return { started: false, downloadDir: incomingDir, stagingDir };
  }

  throw new Error(lastDaemonError || 'torlnk serve did not respond on /health within 7.5s');
}

/**
 * Call whenever Admin -> Settings updates folder paths so completed torlnk transfers
 * route to the new incoming folder immediately and staging follows DB location.
 */
export function syncTorlnkPaths(paths: AppPaths): void {
  currentPaths = paths;
  const newIncoming = resolveIncomingDir(paths);
  const newStaging = resolveStagingDir(paths);
  targetIncomingDir = newIncoming;

  if (managedChild && !managedChild.killed && managedStagingDir && managedStagingDir !== newStaging) {
    logActivity('info', 'torlnk', `Staging path changed (${managedStagingDir} -> ${newStaging}); restarting torlnk serve`);
    void ensureTorlnkServe(paths).catch(() => {});
  }
}

export function stopManagedTorlnkServe(): void {
  shuttingDown = true;
  if (supervisorTimer) {
    clearInterval(supervisorTimer);
    supervisorTimer = null;
  }
  if (restartBackoffTimer) {
    clearTimeout(restartBackoffTimer);
    restartBackoffTimer = null;
  }
  if (managedChild && !managedChild.killed) {
    try {
      managedChild.kill();
    } catch {
      /* ignore shutdown errors */
    }
  }
  if (currentPaths) writeRecordedPid(currentPaths, null);
  managedChild = null;
  managedStagingDir = null;
}

/*
 * Staging -> NAS moves copy multi-GB files across SMB. Every filesystem call here
 * must be async (libuv threadpool) — a single sync copy freezes the whole server
 * for minutes, which is what made admin and Fire TV look "crashed".
 */
async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

/** Staged items that could not be added to the library: staging entry name → last attempt. */
const stagingImportFailures = new Map<string, number>();
const STAGING_RETRY_MS = 6 * 60 * 60 * 1000;

async function listStagedVideos(srcPath: string): Promise<string[]> {
  const st = await stat(srcPath);
  if (st.isFile()) return isVideoFile(srcPath) ? [srcPath] : [];
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile() && isVideoFile(full)) found.push(full);
    }
  };
  await walk(srcPath, 0);
  return found;
}

/**
 * Finished torlnk item on the local SSD: verify each video, copy it once straight
 * into the Movies/TV library and catalogue it. Anything that fails stays in staging.
 */
async function importStagedEntry(srcPath: string): Promise<{ ok: boolean; message: string }> {
  const paths = currentPaths;
  if (!paths) return { ok: false, message: 'Folder paths not loaded yet' };
  const videos = await listStagedVideos(srcPath);
  if (!videos.length) return { ok: false, message: 'No video file found' };

  const imported: string[] = [];
  const failures: string[] = [];
  for (const video of videos) {
    const kind = parseEpisodeFilename(video) ? 'episode' : 'movie';
    let reason: string | null = null;
    try {
      const health = await verifyMediaFile(video);
      if (!health.ok) {
        reason = health.reason;
      } else {
        const result = kind === 'episode'
          ? await importEpisodeFromFile(paths, video, { copyIntoLibrary: true, moveSource: true, verifyMedia: false })
          : await importMovieFromFile(paths, video, { organiseIntoLibrary: true, moveSource: true, verifyMedia: false });
        if (result.ok) imported.push(result.message);
        else reason = result.message;
      }
    } catch (err) {
      reason = err instanceof Error ? err.message : String(err);
    }
    if (reason) {
      failures.push(`${path.basename(video)}: ${reason}`);
      recordImportFailure(video, kind, `Finished torlnk download kept on the PC: ${reason}`);
    } else {
      clearImportFailure(video);
    }
  }

  if (failures.length) return { ok: false, message: failures.join('; ') };
  await safeRm(srcPath, { recursive: true, force: true }).catch(() => {});
  return { ok: true, message: imported.join('; ') };
}

function reportStagedImport(entryName: string, label: string, srcPath: string, result: { ok: boolean; message: string }): void {
  if (result.ok) {
    stagingImportFailures.delete(entryName);
    logActivity('info', 'torlnk', `Added to library: ${label}`, { detail: result.message });
    return;
  }
  stagingImportFailures.set(entryName, Date.now());
  logActivity('warn', 'torlnk', `Finished download kept on the PC, not added to library: ${label}`, {
    reason: result.message,
    path: srcPath,
  });
}

async function findMatchingStagingEntry(stagingDir: string, itemName: string): Promise<string | null> {
  if (!stagingDir || !itemName) return null;
  const direct = path.join(stagingDir, itemName);
  if (await pathExists(direct)) return direct;

  const normTarget = normalizeTitleKey(itemName);
  try {
    for (const entry of await readdir(stagingDir)) {
      if (entry.endsWith('.picsee-part')) continue;
      if (entry.toLowerCase() === itemName.toLowerCase()) {
        return path.join(stagingDir, entry);
      }
      if (normTarget && normalizeTitleKey(entry) === normTarget) {
        return path.join(stagingDir, entry);
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/** Copies to the NAS run one at a time so they never saturate SMB or the threadpool. */
let moveQueue: Promise<unknown> = Promise.resolve();
function enqueueMove<T>(task: () => Promise<T>): Promise<T> {
  const run = moveQueue.then(task, task);
  moveQueue = run.catch(() => {});
  return run;
}

async function transferCompletedItemFromStaging(id: string, name: string): Promise<void> {
  if (!managedStagingDir) return;
  if (movingJobIds.has(id)) return;
  movingJobIds.add(id);
  movingJobNames.set(id, name || id);
  updateTorlnkJobStatus(id, 'moving', 100, null);

  try {
    // Brief settle delay so Windows releases the last handle after torlnk removes the torrent.
    await sleep(600);
    const stagingDir = managedStagingDir;
    if (!stagingDir) return;
    const srcPath = await findMatchingStagingEntry(stagingDir, name);
    if (!srcPath) {
      updateTorlnkJobStatus(id, 'completed', 100, null);
      return;
    }
    const result = await enqueueMove(() => importStagedEntry(srcPath));
    reportStagedImport(path.basename(srcPath), name, srcPath, result);
    updateTorlnkJobStatus(id, 'completed', 100, result.ok ? null : `Not added to library: ${result.message}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logActivity('warn', 'torlnk', `Finished download kept on the PC, not added to library: ${name}`, { reason: msg });
    updateTorlnkJobStatus(id, 'completed', 100, `Not added to library: ${msg}`);
  } finally {
    movingJobIds.delete(id);
    movingJobNames.delete(id);
  }
}

let sweepInFlight = false;

/**
 * Sweep any leftover completed files in local SSD staging once torlnk has zero active downloads.
 * Runs in the background; the supervisor never waits on it.
 */
async function sweepIdleStagingOrphans(): Promise<void> {
  const stagingDir = managedStagingDir;
  if (!stagingDir || sweepInFlight) return;
  if (movingJobIds.size > 0 || activeTorlnkNames.size > 0) return;
  // A job still marked downloading may just not be re-added to torlnk yet (e.g. after a restart).
  const unfinished = listIncompleteTorlnkJobs()
    .map((job) => normalizeTitleKey(job.name || ''))
    .filter(Boolean);

  sweepInFlight = true;
  try {
    const now = Date.now();
    for (const entry of await readdir(stagingDir)) {
      if (entry.endsWith('.picsee-part') || entry.startsWith('.')) continue;
      const key = normalizeTitleKey(entry);
      if (unfinished.some((job) => job === key || key.includes(job) || job.includes(key))) continue;
      const failedAt = stagingImportFailures.get(entry);
      if (failedAt && now - failedAt < STAGING_RETRY_MS) continue;
      const fullPath = path.join(stagingDir, entry);
      try {
        const st = await stat(fullPath);
        if (now - st.mtimeMs < 60_000) continue;
        const result = await enqueueMove(() => importStagedEntry(fullPath));
        reportStagedImport(entry, entry, fullPath, result);
      } catch {
        stagingImportFailures.set(entry, Date.now());
      }
    }
  } catch {
    /* staging dir missing or unreadable */
  } finally {
    sweepInFlight = false;
  }
}

type RawBrowseEntry = {
  infoHash: string;
  name: string;
  sizeBytes: number;
  seeders: number;
  leechers: number;
  numFiles: number;
  source: string;
  magnet: string;
  added?: number;
};

function buildMagnet(infoHash: string, name: string): string {
  const hash = infoHash.trim().toLowerCase();
  const tr = TORLNK_DEFAULT_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name)}${tr}`;
}

async function searchTpbApi(query: string, category: 'movies' | 'tv'): Promise<RawBrowseEntry[]> {
  const catCode = category === 'movies' ? '207' : '208';
  const sourceId = category === 'movies' ? 'tpb-movies' : 'tpb-tv';
  const url = `https://apibay.org/q.php?q=${encodeURIComponent(query)}&cat=${catCode}`;
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`TPB returned ${res.status}`);
  const rows = (await res.json()) as Array<{
    id?: string;
    info_hash?: string;
    name?: string;
    size?: string | number;
    seeders?: string | number;
    leechers?: string | number;
    num_files?: string | number;
    added?: string | number;
  }>;
  if (!Array.isArray(rows)) return [];
  const items: RawBrowseEntry[] = [];
  for (const row of rows) {
    const hash = String(row.info_hash || '').trim().toLowerCase();
    if (!hash || hash === '0000000000000000000000000000000000000000' || row.id === '0') continue;
    const name = String(row.name || 'Unknown').trim();
    items.push({
      infoHash: hash,
      name,
      sizeBytes: Number(row.size) || 0,
      seeders: Number(row.seeders) || 0,
      leechers: Number(row.leechers) || 0,
      numFiles: Math.max(1, Number(row.num_files) || 1),
      source: sourceId,
      magnet: buildMagnet(hash, name),
      added: Number(row.added) || undefined,
    });
  }
  return items;
}

async function searchYtsApi(query: string): Promise<RawBrowseEntry[]> {
  let lastErr: unknown = new Error('YTS unreachable');
  for (const domain of YTS_DOMAINS) {
    try {
      const res = await fetch(
        `https://${domain}/api/v2/list_movies.json?query_term=${encodeURIComponent(query)}&limit=50&sort_by=seeds`,
        {
          headers: { 'User-Agent': 'torlink/1.12' },
          signal: AbortSignal.timeout(7000),
        },
      );
      if (!res.ok) {
        lastErr = new Error(`YTS returned ${res.status}`);
        continue;
      }
      const data = (await res.json()) as {
        data?: {
          movies?: Array<{
            title_long?: string;
            title?: string;
            torrents?: Array<{
              hash?: string;
              quality?: string;
              type?: string;
              size_bytes?: number;
              seeds?: number;
              peers?: number;
              date_uploaded_unix?: number;
            }>;
          }>;
        };
      };
      const items: RawBrowseEntry[] = [];
      for (const movie of data.data?.movies ?? []) {
        const baseTitle = movie.title_long || movie.title || 'Unknown';
        for (const t of movie.torrents ?? []) {
          const hash = String(t.hash || '').trim().toLowerCase();
          if (!hash) continue;
          const label = [baseTitle, t.quality, t.type].filter(Boolean).join(' ');
          items.push({
            infoHash: hash,
            name: label,
            sizeBytes: Number(t.size_bytes) || 0,
            seeders: Number(t.seeds) || 0,
            leechers: Number(t.peers) || 0,
            numFiles: 1,
            source: 'yts',
            magnet: buildMagnet(hash, label),
            added: Number(t.date_uploaded_unix) || undefined,
          });
        }
      }
      return items;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('YTS unreachable');
}

async function searchTorlnkViaCliFallback(
  query: string,
  category: TorlnkCategory,
  timeoutSec: number,
): Promise<{
  sources: Record<string, TorlnkSourceReport>;
  failedSources: Array<{ name: string; error: string }>;
  entries: RawBrowseEntry[];
}> {
  const cliPath = resolveTorlnkCliPath();
  if (!cliPath) {
    throw new Error('torlnk is not installed in node_modules. Run "npm install torlnk" first.');
  }

  const args = [cliPath, 'search', query, '--timeout', `${timeoutSec}s`];
  if (category === 'movies' || category === 'tv') {
    args.push('--category', category);
  }

  let stdoutText = '';
  try {
    const res = await execFileAsync(process.execPath, args, {
      cwd: getProjectRoot(),
      encoding: 'utf8',
      windowsHide: true,
      timeout: (timeoutSec + 6) * 1000,
      maxBuffer: 8 * 1024 * 1024,
    });
    stdoutText = res.stdout || '';
  } catch (error) {
    const err = error as Error & { stdout?: string; stderr?: string; killed?: boolean };
    if (err.stdout && err.stdout.trim().startsWith('{')) {
      stdoutText = err.stdout;
    } else if (err.killed) {
      throw new Error(`Search timed out after ${timeoutSec}s. Try again or narrow your query.`);
    } else {
      throw new Error((err.stderr || err.message || 'torlnk search failed').trim().slice(0, 260));
    }
  }

  const jsonStart = stdoutText.indexOf('{');
  if (jsonStart < 0) {
    throw new Error('torlnk search returned unexpected output (no JSON found).');
  }

  const parsed = JSON.parse(stdoutText.slice(jsonStart)) as {
    sources?: Record<string, TorlnkSourceReport>;
    results?: Array<{
      infoHash?: string;
      name?: string;
      sizeBytes?: number;
      seeders?: number;
      leechers?: number;
      numFiles?: number;
      source?: string;
      magnet?: string;
      link?: string;
      added?: number;
    }>;
  };

  const sources = parsed.sources ?? {};
  const failedSources = Object.entries(sources)
    .filter(([, s]) => !s.ok)
    .map(([name, s]) => ({ name, error: s.error || s.code || 'Unavailable' }));

  const entries: RawBrowseEntry[] = [];
  for (const item of parsed.results ?? []) {
    const name = String(item.name || '').trim();
    const hash = String(item.infoHash || '').trim().toLowerCase();
    const magnet = item.magnet || (hash ? buildMagnet(hash, name) : '');
    if (!name || (!magnet && !item.link)) continue;
    entries.push({
      infoHash: hash,
      name,
      sizeBytes: Number(item.sizeBytes) || 0,
      seeders: Number(item.seeders) || 0,
      leechers: Number(item.leechers) || 0,
      numFiles: Number(item.numFiles) || 1,
      source: String(item.source || 'torlnk'),
      magnet,
      added: typeof item.added === 'number' ? item.added : undefined,
    });
  }
  return { sources, failedSources, entries };
}

export async function searchTorlnk(options: {
  query: string;
  category?: string;
  timeoutSec?: number;
}): Promise<TorlnkSearchResponse> {
  const query = String(options.query || '').trim();
  if (!query) {
    throw new Error('Please enter a search query.');
  }

  const category: TorlnkCategory =
    options.category === 'movies' || options.category === 'tv' ? options.category : 'all';
  const timeoutSec = Math.max(5, Math.min(35, Math.round(Number(options.timeoutSec) || 15)));
  const cacheKey = `${category}::${query.toLowerCase()}`;

  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.at < SEARCH_CACHE_TTL_MS) {
    const libIndex = buildLibraryIndex();
    const refreshedResults = cached.response.results.map((item) => {
      const match = checkLibraryMatch(item.name, category, libIndex);
      return {
        ...item,
        inLibrary: match.inLibrary,
        libraryStatus: match.libraryStatus,
        libraryMatch: match.libraryMatch,
      };
    });
    return { ...cached.response, durationMs: 0, results: refreshedResults };
  }

  const pending = searchInFlight.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<TorlnkSearchResponse> => {
    const startedAt = Date.now();
    const tasks: Array<{ name: string; run: () => Promise<RawBrowseEntry[]> }> =
      category === 'movies'
        ? [
            { name: 'tpb-movies', run: () => searchTpbApi(query, 'movies') },
            { name: 'yts', run: () => searchYtsApi(query) },
          ]
        : category === 'tv'
          ? [{ name: 'tpb-tv', run: () => searchTpbApi(query, 'tv') }]
          : [
              { name: 'tpb-movies', run: () => searchTpbApi(query, 'movies') },
              { name: 'tpb-tv', run: () => searchTpbApi(query, 'tv') },
              { name: 'yts', run: () => searchYtsApi(query) },
            ];

    const settled = await Promise.allSettled(tasks.map((t) => t.run()));
    const sources: Record<string, TorlnkSourceReport> = {};
    const failedSources: Array<{ name: string; error: string }> = [];
    const byHash = new Map<string, RawBrowseEntry>();

    settled.forEach((outcome, idx) => {
      const name = tasks[idx].name;
      if (outcome.status === 'fulfilled') {
        sources[name] = { ok: true, count: outcome.value.length, error: null, code: null };
        for (const entry of outcome.value) {
          const key = entry.infoHash || entry.name.toLowerCase();
          const prev = byHash.get(key);
          if (!prev || entry.seeders > prev.seeders) {
            byHash.set(key, entry);
          }
        }
      } else {
        const msg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        sources[name] = { ok: false, count: 0, error: msg, code: 'error' };
        failedSources.push({ name, error: msg });
      }
    });

    // Only spawn the external torlnk CLI if all direct fast APIs returned nothing or errored.
    if (byHash.size === 0) {
      try {
        const fallback = await searchTorlnkViaCliFallback(query, category, timeoutSec);
        Object.assign(sources, fallback.sources);
        for (const entry of fallback.entries) {
          const key = entry.infoHash || entry.name.toLowerCase();
          const prev = byHash.get(key);
          if (!prev || entry.seeders > prev.seeders) {
            byHash.set(key, entry);
          }
        }
      } catch {
        /* keep direct API error report */
      }
    }

    const libIndex = buildLibraryIndex();
    const results: TorlnkSearchItem[] = [...byHash.values()]
      .map((item) => {
        const match = checkLibraryMatch(item.name, category, libIndex);
        return {
          infoHash: item.infoHash,
          name: item.name,
          sizeBytes: item.sizeBytes,
          seeders: item.seeders,
          leechers: item.leechers,
          numFiles: item.numFiles,
          source: item.source,
          magnet: item.magnet,
          added: item.added,
          inLibrary: match.inLibrary,
          libraryStatus: match.libraryStatus,
          libraryMatch: match.libraryMatch,
        };
      })
      .sort((a, b) => b.seeders - a.seeders || b.sizeBytes - a.sizeBytes);

    const response: TorlnkSearchResponse = {
      query,
      category,
      count: results.length,
      durationMs: Date.now() - startedAt,
      sources,
      failedSources,
      results,
    };

    if (results.length > 0) {
      searchCache.set(cacheKey, { at: Date.now(), response });
      if (searchCache.size > 40) {
        const oldestKey = searchCache.keys().next().value;
        if (oldestKey) searchCache.delete(oldestKey);
      }
    }

    return response;
  })();

  searchInFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    searchInFlight.delete(cacheKey);
  }
}

async function fetchTpbTop100(category: 'movies' | 'tv'): Promise<RawBrowseEntry[]> {
  const url =
    category === 'movies'
      ? 'https://apibay.org/precompiled/data_top100_207.json'
      : 'https://apibay.org/precompiled/data_top100_208.json';
  const sourceId = category === 'movies' ? 'tpb-movies' : 'tpb-tv';
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`TPB returned ${res.status}`);
  const rows = (await res.json()) as Array<{
    id?: string;
    info_hash?: string;
    name?: string;
    size?: string | number;
    seeders?: string | number;
    leechers?: string | number;
    num_files?: string | number;
    added?: string | number;
  }>;
  if (!Array.isArray(rows)) return [];
  const items: RawBrowseEntry[] = [];
  for (const row of rows) {
    const hash = String(row.info_hash || '').trim().toLowerCase();
    if (!hash || hash === '0000000000000000000000000000000000000000' || row.id === '0') continue;
    const name = String(row.name || 'Unknown').trim();
    items.push({
      infoHash: hash,
      name,
      sizeBytes: Number(row.size) || 0,
      seeders: Number(row.seeders) || 0,
      leechers: Number(row.leechers) || 0,
      numFiles: Math.max(1, Number(row.num_files) || 1),
      source: sourceId,
      magnet: buildMagnet(hash, name),
      added: Number(row.added) || undefined,
    });
  }
  return items;
}

async function fetchYtsLatestMovies(): Promise<RawBrowseEntry[]> {
  let lastErr: unknown = new Error('YTS unreachable');
  for (const domain of YTS_DOMAINS) {
    try {
      const res = await fetch(
        `https://${domain}/api/v2/list_movies.json?limit=50&sort_by=date_added`,
        {
          headers: { 'User-Agent': 'torlink/1.12' },
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!res.ok) {
        lastErr = new Error(`YTS returned ${res.status}`);
        continue;
      }
      const data = (await res.json()) as {
        data?: {
          movies?: Array<{
            title_long?: string;
            title?: string;
            torrents?: Array<{
              hash?: string;
              quality?: string;
              type?: string;
              size_bytes?: number;
              seeds?: number;
              peers?: number;
              date_uploaded_unix?: number;
            }>;
          }>;
        };
      };
      const items: RawBrowseEntry[] = [];
      for (const movie of data.data?.movies ?? []) {
        const baseTitle = movie.title_long || movie.title || 'Unknown';
        for (const t of movie.torrents ?? []) {
          const hash = String(t.hash || '').trim().toLowerCase();
          if (!hash) continue;
          const label = [baseTitle, t.quality, t.type].filter(Boolean).join(' ');
          items.push({
            infoHash: hash,
            name: label,
            sizeBytes: Number(t.size_bytes) || 0,
            seeders: Number(t.seeds) || 0,
            leechers: Number(t.peers) || 0,
            numFiles: 1,
            source: 'yts',
            magnet: buildMagnet(hash, label),
            added: Number(t.date_uploaded_unix) || undefined,
          });
        }
      }
      return items;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('YTS unreachable');
}

async function fetchEztvLatestTv(): Promise<RawBrowseEntry[]> {
  const res = await fetch('https://eztvx.to/api/get-torrents?limit=100&page=1', {
    headers: { 'User-Agent': 'torlink/1.12' },
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`EZTV returned ${res.status}`);
  const data = (await res.json()) as {
    torrents?: Array<{
      hash?: string;
      filename?: string;
      title?: string;
      magnet_url?: string;
      size_bytes?: string | number;
      seeds?: number;
      peers?: number;
      date_released_unix?: number;
    }>;
  };
  const items: RawBrowseEntry[] = [];
  for (const row of data.torrents ?? []) {
    const hash = String(row.hash || '').trim().toLowerCase();
    const name = String(row.filename || row.title || '').trim();
    if (!hash || !name) continue;
    items.push({
      infoHash: hash,
      name,
      sizeBytes: Number(row.size_bytes) || 0,
      seeders: Number(row.seeds) || 0,
      leechers: Number(row.peers) || 0,
      numFiles: 1,
      source: 'eztv',
      magnet: row.magnet_url || buildMagnet(hash, name),
      added: Number(row.date_released_unix) || undefined,
    });
  }
  return items;
}

export async function browseTorlnkTop(
  categoryInput: string,
  refresh = false,
): Promise<TorlnkSearchResponse> {
  const category: 'movies' | 'tv' = categoryInput === 'tv' ? 'tv' : 'movies';
  const cached = topCache.get(category);
  const libIndex = buildLibraryIndex();
  if (!refresh && cached && Date.now() - cached.at < TOP_CACHE_TTL_MS) {
    const refreshedResults = cached.response.results.map((item) => {
      const match = checkLibraryMatch(item.name, category, libIndex);
      return {
        ...item,
        inLibrary: match.inLibrary,
        libraryStatus: match.libraryStatus,
        libraryMatch: match.libraryMatch,
      };
    });
    return { ...cached.response, durationMs: 0, results: refreshedResults };
  }

  const startedAt = Date.now();
  const tasks: Array<{ name: string; run: () => Promise<RawBrowseEntry[]> }> =
    category === 'movies'
      ? [
          { name: 'tpb-movies', run: () => fetchTpbTop100('movies') },
          { name: 'yts', run: () => fetchYtsLatestMovies() },
        ]
      : [
          { name: 'tpb-tv', run: () => fetchTpbTop100('tv') },
          { name: 'eztv', run: () => fetchEztvLatestTv() },
        ];

  const settled = await Promise.allSettled(tasks.map((t) => t.run()));
  const sources: Record<string, TorlnkSourceReport> = {};
  const failedSources: Array<{ name: string; error: string }> = [];
  const byHash = new Map<string, RawBrowseEntry>();

  settled.forEach((outcome, idx) => {
    const name = tasks[idx].name;
    if (outcome.status === 'fulfilled') {
      sources[name] = { ok: true, count: outcome.value.length, error: null, code: null };
      for (const entry of outcome.value) {
        const prev = byHash.get(entry.infoHash);
        if (!prev || entry.seeders > prev.seeders) {
          byHash.set(entry.infoHash, entry);
        }
      }
    } else {
      const msg = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      sources[name] = { ok: false, count: 0, error: msg, code: 'error' };
      failedSources.push({ name, error: msg });
    }
  });

  const results: TorlnkSearchItem[] = [...byHash.values()]
    .map((item) => {
      const match = checkLibraryMatch(item.name, category, libIndex);
      return {
        ...item,
        inLibrary: match.inLibrary,
        libraryStatus: match.libraryStatus,
        libraryMatch: match.libraryMatch,
      };
    })
    .sort((a, b) => b.seeders - a.seeders || b.sizeBytes - a.sizeBytes)
    .slice(0, 120);

  const response: TorlnkSearchResponse = {
    query: category === 'movies' ? 'Top Movies' : 'Top TV Shows',
    category,
    count: results.length,
    durationMs: Date.now() - startedAt,
    sources,
    failedSources,
    results,
  };

  if (results.length > 0) {
    topCache.set(category, { at: Date.now(), response });
  }
  return response;
}

function annotateDownloadItems(items: RawTorlnkDownload[]): RawTorlnkDownload[] {
  const now = Date.now();
  const seenKeys = new Set<string>();

  const annotated = items.map((item) => {
    const key = String(item.id || item.infoHash || item.name || '');
    seenKeys.add(key);
    const statusLower = String(item.status || 'downloading').toLowerCase();
    const progress = Number(item.progress ?? 0);
    const peers = Number(item.peers ?? 0);
    const speed = Number(item.speed ?? 0);

    const prev = progressWatch.get(key);
    if (!prev || prev.progress !== progress || speed > 0 || statusLower !== 'downloading') {
      progressWatch.set(key, { progress, at: now });
    }
    const unchangedMs = now - (progressWatch.get(key)?.at ?? now);
    const stalled =
      statusLower === 'downloading' &&
      peers === 0 &&
      speed === 0 &&
      unchangedMs >= STALL_THRESHOLD_MS;

    return {
      ...item,
      stalled,
      stalledSec: stalled ? Math.round(unchangedMs / 1000) : 0,
      moving: movingJobIds.has(key),
    };
  });

  // Also surface items currently being copied from local SSD staging into the library
  for (const [id, name] of movingJobNames.entries()) {
    if (!seenKeys.has(id)) {
      annotated.push({
        id,
        infoHash: id,
        name,
        status: 'moving',
        progress: 100,
        peers: 0,
        speed: 0,
        moving: true,
        stalled: false,
        stalledSec: 0,
      });
    }
  }

  for (const key of progressWatch.keys()) {
    if (!seenKeys.has(key)) progressWatch.delete(key);
  }

  return annotated;
}

async function fetchTorlnkDownloadsFresh(): Promise<TorlnkDownloadsSnapshot> {
  const downloadDir = targetIncomingDir || managedStagingDir;
  if (!(await isTorlnkServeHealthy(3000))) {
    activeTorlnkNames = new Set<string>();
    return { serving: false, downloadDir, stagingDir: managedStagingDir, items: [], seeds: [] };
  }
  const res = await fetch(`${TORLNK_BASE_URL}/downloads`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    return { serving: true, downloadDir, stagingDir: managedStagingDir, items: [], seeds: [] };
  }
  const body = (await res.json()) as {
    downloads?: RawTorlnkDownload[];
    seeds?: RawTorlnkDownload[];
  };
  const rawItems = Array.isArray(body.downloads) ? body.downloads : [];
  const seeds = Array.isArray(body.seeds) ? body.seeds : [];
  const items = annotateDownloadItems(rawItems);

  activeTorlnkNames = new Set(
    rawItems
      .filter((item) => {
        const s = String(item.status || '').toLowerCase();
        return s !== 'done' && s !== 'complete' && s !== 'finished';
      })
      .map((item) => String(item.name || '').trim().toLowerCase())
      .filter(Boolean),
  );

  return {
    serving: true,
    downloadDir,
    stagingDir: managedStagingDir,
    items,
    seeds,
  };
}

export async function getTorlnkDownloads(options?: { force?: boolean }): Promise<TorlnkDownloadsSnapshot> {
  if (!options?.force && downloadsCache && Date.now() - downloadsCache.at < DOWNLOADS_CACHE_TTL_MS) {
    return downloadsCache.data;
  }
  if (downloadsInFlight) return downloadsInFlight;
  downloadsInFlight = fetchTorlnkDownloadsFresh()
    .then((data) => {
      downloadsCache = { at: Date.now(), data };
      return data;
    })
    .finally(() => {
      downloadsInFlight = null;
    });
  return downloadsInFlight;
}

export type SafeTorlnkAction = 'pause' | 'resume' | 'stop-seed' | 'remove' | 'retry';

/**
 * After Stop & Remove: wipe leftover pieces from SSD staging and incoming,
 * and drop any tiny catalogue stub created from a half-imported file.
 */
async function wipeRemovedDownloadBits(
  paths: AppPaths,
  jobName: string | null | undefined,
): Promise<string[]> {
  const removed: string[] = [];
  const stagingDir = managedStagingDir || resolveStagingDir(paths);
  const roots = [stagingDir, ...(paths.downloadWatchFolders || [])].filter(Boolean);
  const candidates = new Set<string>();

  if (jobName) {
    for (const root of roots) {
      try {
        const match = await findMatchingStagingEntry(root, jobName);
        if (match) candidates.add(path.resolve(match));
      } catch {
        /* ignore */
      }
      candidates.add(path.resolve(path.join(root, jobName)));
    }
  }

  for (const candidate of candidates) {
    const root = roots.find((r) => isUnderDirectory(candidate, r));
    if (!root) continue;
    if (path.resolve(candidate).toLowerCase() === path.resolve(root).toLowerCase()) continue;
    try {
      await access(candidate);
    } catch {
      continue;
    }
    try {
      await safeRm(candidate, { recursive: true, force: true });
      removed.push(candidate);
    } catch (error) {
      logActivity('warn', 'torlnk', `Could not delete leftover download bits: ${candidate}`, {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Clear processing-queue rows for wiped paths
  try {
    const db = getDb();
    for (const fp of removed) {
      db.prepare(`DELETE FROM processing_queue WHERE LOWER(source_path) = LOWER(?)`).run(fp);
      db.prepare(
        `DELETE FROM processing_queue WHERE LOWER(source_path) LIKE LOWER(?)`,
      ).run(`${fp}${path.sep}%`);
    }
  } catch {
    /* ignore */
  }

  // If a discarded download already spawned a tiny catalogue stub, remove that too.
  if (jobName) {
    try {
      scrubCatalogueStubForRelease(paths, jobName);
    } catch {
      /* ignore */
    }
  }

  if (removed.length) {
    logActivity('info', 'torlnk', `Stop & Remove wiped leftover download bits for "${jobName || 'download'}"`, {
      removed,
    });
  }
  return removed;
}

export function scrubCatalogueStubForRelease(paths: AppPaths, releaseName: string): void {
  const db = getDb();
  const parsedEp = parseEpisodeFilename(`${releaseName}.mkv`);
  if (parsedEp?.showTitle) {
    const row = db
      .prepare(
        `SELECT e.id, e.file_size, e.runtime_minutes
         FROM episodes e
         JOIN series s ON s.id = e.series_id
         WHERE LOWER(s.title) = LOWER(?)
           AND e.season_number = ?
           AND e.episode_number = ?
         LIMIT 1`,
      )
      .get(parsedEp.showTitle, parsedEp.season, parsedEp.episode) as
      | { id: number; file_size: number | null; runtime_minutes: number | null }
      | undefined;
    if (row) {
      const size = Number(row.file_size) || 0;
      const runtimeMin = Number(row.runtime_minutes) || 0;
      const tiny =
        (runtimeMin >= 20 && size > 0 && size < 50 * 1024 * 1024) ||
        (runtimeMin >= 20 && size > 0 && size / (runtimeMin * 60) < 40_000) ||
        size <= 0;
      if (tiny) {
        deleteEpisode(paths, row.id, { deleteFiles: true });
      }
    }
    return;
  }

  const parsedMovie = parseMovieFilename(`${releaseName}.mkv`);
  if (!parsedMovie.title) return;
  const movie = db
    .prepare(
      `SELECT id, file_size, runtime_minutes FROM movies WHERE LOWER(title) = LOWER(?) LIMIT 1`,
    )
    .get(parsedMovie.title) as
    | { id: number; file_size: number | null; runtime_minutes: number | null }
    | undefined;
  if (!movie) return;
  const size = Number(movie.file_size) || 0;
  const runtimeMin = Number(movie.runtime_minutes) || 0;
  const tiny =
    (runtimeMin >= 40 && size > 0 && size < 80 * 1024 * 1024) ||
    (runtimeMin >= 40 && size > 0 && size / (runtimeMin * 60) < 40_000);
  if (tiny) {
    deleteMovie(paths, movie.id, { deleteFiles: true });
  }
}

export async function controlTorlnkDownload(id: string, action: SafeTorlnkAction, paths?: AppPaths) {
  const allowed: SafeTorlnkAction[] = ['pause', 'resume', 'stop-seed', 'remove', 'retry'];
  if (!allowed.includes(action)) {
    throw new Error(`Disallowed torlnk action: ${action}`);
  }

  downloadsCache = null;
  const targetPaths = paths || currentPaths;

  if (action === 'retry') {
    const job = getTorlnkJobById(id);
    try {
      await controlTorlnkDownload(id, 'remove', targetPaths || undefined);
    } catch {
      /* may already be gone from torlnk */
    }
    if (!targetPaths || !job || (!job.magnet && !job.link)) {
      throw new Error('Cannot retry this download — original magnet link is not recorded.');
    }
    progressWatch.delete(id);
    return addToTorlnk(targetPaths, {
      magnet: job.magnet || undefined,
      link: job.link || undefined,
      name: job.name,
    });
  }

  const job = action === 'remove' ? getTorlnkJobById(id) : null;
  let payload: unknown = {};
  let controlFailed: string | null = null;

  try {
    const res = await fetch(`${TORLNK_BASE_URL}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action }),
      signal: AbortSignal.timeout(5000),
    });
    const text = await res.text();
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      payload = { raw: text };
    }
    if (!res.ok) {
      controlFailed = `torlnk control failed (${res.status}): ${text.slice(0, 160)}`;
    }
  } catch (error) {
    controlFailed = error instanceof Error ? error.message : String(error);
  }

  if (action === 'remove') {
    updateTorlnkJobStatus(id, 'removed');
    progressWatch.delete(id);
    // Always wipe local leftovers, even if torlnk already dropped the torrent.
    if (targetPaths) {
      const wiped = await wipeRemovedDownloadBits(targetPaths, job?.name || null);
      if (payload && typeof payload === 'object') {
        (payload as { wiped?: string[] }).wiped = wiped;
      }
    }
    if (controlFailed) {
      // Prefer cleanup success: torrent may already be gone.
      logActivity('warn', 'torlnk', `Stop & Remove: torlnk control said ${controlFailed}, local bits still wiped`);
    }
    return payload;
  }

  if (controlFailed) {
    throw new Error(controlFailed);
  }

  if (action === 'pause') {
    updateTorlnkJobStatus(id, 'paused');
  } else if (action === 'resume') {
    updateTorlnkJobStatus(id, 'downloading');
    progressWatch.delete(id);
  }

  return payload;
}

/**
 * Supervised periodic pass:
 * 1. Never kills itself on transient timeouts.
 * 2. Hard-enforces never-seed on `seeds` and completed `downloads`, then adds finished
 *    items from local SSD staging straight into the Movies/TV library.
 * 3. Recovers a wedged daemon after 3 consecutive health failures.
 */
async function runSupervisorPass(): Promise<void> {
  if (shuttingDown || supervisorBusy) return;
  supervisorBusy = true;
  try {
    const { serving, items, seeds } = await getTorlnkDownloads({ force: true });
    if (!serving) {
      consecutiveHealthFails += 1;
      const hasPendingJobs = listIncompleteTorlnkJobs().length > 0;
      if (
        consecutiveHealthFails >= HEALTH_FAIL_RESTART_THRESHOLD &&
        currentPaths &&
        (managedChild || hasPendingJobs)
      ) {
        consecutiveHealthFails = 0;
        logActivity('warn', 'torlnk', 'torlnk serve failed 3 consecutive health checks — restarting daemon');
        if (managedChild && !managedChild.killed) {
          try {
            managedChild.kill();
          } catch {
            /* ignore */
          }
          managedChild = null;
        }
        await ensureTorlnkServe(currentPaths).catch((err) => {
          lastDaemonError = err instanceof Error ? err.message : String(err);
        });
      }
      return;
    }

    consecutiveHealthFails = 0;
    if (healthySinceMs && Date.now() - healthySinceMs > 30_000) {
      restartAttempts = 0;
    }

    // 1. Immediately stop & remove anything that entered the `seeds` list
    for (const seed of seeds) {
      const id = seed.id || seed.infoHash;
      if (!id) continue;
      const itemName = seed.name || id;
      try {
        await controlTorlnkDownload(id, 'stop-seed');
      } catch {
        /* ignore if already stopped */
      }
      try {
        await fetch(`${TORLNK_BASE_URL}/control`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, action: 'remove' }),
          signal: AbortSignal.timeout(4000),
        });
        logActivity('info', 'torlnk', `Download finished — stopped seeding and released file(s): ${itemName}`);
      } catch {
        /* ignore if already removed */
      }
      void transferCompletedItemFromStaging(id, itemName);
    }

    // 2. Handle items in `downloads` that reached 100% / done / seeding, and sync job progress
    for (const item of items) {
      if (item.moving) continue;
      const id = item.id || item.infoHash;
      if (!id) continue;
      const itemName = item.name || id;
      const statusStr = String(item.status || '').toLowerCase();
      const progressPct = Number(item.progress ?? 0);
      const isComplete =
        statusStr === 'done' ||
        statusStr === 'complete' ||
        statusStr === 'finished' ||
        statusStr === 'seeding' ||
        (statusStr !== 'downloading' && progressPct >= 100);

      if (isComplete) {
        try {
          await controlTorlnkDownload(id, 'stop-seed');
        } catch {
          /* ignore */
        }
        try {
          await fetch(`${TORLNK_BASE_URL}/control`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id, action: 'remove' }),
            signal: AbortSignal.timeout(4000),
          });
          logActivity('info', 'torlnk', `Download finished — stopped seeding and released file(s): ${itemName}`);
        } catch {
          /* ignore */
        }
        void transferCompletedItemFromStaging(id, itemName);
      } else {
        updateTorlnkJobStatus(id, item.stalled ? 'stalled' : statusStr || 'downloading', progressPct, null);
      }
    }

    // 3. Sweep any completed files left in local SSD staging once idle
    if (!items.length && !seeds.length) {
      void sweepIdleStagingOrphans();
    }
  } catch {
    /* never crash supervisor on transient polling errors */
  } finally {
    supervisorBusy = false;
  }
}

function startSupervisor(): void {
  if (supervisorTimer || shuttingDown) return;
  supervisorTimer = setInterval(() => {
    void runSupervisorPass();
  }, SUPERVISOR_INTERVAL_MS);
}

async function postTorlnkAdd(
  paths: AppPaths,
  body: Record<string, unknown>,
  meta: { name?: string; magnet?: string | null; link?: string | null; label: string },
) {
  currentPaths = paths;
  const { downloadDir, stagingDir } = await ensureTorlnkServe(paths);

  const addOnce = async () => {
    const res = await fetch(`${TORLNK_BASE_URL}/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, seedTime: '1s' }),
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let payload: Record<string, unknown> = {};
    try {
      payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      payload = { raw: text };
    }
    return { res, text, payload };
  };

  let { res, text, payload } = await addOnce();
  // torlnk sometimes returns a WebRTC warning as a hard 400 on a cold start — retry once.
  if (
    !res.ok &&
    /webrtc peers unavailable/i.test(String(payload.error || text || ''))
  ) {
    await new Promise((r) => setTimeout(r, 400));
    ({ res, text, payload } = await addOnce());
  }

  if (!res.ok) {
    throw new Error(String(payload.error || text || `torlnk /add failed (${res.status})`));
  }

  downloadsCache = null;

  const magnet = meta.magnet || null;
  const link = meta.link || null;
  const addedId =
    (typeof payload.infoHash === 'string' && payload.infoHash) ||
    (typeof payload.id === 'string' && payload.id) ||
    (magnet ? extractInfoHashFromMagnet(magnet) : null) ||
    `job-${Date.now()}`;

  // If the torrent was already in torlnk's queue in a paused/stopped state, resume it automatically.
  if (addedId && payload.outcome === 'duplicate') {
    try {
      await controlTorlnkDownload(addedId, 'resume');
    } catch {
      /* ignore if already active */
    }
  }

  const displayName =
    meta.name ||
    (typeof payload.name === 'string' ? payload.name : null) ||
    addedId;

  upsertTorlnkJob({
    id: addedId,
    infoHash:
      typeof payload.infoHash === 'string'
        ? payload.infoHash
        : magnet
          ? extractInfoHashFromMagnet(magnet)
          : null,
    name: displayName,
    magnet,
    link,
    status: 'downloading',
    progress: 0,
    lastError: null,
  });

  startSupervisor();
  logActivity(
    'info',
    'torlnk',
    `Started download via torlnk (SSD staging, never-seed): ${meta.label || displayName}`,
  );
  return {
    ok: true,
    downloadDir,
    stagingDir,
    duplicate: payload.outcome === 'duplicate',
    result: payload,
  };
}

export async function addToTorlnk(
  paths: AppPaths,
  input: { magnet?: string; link?: string; name?: string },
) {
  const rawMagnet = String(input.magnet || '').trim();
  const link = String(input.link || '').trim();
  if (!rawMagnet && !link) {
    throw new Error('Missing magnet or torrent link.');
  }

  const magnet = rawMagnet ? enrichMagnetWithTrackers(rawMagnet) : '';
  // Always enforce seedTime: "1s" per torrent (never 0, since 0 means seed forever in torlnk!)
  const body = magnet ? { magnet } : { link };
  return postTorlnkAdd(paths, body, {
    name: input.name,
    magnet: magnet || null,
    link: link || null,
    label: input.name || magnet.slice(0, 60) || link,
  });
}

const MAX_TORRENT_BYTES = 5 * 1024 * 1024;

export async function addTorrentFileToTorlnk(
  paths: AppPaths,
  input: { torrentBase64: string; name?: string },
) {
  const raw = String(input.torrentBase64 || '').trim();
  if (!raw) throw new Error('Missing torrent file data.');

  // Strip optional data-URL prefix from the browser.
  const b64 = raw.replace(/^data:application\/x-bittorrent;base64,/i, '').replace(/^data:application\/octet-stream;base64,/i, '');
  let bytes: Buffer;
  try {
    bytes = Buffer.from(b64, 'base64');
  } catch {
    throw new Error('Invalid torrent file encoding.');
  }
  if (!bytes.length) throw new Error('Torrent file is empty.');
  if (bytes.length > MAX_TORRENT_BYTES) {
    throw new Error(`Torrent file too large (max ${Math.round(MAX_TORRENT_BYTES / 1024 / 1024)} MB).`);
  }

  const name =
    String(input.name || '')
      .trim()
      .replace(/\.torrent$/i, '') || undefined;

  return postTorlnkAdd(
    paths,
    { torrent: b64 },
    {
      name,
      magnet: null,
      link: null,
      label: name || `torrent (${bytes.length} bytes)`,
    },
  );
}
