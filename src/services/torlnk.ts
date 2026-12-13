import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import net from 'node:net';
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

let managedChild: ChildProcess | null = null;
let managedDir: string | null = null;
let lastDaemonError: string | null = null;
let neverSeedTimer: NodeJS.Timeout | null = null;
let startInFlight: Promise<{ started: boolean; downloadDir: string }> | null = null;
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
      `SELECT s.title AS show_title, e.season_number, e.episode_number
       FROM episodes e
       JOIN series s ON s.id = e.series_id`,
    )
    .all() as Array<{ show_title: string; season_number: number; episode_number: number }>;
  for (const ep of episodes) {
    const norm = normalizeTitleKey(ep.show_title);
    if (!norm) continue;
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
  // Always check episode-level match first when release contains SxxExx (for TV and All categories)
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

export async function isTorlnkServeHealthy(timeoutMs = 2500): Promise<boolean> {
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
  const cliPath = resolveTorlnkCliPath();
  const installed = Boolean(cliPath);
  const serving = installed ? await isTorlnkServeHealthy() : false;
  if (serving) {
    lastDaemonError = null;
  }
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
  if (startInFlight) return startInFlight;
  startInFlight = ensureTorlnkServeInternal(paths).finally(() => {
    startInFlight = null;
  });
  return startInFlight;
}

async function ensureTorlnkServeInternal(paths: AppPaths): Promise<{ started: boolean; downloadDir: string }> {
  const cliPath = resolveTorlnkCliPath();
  if (!cliPath) {
    throw new Error('torlnk is not installed. Run "npm install torlnk" first.');
  }

  const downloadDir = resolveDownloadDir(paths);
  if (await isTorlnkServeHealthy(2500)) {
    managedDir = managedDir || downloadDir;
    lastDaemonError = null;
    startNeverSeedWatchdog();
    return { started: false, downloadDir };
  }

  // If another torlnk serve process is already bound to 127.0.0.1:9161 (e.g. still booting or busy),
  // wait briefly for it to answer /health rather than spawning a colliding process (EADDRINUSE).
  if (await isTcpPortOpen(TORLNK_HOST, TORLNK_PORT)) {
    for (let i = 0; i < 12; i += 1) {
      await sleep(400);
      if (await isTorlnkServeHealthy(2000)) {
        managedDir = managedDir || downloadDir;
        lastDaemonError = null;
        startNeverSeedWatchdog();
        return { started: false, downloadDir };
      }
    }
    throw new Error(
      `Port ${TORLNK_HOST}:${TORLNK_PORT} is already in use by another process that did not respond on /health. Stop the old torlnk process or set NEWFLIX_TORLNK_PORT.`,
    );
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
      if (code && code !== 0 && !sawAddrInUse) {
        lastDaemonError = lastDaemonError || `torlnk serve exited with code ${code}`;
      }
    }
  });

  for (let i = 0; i < 30; i += 1) {
    await sleep(250);
    if (await isTorlnkServeHealthy(1500)) {
      lastDaemonError = null;
      logActivity('info', 'torlnk', `Started local torlnk serve on ${TORLNK_BASE_URL} -> ${downloadDir} (never-seed enforced)`);
      startNeverSeedWatchdog();
      return { started: true, downloadDir };
    }
    if (!managedChild) break;
  }

  // If another instance won the race to bind port 9161, adopt it cleanly when healthy.
  if (sawAddrInUse && (await isTorlnkServeHealthy(2500))) {
    lastDaemonError = null;
    startNeverSeedWatchdog();
    return { started: false, downloadDir };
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
      const match = checkLibraryMatch(name, category, libIndex);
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
        inLibrary: match.inLibrary,
        libraryStatus: match.libraryStatus,
        libraryMatch: match.libraryMatch,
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
const TOP_CACHE_TTL_MS = 3 * 60 * 1000;
const topCache = new Map<'movies' | 'tv', { at: number; response: TorlnkSearchResponse }>();

function buildMagnet(infoHash: string, name: string): string {
  const hash = infoHash.trim().toLowerCase();
  const tr = TORLNK_DEFAULT_TRACKERS.map((t) => `&tr=${encodeURIComponent(t)}`).join('');
  return `magnet:?xt=urn:btih:${hash}&dn=${encodeURIComponent(name)}${tr}`;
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

async function fetchTpbTop100(category: 'movies' | 'tv'): Promise<RawBrowseEntry[]> {
  const url =
    category === 'movies'
      ? 'https://apibay.org/precompiled/data_top100_207.json'
      : 'https://apibay.org/precompiled/data_top100_208.json';
  const sourceId = category === 'movies' ? 'tpb-movies' : 'tpb-tv';
  const res = await fetch(url, {
    headers: { 'User-Agent': 'torlink/1.12' },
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
    // Re-evaluate In Library badges fresh against SQLite in case something was just imported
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

  // If the torrent was already in torlnk's queue in a paused/stopped state, resume it automatically.
  const addedId = typeof payload.infoHash === 'string' ? payload.infoHash : '';
  if (addedId && payload.outcome === 'duplicate') {
    try {
      await controlTorlnkDownload(addedId, 'resume');
    } catch {
      /* ignore if already active */
    }
  }

  startNeverSeedWatchdog();
  logActivity('info', 'torlnk', `Started download via torlnk (never-seed): ${input.name || magnet.slice(0, 60) || link}`);
  return { ok: true, downloadDir: resolveDownloadDir(paths), result: payload };
}
