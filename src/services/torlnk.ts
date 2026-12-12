import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { getProjectRoot, type AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { parseMovieFilename } from './filenameParse.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';

const execFileAsync = promisify(execFile);

const TORLNK_HOST = '127.0.0.1';
const TORLNK_PORT = Number(process.env.NEWFLIX_TORLNK_PORT || 9161);
const TORLNK_BASE_URL = `http://${TORLNK_HOST}:${TORLNK_PORT}`;

export type TorlnkCategory = 'movies' | 'tv' | 'all';

export type TorlnkSourceReport = {
  ok: boolean;
  count: number;
  error: string | null;
  code: string | null;
};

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

let managedChild: ChildProcess | null = null;
let managedDir: string | null = null;
let lastDaemonError: string | null = null;
let neverSeedTimer: NodeJS.Timeout | null = null;
let activeTorlnkNames = new Set<string>();

export function isFileActiveInTorlnk(filePath: string): boolean {
  if (!activeTorlnkNames.size) return false;
  const base = path.basename(filePath).toLowerCase();
  const normalized = path.normalize(filePath).toLowerCase();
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

function resolveDownloadDir(paths: AppPaths): string {
  const dir = paths.downloadWatchFolders?.[0] || paths.temp;
  if (dir && !existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  return dir;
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
} {
  const db = getDb();
  const movieKeys = new Map<string, string>();
  const movieTitlesOnly = new Map<string, string>();
  const seriesKeys = new Map<string, string>();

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

  return { movieKeys, movieTitlesOnly, seriesKeys };
}

function checkLibraryMatch(
  releaseName: string,
  category: TorlnkCategory,
  index: ReturnType<typeof buildLibraryIndex>,
): string | null {
  if (category === 'tv') {
    const parsedEp = parseEpisodeFilename(`${releaseName}.mkv`);
    if (parsedEp?.showTitle) {
      const hit = index.seriesKeys.get(normalizeTitleKey(parsedEp.showTitle));
      if (hit) return hit;
    }
  }
  const parsedMovie = parseMovieFilename(`${releaseName}.mkv`);
  const norm = normalizeTitleKey(parsedMovie.title || releaseName);
  if (parsedMovie.year) {
    const exact = index.movieKeys.get(`${norm}|${parsedMovie.year}`);
    if (exact) return exact;
  }
  const titleHit = index.movieTitlesOnly.get(norm);
  if (titleHit) return titleHit;
  const seriesHit = index.seriesKeys.get(norm);
  if (seriesHit) return seriesHit;
  return null;
}

export async function isTorlnkServeHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`${TORLNK_BASE_URL}/health`, {
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function getTorlnkStatus(paths: AppPaths) {
  const cliPath = resolveTorlnkCliPath();
  const installed = Boolean(cliPath);
  const serving = installed ? await isTorlnkServeHealthy() : false;
  return {
    installed,
    version: installed ? getTorlnkVersion() : null,
    serving,
    managedByNewflix: Boolean(managedChild && !managedChild.killed),
    apiUrl: TORLNK_BASE_URL,
    downloadDir: resolveDownloadDir(paths),
    neverSeedEnforced: true,
    lastError: lastDaemonError,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function ensureTorlnkServe(paths: AppPaths): Promise<{ started: boolean; downloadDir: string }> {
  const cliPath = resolveTorlnkCliPath();
  if (!cliPath) {
    throw new Error('torlnk is not installed. Run "npm install torlnk" first.');
  }

  const downloadDir = resolveDownloadDir(paths);
  if (await isTorlnkServeHealthy()) {
    startNeverSeedWatchdog();
    return { started: false, downloadDir };
  }

  lastDaemonError = null;
  // NEVER pass --delete-files; always enforce --seed-time 1s + --no-playlist!
  const args = [
    cliPath,
    'serve',
    '--host',
    TORLNK_HOST,
    '--port',
    String(TORLNK_PORT),
    '--to',
    downloadDir,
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
  managedDir = downloadDir;

  child.stderr?.on('data', (buf: Buffer) => {
    const text = buf.toString('utf8').trim();
    if (text) lastDaemonError = text.slice(0, 300);
  });

  child.on('exit', (code) => {
    if (managedChild === child) {
      managedChild = null;
      if (code && code !== 0) {
        lastDaemonError = lastDaemonError || `torlnk serve exited with code ${code}`;
      }
    }
  });

  for (let i = 0; i < 30; i += 1) {
    await sleep(250);
    if (await isTorlnkServeHealthy()) {
      logActivity('info', 'torlnk', `Started local torlnk serve on ${TORLNK_BASE_URL} -> ${downloadDir} (never-seed enforced)`);
      startNeverSeedWatchdog();
      return { started: true, downloadDir };
    }
    if (!managedChild) break;
  }

  throw new Error(lastDaemonError || 'torlnk serve did not respond on /health within 7.5s');
}

export function stopManagedTorlnkServe(): void {
  if (neverSeedTimer) {
    clearInterval(neverSeedTimer);
    neverSeedTimer = null;
  }
  if (managedChild && !managedChild.killed) {
    try {
      managedChild.kill();
    } catch {
      /* ignore shutdown errors */
    }
  }
  managedChild = null;
  managedDir = null;
}

export async function searchTorlnk(options: {
  query: string;
  category?: string;
  timeoutSec?: number;
}): Promise<TorlnkSearchResponse> {
  const cliPath = resolveTorlnkCliPath();
  if (!cliPath) {
    throw new Error('torlnk is not installed in node_modules. Run "npm install torlnk" first.');
  }

  const query = String(options.query || '').trim();
  if (!query) {
    throw new Error('Please enter a search query.');
  }

  const category: TorlnkCategory =
    options.category === 'movies' || options.category === 'tv' ? options.category : 'all';
  const timeoutSec = Math.max(5, Math.min(35, Math.round(Number(options.timeoutSec) || 15)));

  const args = [cliPath, 'search', query, '--timeout', `${timeoutSec}s`];
  if (category === 'movies' || category === 'tv') {
    args.push('--category', category);
  }

  const startedAt = Date.now();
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
    // torlnk exits 1 when every source failed/timed out, yet still prints structured JSON on stdout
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
    query?: string;
    category?: string;
    count?: number;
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

  const libIndex = buildLibraryIndex();
  const results: TorlnkSearchItem[] = (parsed.results ?? [])
    .filter((item) => Boolean(item.name && (item.magnet || item.link || item.infoHash)))
    .map((item) => {
      const name = String(item.name || '');
      const libraryMatch = checkLibraryMatch(name, category, libIndex);
      return {
        infoHash: String(item.infoHash || ''),
        name,
        sizeBytes: Number(item.sizeBytes) || 0,
        seeders: Number(item.seeders) || 0,
        leechers: Number(item.leechers) || 0,
        numFiles: Number(item.numFiles) || 1,
        source: String(item.source || 'unknown'),
        magnet: item.magnet || undefined,
        link: item.link || undefined,
        added: typeof item.added === 'number' ? item.added : undefined,
        inLibrary: Boolean(libraryMatch),
        libraryMatch,
      };
    })
    .sort((a, b) => b.seeders - a.seeders || b.sizeBytes - a.sizeBytes);

  return {
    query,
    category,
    count: results.length,
    durationMs: Date.now() - startedAt,
    sources,
    failedSources,
    results,
  };
}

type RawTorlnkDownload = {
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
};

export async function getTorlnkDownloads(): Promise<{
  serving: boolean;
  downloadDir: string | null;
  items: RawTorlnkDownload[];
  seeds: RawTorlnkDownload[];
}> {
  if (!(await isTorlnkServeHealthy())) {
    activeTorlnkNames = new Set<string>();
    return { serving: false, downloadDir: managedDir, items: [], seeds: [] };
  }
  const res = await fetch(`${TORLNK_BASE_URL}/downloads`, {
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    return { serving: true, downloadDir: managedDir, items: [], seeds: [] };
  }
  const body = (await res.json()) as {
    downloads?: RawTorlnkDownload[];
    seeds?: RawTorlnkDownload[];
  };
  const items = Array.isArray(body.downloads) ? body.downloads : [];
  const seeds = Array.isArray(body.seeds) ? body.seeds : [];
  activeTorlnkNames = new Set(
    items
      .filter((item) => {
        const s = String(item.status || '').toLowerCase();
        return s !== 'done' && s !== 'complete' && s !== 'finished';
      })
      .map((item) => String(item.name || '').trim().toLowerCase())
      .filter(Boolean),
  );
  return {
    serving: true,
    downloadDir: managedDir,
    items,
    seeds,
  };
}

export type SafeTorlnkAction = 'pause' | 'resume' | 'stop-seed' | 'remove';

export async function controlTorlnkDownload(id: string, action: SafeTorlnkAction) {
  const allowed: SafeTorlnkAction[] = ['pause', 'resume', 'stop-seed', 'remove'];
  if (!allowed.includes(action)) {
    throw new Error(`Disallowed torlnk action: ${action}`);
  }
  const res = await fetch(`${TORLNK_BASE_URL}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, action }),
    signal: AbortSignal.timeout(4000),
  });
  const text = await res.text();
  let payload: unknown = {};
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`torlnk control failed (${res.status}): ${text.slice(0, 160)}`);
  }
  return payload;
}

/**
 * Hard never-seed enforcer: checks torlnk's `seeds` list and finished `downloads`
 * (note: torlnk reports progress as integer 0..100, NOT 0..1!).
 * Immediately stops seeding and removes completed entries WITHOUT deleting files
 * so Windows releases file locks for Newflix's DownloadMonitor to import into the NAS.
 */
async function enforceNeverSeedPass(): Promise<void> {
  try {
    const { serving, items, seeds } = await getTorlnkDownloads();
    if (!serving || (!items.length && !seeds.length)) {
      if (neverSeedTimer) {
        clearInterval(neverSeedTimer);
        neverSeedTimer = null;
      }
      return;
    }

    // 1. Immediately stop & remove anything that entered the `seeds` list
    for (const seed of seeds) {
      const id = seed.id || seed.infoHash;
      if (!id) continue;
      try {
        await controlTorlnkDownload(id, 'stop-seed');
      } catch {
        /* ignore if already stopped */
      }
      try {
        await controlTorlnkDownload(id, 'remove');
        logActivity('info', 'torlnk', `Download finished — stopped seeding and released file(s): ${seed.name || id}`);
      } catch {
        /* ignore if already removed */
      }
    }

    // 2. Also handle items in `downloads` that truly reached 100% / done
    for (const item of items) {
      const id = item.id || item.infoHash;
      if (!id) continue;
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
          /* ignore if already stopped */
        }
        try {
          await controlTorlnkDownload(id, 'remove');
          logActivity('info', 'torlnk', `Download finished — stopped seeding and released file(s): ${item.name || id}`);
        } catch {
          /* ignore if already removed */
        }
      }
    }
  } catch {
    /* ignore transient polling errors */
  }
}

function startNeverSeedWatchdog(): void {
  if (neverSeedTimer) return;
  neverSeedTimer = setInterval(() => {
    void enforceNeverSeedPass();
  }, 4000);
}

export async function addToTorlnk(
  paths: AppPaths,
  input: { magnet?: string; link?: string; name?: string },
) {
  const magnet = String(input.magnet || '').trim();
  const link = String(input.link || '').trim();
  if (!magnet && !link) {
    throw new Error('Missing magnet or torrent link.');
  }

  await ensureTorlnkServe(paths);

  // Always enforce seedTime: "1s" per torrent (never 0, since 0 means seed forever in torlnk!)
  const body = magnet
    ? { magnet, seedTime: '1s' }
    : { link, seedTime: '1s' };

  const res = await fetch(`${TORLNK_BASE_URL}/add`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });

  const text = await res.text();
  let payload: Record<string, unknown> = {};
  try {
    payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    payload = { raw: text };
  }

  if (!res.ok) {
    throw new Error(String(payload.error || text || `torlnk /add failed (${res.status})`));
  }

  startNeverSeedWatchdog();
  logActivity('info', 'torlnk', `Queued download via torlnk (never-seed): ${input.name || magnet.slice(0, 60) || link}`);
  return { ok: true, downloadDir: resolveDownloadDir(paths), result: payload };
}
