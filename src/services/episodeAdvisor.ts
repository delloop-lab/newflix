import path from 'node:path';
import { getDb, logActivity } from '../db/database.js';
import { parseEpisodeFilename } from './tvFilenameParse.js';
import { getTorlnkDownloads, searchTorlnk, type TorlnkSearchItem } from './torlnk.js';

const AUTO_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000; // every 4 hours
const STARTUP_DELAY_MS = 45 * 1000;
const INTER_SHOW_DELAY_MS = 400;

export type EpisodeAlertKind = 'new' | 'missing';

export type EpisodeAlertView = {
  id: number;
  seriesId: number;
  seriesTitle: string;
  posterUrl: string | null;
  seasonNumber: number;
  episodeNumber: number;
  episodeCode: string;
  kind: EpisodeAlertKind;
  releaseName: string;
  infoHash: string | null;
  magnet: string | null;
  link: string | null;
  source: string | null;
  sizeBytes: number;
  seeders: number;
  downloading: boolean;
  discoveredAt: string;
  updatedAt: string;
};

export type WatchedSeriesView = {
  id: number;
  title: string;
  year: number | null;
  episodeCount: number;
  latestCode: string | null;
  muted: boolean;
  lastCheckedAt: string | null;
};

type AdvisorScanState = {
  running: boolean;
  checked: number;
  total: number;
  currentTitle: string | null;
  lastScanAt: string | null;
  lastError: string | null;
};

const scanState: AdvisorScanState = {
  running: false,
  checked: 0,
  total: 0,
  currentTitle: null,
  lastScanAt: null,
  lastError: null,
};

let startupTimer: NodeJS.Timeout | null = null;
let intervalTimer: NodeJS.Timeout | null = null;

function normalizeShowKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function formatEpisodeCode(season: number, episode: number): string {
  return `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

function localPosterUrl(posterPath: string | null): string | null {
  if (!posterPath) return null;
  if (posterPath.startsWith('/') && !posterPath.includes('\\') && posterPath.split('/').length <= 2) {
    return null;
  }
  return `/artwork/${encodeURIComponent(path.basename(posterPath))}`;
}

function scoreRelease(item: TorlnkSearchItem): number {
  const lower = item.name.toLowerCase();
  if (/\b(cam|ts|hdts|telesync|telecine|screener|workprint)\b/.test(lower)) return -1000;
  let score = Math.min(item.seeders, 5000) * 10;
  if (/\b1080p\b/.test(lower)) score += 300;
  else if (/\b720p\b/.test(lower)) score += 200;
  else if (/\b2160p|4k\b/.test(lower)) score += 120;
  if (/\b(web-dl|webrip|web|bluray|hdtv)\b/.test(lower)) score += 60;
  if (item.source === 'eztv') score += 40;
  return score;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getOwnedEpisodeSets(): {
  ownedBySeries: Map<number, Set<string>>;
  maxBySeries: Map<number, { season: number; episode: number }>;
} {
  const db = getDb();
  const rows = db
    .prepare('SELECT series_id, season_number, episode_number FROM episodes')
    .all() as Array<{ series_id: number; season_number: number; episode_number: number }>;

  const ownedBySeries = new Map<number, Set<string>>();
  const maxBySeries = new Map<number, { season: number; episode: number }>();

  for (const row of rows) {
    const key = `${row.season_number}:${row.episode_number}`;
    let set = ownedBySeries.get(row.series_id);
    if (!set) {
      set = new Set<string>();
      ownedBySeries.set(row.series_id, set);
    }
    set.add(key);

    const prev = maxBySeries.get(row.series_id);
    if (
      !prev ||
      row.season_number > prev.season ||
      (row.season_number === prev.season && row.episode_number > prev.episode)
    ) {
      maxBySeries.set(row.series_id, { season: row.season_number, episode: row.episode_number });
    }
  }

  return { ownedBySeries, maxBySeries };
}

async function getDownloadingEpisodeKeys(): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const { serving, items } = await getTorlnkDownloads();
    if (!serving || !items.length) return keys;
    for (const item of items) {
      const name = String(item.name || '').trim();
      if (!name) continue;
      const parsed = parseEpisodeFilename(name);
      if (parsed?.showTitle) {
        keys.add(`${normalizeShowKey(parsed.showTitle)}|${parsed.season}:${parsed.episode}`);
      }
    }
  } catch {
    /* ignore transient torlnk read errors */
  }
  return keys;
}

export async function getEpisodeAlertsState(): Promise<{
  scan: AdvisorScanState;
  newCount: number;
  missingCount: number;
  alerts: EpisodeAlertView[];
  series: WatchedSeriesView[];
}> {
  const db = getDb();
  const { ownedBySeries, maxBySeries } = getOwnedEpisodeSets();
  const downloadingKeys = await getDownloadingEpisodeKeys();

  // Prune alerts for episodes the user already owns in SQLite
  const rawAlerts = db
    .prepare(
      `SELECT a.*, s.title AS series_title, s.poster_path AS poster_path
       FROM episode_alerts a
       JOIN series s ON s.id = a.series_id
       LEFT JOIN series_watch_state w ON w.series_id = a.series_id
       WHERE a.dismissed = 0 AND COALESCE(w.muted, 0) = 0
       ORDER BY
         CASE WHEN a.kind = 'new' THEN 0 ELSE 1 END,
         a.discovered_at DESC,
         a.season_number DESC,
         a.episode_number DESC`,
    )
    .all() as Array<{
    id: number;
    series_id: number;
    series_title: string;
    poster_path: string | null;
    season_number: number;
    episode_number: number;
    kind: EpisodeAlertKind;
    release_name: string;
    info_hash: string | null;
    magnet: string | null;
    link: string | null;
    source: string | null;
    size_bytes: number;
    seeders: number;
    discovered_at: string;
    updated_at: string;
  }>;

  const deleteOwnedStmt = db.prepare('DELETE FROM episode_alerts WHERE id = ?');
  const alerts: EpisodeAlertView[] = [];
  let newCount = 0;
  let missingCount = 0;

  for (const row of rawAlerts) {
    const owned = ownedBySeries.get(row.series_id);
    if (owned?.has(`${row.season_number}:${row.episode_number}`)) {
      deleteOwnedStmt.run(row.id);
      continue;
    }

    const maxOwned = maxBySeries.get(row.series_id);
    const kind: EpisodeAlertKind =
      !maxOwned ||
      row.season_number > maxOwned.season ||
      (row.season_number === maxOwned.season && row.episode_number > maxOwned.episode)
        ? 'new'
        : 'missing';

    const dlKey = `${normalizeShowKey(row.series_title)}|${row.season_number}:${row.episode_number}`;
    const downloading = downloadingKeys.has(dlKey);

    if (!downloading) {
      if (kind === 'new') newCount += 1;
      else missingCount += 1;
    }

    alerts.push({
      id: row.id,
      seriesId: row.series_id,
      seriesTitle: row.series_title,
      posterUrl: localPosterUrl(row.poster_path),
      seasonNumber: row.season_number,
      episodeNumber: row.episode_number,
      episodeCode: formatEpisodeCode(row.season_number, row.episode_number),
      kind,
      releaseName: row.release_name,
      infoHash: row.info_hash,
      magnet: row.magnet,
      link: row.link,
      source: row.source,
      sizeBytes: Number(row.size_bytes) || 0,
      seeders: Number(row.seeders) || 0,
      downloading,
      discoveredAt: row.discovered_at,
      updatedAt: row.updated_at,
    });
  }

  const seriesRows = db
    .prepare(
      `SELECT s.id, s.title, s.year,
              COUNT(e.id) AS ep_count,
              COALESCE(w.muted, 0) AS muted,
              w.last_checked_at AS last_checked_at
       FROM series s
       LEFT JOIN episodes e ON e.series_id = s.id
       LEFT JOIN series_watch_state w ON w.series_id = s.id
       GROUP BY s.id
       ORDER BY s.title ASC`,
    )
    .all() as Array<{
    id: number;
    title: string;
    year: number | null;
    ep_count: number;
    muted: number;
    last_checked_at: string | null;
  }>;

  const series: WatchedSeriesView[] = seriesRows.map((s) => {
    const maxOwned = maxBySeries.get(s.id);
    return {
      id: s.id,
      title: s.title,
      year: s.year,
      episodeCount: s.ep_count,
      latestCode: maxOwned ? formatEpisodeCode(maxOwned.season, maxOwned.episode) : null,
      muted: Boolean(s.muted),
      lastCheckedAt: s.last_checked_at,
    };
  });

  if (!scanState.lastScanAt) {
    const latestChecked = seriesRows
      .map((s) => s.last_checked_at)
      .filter((v): v is string => Boolean(v))
      .sort()
      .pop();
    if (latestChecked) scanState.lastScanAt = latestChecked;
  }

  return {
    scan: { ...scanState },
    newCount,
    missingCount,
    alerts,
    series,
  };
}

export function triggerEpisodeAdvisorScan(options?: {
  seriesId?: number;
  reason?: string;
}): { started: boolean; scan: AdvisorScanState } {
  if (scanState.running) {
    return { started: false, scan: { ...scanState } };
  }
  void executeEpisodeAdvisorScan(options).catch((error) => {
    scanState.lastError = error instanceof Error ? error.message : String(error);
    scanState.running = false;
    scanState.currentTitle = null;
  });
  return { started: true, scan: { ...scanState } };
}

async function executeEpisodeAdvisorScan(options?: {
  seriesId?: number;
  reason?: string;
}): Promise<void> {
  if (scanState.running) return;
  const db = getDb();

  const targets = (
    options?.seriesId
      ? db
          .prepare(
            `SELECT s.id, s.title FROM series s WHERE s.id = ?`,
          )
          .all(options.seriesId)
      : db
          .prepare(
            `SELECT s.id, s.title
             FROM series s
             LEFT JOIN series_watch_state w ON w.series_id = s.id
             WHERE COALESCE(w.muted, 0) = 0
             ORDER BY COALESCE(w.last_checked_at, '1970-01-01') ASC, s.title ASC
             LIMIT 25`,
          )
          .all()
  ) as Array<{ id: number; title: string }>;

  if (!targets.length) return;

  scanState.running = true;
  scanState.checked = 0;
  scanState.total = targets.length;
  scanState.currentTitle = null;
  scanState.lastError = null;

  const { ownedBySeries, maxBySeries } = getOwnedEpisodeSets();
  const markCheckedStmt = db.prepare(`
    INSERT INTO series_watch_state (series_id, muted, last_checked_at)
    VALUES (?, 0, datetime('now'))
    ON CONFLICT(series_id) DO UPDATE SET last_checked_at = datetime('now')
  `);
  const existingAlertStmt = db.prepare(`
    SELECT id, dismissed FROM episode_alerts
    WHERE series_id = ? AND season_number = ? AND episode_number = ?
  `);
  const upsertAlertStmt = db.prepare(`
    INSERT INTO episode_alerts (
      series_id, season_number, episode_number, kind,
      release_name, info_hash, magnet, link, source, size_bytes, seeders,
      dismissed, discovered_at, updated_at
    ) VALUES (
      @series_id, @season_number, @episode_number, @kind,
      @release_name, @info_hash, @magnet, @link, @source, @size_bytes, @seeders,
      0, datetime('now'), datetime('now')
    )
    ON CONFLICT(series_id, season_number, episode_number) DO UPDATE SET
      kind = excluded.kind,
      release_name = excluded.release_name,
      info_hash = excluded.info_hash,
      magnet = excluded.magnet,
      link = excluded.link,
      source = excluded.source,
      size_bytes = excluded.size_bytes,
      seeders = excluded.seeders,
      updated_at = datetime('now')
  `);

  let newlyDiscoveredCount = 0;

  try {
    for (const show of targets) {
      scanState.currentTitle = show.title;
      const targetKey = normalizeShowKey(show.title);
      const owned = ownedBySeries.get(show.id) ?? new Set<string>();
      const maxOwned = maxBySeries.get(show.id);

      try {
        const search = await searchTorlnk({
          query: show.title,
          category: 'tv',
          timeoutSec: 12,
        });

        // Pick the single healthiest release per (season, episode)
        const bestByEp = new Map<string, { season: number; episode: number; item: TorlnkSearchItem; score: number }>();

        for (const item of search.results) {
          if (item.seeders < 1) continue;
          const parsed = parseEpisodeFilename(`${item.name}.mkv`);
          if (!parsed?.showTitle) continue;
          if (normalizeShowKey(parsed.showTitle) !== targetKey) continue;
          if (parsed.season < 1 || parsed.episode < 1) continue;

          const epKey = `${parsed.season}:${parsed.episode}`;
          if (owned.has(epKey)) continue;

          const score = scoreRelease(item);
          if (score < 0) continue;

          const prev = bestByEp.get(epKey);
          if (!prev || score > prev.score) {
            bestByEp.set(epKey, {
              season: parsed.season,
              episode: parsed.episode,
              item,
              score,
            });
          }
        }

        for (const match of bestByEp.values()) {
          const kind: EpisodeAlertKind =
            !maxOwned ||
            match.season > maxOwned.season ||
            (match.season === maxOwned.season && match.episode > maxOwned.episode)
              ? 'new'
              : 'missing';

          const existing = existingAlertStmt.get(show.id, match.season, match.episode) as
            | { id: number; dismissed: number }
            | undefined;

          upsertAlertStmt.run({
            series_id: show.id,
            season_number: match.season,
            episode_number: match.episode,
            kind,
            release_name: match.item.name,
            info_hash: match.item.infoHash || null,
            magnet: match.item.magnet || null,
            link: match.item.link || null,
            source: match.item.source || null,
            size_bytes: match.item.sizeBytes || 0,
            seeders: match.item.seeders || 0,
          });

          if (!existing && kind === 'new') {
            newlyDiscoveredCount += 1;
            logActivity(
              'info',
              'torlnk',
              `New episode available (manual download): ${show.title} ${formatEpisodeCode(match.season, match.episode)} (${match.item.seeders} seeders)`,
              {
                seriesId: show.id,
                season: match.season,
                episode: match.episode,
                release: match.item.name,
              },
            );
          }
        }

        markCheckedStmt.run(show.id);
      } catch (err) {
        scanState.lastError = err instanceof Error ? err.message : String(err);
      }

      scanState.checked += 1;
      if (scanState.checked < targets.length) {
        await sleep(INTER_SHOW_DELAY_MS);
      }
    }

    scanState.lastScanAt = new Date().toISOString();
    if (newlyDiscoveredCount > 0) {
      logActivity(
        'info',
        'torlnk',
        `Episode advisor found ${newlyDiscoveredCount} new episode${newlyDiscoveredCount === 1 ? '' : 's'} ready for manual download`,
      );
    }
  } finally {
    scanState.running = false;
    scanState.currentTitle = null;
  }
}

export function dismissEpisodeAlert(alertId: number): boolean {
  const db = getDb();
  const res = db
    .prepare(`UPDATE episode_alerts SET dismissed = 1, updated_at = datetime('now') WHERE id = ?`)
    .run(alertId);
  return res.changes > 0;
}

export function setSeriesAlertMuted(seriesId: number, muted: boolean): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO series_watch_state (series_id, muted)
    VALUES (?, ?)
    ON CONFLICT(series_id) DO UPDATE SET muted = excluded.muted
  `).run(seriesId, muted ? 1 : 0);
}

export function startEpisodeAdvisorScheduler(): void {
  if (startupTimer || intervalTimer) return;

  startupTimer = setTimeout(() => {
    startupTimer = null;
    try {
      const db = getDb();
      const row = db
        .prepare(`SELECT MAX(last_checked_at) AS latest FROM series_watch_state`)
        .get() as { latest: string | null } | undefined;
      const latestMs = row?.latest ? Date.parse(`${row.latest}Z`) : 0;
      if (!latestMs || Date.now() - latestMs >= AUTO_CHECK_INTERVAL_MS) {
        triggerEpisodeAdvisorScan({ reason: 'startup' });
      }
    } catch {
      /* ignore if DB not ready */
    }
  }, STARTUP_DELAY_MS);

  intervalTimer = setInterval(() => {
    triggerEpisodeAdvisorScan({ reason: 'scheduled' });
  }, AUTO_CHECK_INTERVAL_MS);
}

export function stopEpisodeAdvisorScheduler(): void {
  if (startupTimer) {
    clearTimeout(startupTimer);
    startupTimer = null;
  }
  if (intervalTimer) {
    clearInterval(intervalTimer);
    intervalTimer = null;
  }
}
