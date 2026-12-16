import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { access, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { extractEmbeddedSubtitleSrt } from './mediaCompat.js';
import { safeUnlinkSync } from './deleteGuard.js';

const SUB_EXTENSIONS = new Set(['.srt', '.vtt', '.ass', '.ssa']);
const LANG_ALIASES: Record<string, string> = {
  en: 'en',
  eng: 'en',
  english: 'en',
  es: 'es',
  spa: 'es',
  spanish: 'es',
  fr: 'fr',
  fra: 'fr',
  fre: 'fr',
  french: 'fr',
  de: 'de',
  deu: 'de',
  ger: 'de',
  german: 'de',
  it: 'it',
  ita: 'it',
  italian: 'it',
  pt: 'pt',
  por: 'pt',
  portuguese: 'pt',
  nl: 'nl',
  nld: 'nl',
  dut: 'nl',
  dutch: 'nl',
  pl: 'pl',
  pol: 'pl',
  polish: 'pl',
  ru: 'ru',
  rus: 'ru',
  russian: 'ru',
  ja: 'ja',
  jpn: 'ja',
  japanese: 'ja',
  zh: 'zh',
  zho: 'zh',
  chi: 'zh',
  chinese: 'zh',
  ko: 'ko',
  kor: 'ko',
  korean: 'ko',
  ar: 'ar',
  ara: 'ar',
  arabic: 'ar',
  he: 'he',
  heb: 'he',
  hebrew: 'he',
  tr: 'tr',
  tur: 'tr',
  turkish: 'tr',
  sv: 'sv',
  swe: 'sv',
  swedish: 'sv',
  da: 'da',
  dan: 'da',
  danish: 'da',
  fi: 'fi',
  fin: 'fi',
  finnish: 'fi',
  no: 'no',
  nob: 'no',
  nor: 'no',
  norwegian: 'no',
  cs: 'cs',
  ces: 'cs',
  cze: 'cs',
  czech: 'cs',
  el: 'el',
  ell: 'el',
  gre: 'el',
  greek: 'el',
  hu: 'hu',
  hun: 'hu',
  hungarian: 'hu',
  ro: 'ro',
  ron: 'ro',
  rum: 'ro',
  romanian: 'ro',
  uk: 'uk',
  ukr: 'uk',
  ukrainian: 'uk',
  vi: 'vi',
  vie: 'vi',
  vietnamese: 'vi',
  id: 'id',
  ind: 'id',
  indonesian: 'id',
  ms: 'ms',
  msa: 'ms',
  may: 'ms',
  malay: 'ms',
  fil: 'fil',
  tgl: 'fil',
  filipino: 'fil',
  hr: 'hr',
  hrv: 'hr',
  croatian: 'hr',
  th: 'th',
  tha: 'th',
  thai: 'th',
};

export type SubtitleTrack = {
  id: number;
  mediaType: 'movie' | 'episode';
  mediaId: number;
  language: string;
  label: string;
  source: string;
  preferred: boolean;
  url: string;
  filePath: string;
};

function normalizeLang(raw: string | null | undefined): string {
  if (!raw) return 'und';
  const key = raw.trim().toLowerCase().replace(/[^a-z]/g, '');
  return LANG_ALIASES[key] || key.slice(0, 3) || 'und';
}

function languageFromFilename(filePath: string): { language: string; label: string; sdh: boolean } {
  const base = path.basename(filePath);
  const withoutExt = base.replace(/\.[^.]+$/i, '');
  const sdh = /\b(sdh|cc|forced)\b/i.test(withoutExt);

  // Patterns: name.eng.srt, English.eng.srt, Movie.en.srt, eng.srt
  const dotted = withoutExt.match(/(?:^|[.\-_ ])([a-z]{2,3}|english|spanish|french|german)(?:$|[.\-_ ])/i);
  if (dotted?.[1]) {
    const language = normalizeLang(dotted[1]);
    return {
      language,
      label: languageLabel(language, sdh),
      sdh,
    };
  }

  const word = withoutExt.match(
    /\b(English|Spanish|French|German|Italian|Portuguese|Dutch|Polish|Russian|Japanese|Chinese|Korean|Arabic|Hebrew|Turkish|Swedish|Danish|Finnish|Norwegian|Czech|Greek|Hungarian|Romanian|Ukrainian|Vietnamese|Indonesian|Malay|Filipino|Croatian|Thai)\b/i,
  );
  if (word?.[1]) {
    const language = normalizeLang(word[1]);
    return { language, label: languageLabel(language, sdh), sdh };
  }

  return { language: 'und', label: sdh ? 'Unknown (SDH)' : 'Unknown', sdh };
}

function languageLabel(language: string, sdh: boolean): string {
  const names: Record<string, string> = {
    en: 'English',
    es: 'Spanish',
    fr: 'French',
    de: 'German',
    it: 'Italian',
    pt: 'Portuguese',
    nl: 'Dutch',
    pl: 'Polish',
    ru: 'Russian',
    ja: 'Japanese',
    zh: 'Chinese',
    ko: 'Korean',
    ar: 'Arabic',
    he: 'Hebrew',
    tr: 'Turkish',
    sv: 'Swedish',
    da: 'Danish',
    fi: 'Finnish',
    no: 'Norwegian',
    cs: 'Czech',
    el: 'Greek',
    hu: 'Hungarian',
    ro: 'Romanian',
    uk: 'Ukrainian',
    vi: 'Vietnamese',
    id: 'Indonesian',
    ms: 'Malay',
    fil: 'Filipino',
    hr: 'Croatian',
    th: 'Thai',
    und: 'Unknown',
  };
  const base = names[language] || language.toUpperCase();
  return sdh ? `${base} (SDH)` : base;
}

/** Async on purpose: these folders live on the NAS, where a sync miss can stall the server for seconds. */
async function listSubtitleFilesNear(videoPath: string): Promise<string[]> {
  const dir = path.dirname(videoPath);
  const found: string[] = [];
  const visit = async (folder: string, depth: number): Promise<void> => {
    if (depth > 2) return;
    let entries;
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (/^(subs|subtitles|subtitle)$/i.test(entry.name)) await visit(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (SUB_EXTENSIONS.has(ext)) found.push(full);
    }
  };

  await visit(dir, 0);
  // Also check sibling Subs next to a release folder's parent (rare). Windows paths are case-insensitive.
  const parent = path.dirname(dir);
  await Promise.all(['Subs', 'Subtitles'].map((name) => visit(path.join(parent, name), 0)));
  return [...new Set(found)];
}

/** Convert SRT (or already-VTT) text into WebVTT. */
export function toWebVtt(content: string, sourceExt: string): string {
  const trimmed = content.replace(/^\uFEFF/, '').trim();
  if (sourceExt.toLowerCase() === '.vtt' || trimmed.startsWith('WEBVTT')) {
    return trimmed.startsWith('WEBVTT') ? trimmed : `WEBVTT\n\n${trimmed}`;
  }

  const normalized = trimmed.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n\s*\n/);
  const cues: string[] = [];

  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    if (!lines.length) continue;
    let idx = 0;
    if (/^\d+$/.test(lines[0])) idx = 1;
    if (idx >= lines.length) continue;
    const timing = lines[idx];
    const match = timing.match(
      /(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2})[,.](\d{1,3})/,
    );
    if (!match) continue;
    const start = `${match[1]}.${match[2].padEnd(3, '0').slice(0, 3)}`;
    const end = `${match[3]}.${match[4].padEnd(3, '0').slice(0, 3)}`;
    const text = lines
      .slice(idx + 1)
      .join('\n')
      .replace(/<\/?font[^>]*>/gi, '')
      .replace(/\{\\[^}]+\}/g, '');
    if (!text) continue;
    cues.push(`${start} --> ${end}\n${text}`);
  }

  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

function ensureVttCopy(paths: AppPaths, sourcePath: string, stem: string): string {
  mkdirSync(paths.subtitlesCache, { recursive: true });
  const ext = path.extname(sourcePath).toLowerCase();
  const target = path.join(paths.subtitlesCache, `${stem}.vtt`);
  if (existsSync(target)) return target;

  if (ext === '.vtt') {
    copyFileSync(sourcePath, target);
    return target;
  }

  const raw = readFileSync(sourcePath);
  // Try utf-8 first; fall back to latin1 for older SRT files
  let text = raw.toString('utf8');
  if (text.includes('\uFFFD')) text = raw.toString('latin1');
  writeFileSync(target, toWebVtt(text, ext), 'utf8');
  return target;
}

function upsertSubtitle(row: {
  mediaType: 'movie' | 'episode';
  mediaId: number;
  language: string;
  filePath: string;
  source: string;
  preferred: number;
}): number {
  const db = getDb();
  const existing = db.prepare('SELECT id FROM subtitles WHERE file_path = ?').get(row.filePath) as
    | { id: number }
    | undefined;
  if (existing) {
    db.prepare(
      `UPDATE subtitles
       SET media_type = ?, media_id = ?, language = ?, source = ?, preferred = ?
       WHERE id = ?`,
    ).run(row.mediaType, row.mediaId, row.language, row.source, row.preferred, existing.id);
    return existing.id;
  }
  const info = db
    .prepare(
      `INSERT INTO subtitles (media_type, media_id, language, file_path, source, preferred)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(row.mediaType, row.mediaId, row.language, row.filePath, row.source, row.preferred);
  return Number(info.lastInsertRowid);
}

function clearPreferred(mediaType: 'movie' | 'episode', mediaId: number): void {
  getDb()
    .prepare('UPDATE subtitles SET preferred = 0 WHERE media_type = ? AND media_id = ?')
    .run(mediaType, mediaId);
}

function pickPreferredId(
  rows: Array<{ id: number; language: string; source: string; labelHint?: string }>,
): number | null {
  const english = rows.filter((row) => row.language === 'en');
  if (english.length) {
    const nonSdh = english.find((row) => !/sdh/i.test(row.labelHint || ''));
    return (nonSdh || english[0]).id;
  }
  return rows[0]?.id ?? null;
}

const OPENSUBTITLES_UA = 'Newflix v0.1';

type OpenSubtitlesAuth = {
  token: string | null;
  baseUrl: string;
  expiresAt: number;
};

let openSubtitlesAuth: OpenSubtitlesAuth | null = null;

export function getOpenSubtitlesStatus() {
  const apiKey = Boolean(process.env.OPENSUBTITLES_API_KEY?.trim());
  const username = Boolean(process.env.OPENSUBTITLES_USERNAME?.trim());
  const password = Boolean(process.env.OPENSUBTITLES_PASSWORD?.trim());
  return {
    configured: apiKey,
    loggedInPreferred: apiKey && username && password,
    usernameConfigured: username,
    passwordConfigured: password,
    message: apiKey
      ? username && password
        ? 'OpenSubtitles API key + login ready (higher daily download quota).'
        : 'OpenSubtitles API key ready (free anonymous quota: 5 downloads / IP / day).'
      : 'Add OPENSUBTITLES_API_KEY to .env (create a free consumer at opensubtitles.com).',
  };
}

function openSubtitlesHeaders(apiKey: string, token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    'Api-Key': apiKey,
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': OPENSUBTITLES_UA,
    'X-User-Agent': OPENSUBTITLES_UA,
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function ensureOpenSubtitlesAuth(apiKey: string): Promise<OpenSubtitlesAuth> {
  const now = Date.now();
  if (openSubtitlesAuth && openSubtitlesAuth.expiresAt > now + 60_000) {
    return openSubtitlesAuth;
  }

  const username = process.env.OPENSUBTITLES_USERNAME?.trim();
  const password = process.env.OPENSUBTITLES_PASSWORD?.trim();
  if (!username || !password) {
    openSubtitlesAuth = {
      token: null,
      baseUrl: 'https://api.opensubtitles.com/api/v1',
      expiresAt: now + 60 * 60_000,
    };
    return openSubtitlesAuth;
  }

  try {
    const response = await fetch('https://api.opensubtitles.com/api/v1/login', {
      method: 'POST',
      headers: openSubtitlesHeaders(apiKey),
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) {
      logActivity('warn', 'subtitles', 'OpenSubtitles login failed', {
        status: response.status,
        body: await response.text(),
      });
      openSubtitlesAuth = {
        token: null,
        baseUrl: 'https://api.opensubtitles.com/api/v1',
        expiresAt: now + 15 * 60_000,
      };
      return openSubtitlesAuth;
    }

    const json = (await response.json()) as { token?: string; base_url?: string };
    openSubtitlesAuth = {
      token: json.token ?? null,
      baseUrl: (json.base_url || 'https://api.opensubtitles.com').replace(/\/$/, '') + '/api/v1',
      expiresAt: now + 20 * 60 * 60_000, // JWT lasts ~24h
    };
    return openSubtitlesAuth;
  } catch (error) {
    logActivity('warn', 'subtitles', 'OpenSubtitles login error', {
      error: error instanceof Error ? error.message : String(error),
    });
    openSubtitlesAuth = {
      token: null,
      baseUrl: 'https://api.opensubtitles.com/api/v1',
      expiresAt: now + 15 * 60_000,
    };
    return openSubtitlesAuth;
  }
}

async function downloadEnglishFromOpenSubtitles(options: {
  paths: AppPaths;
  mediaType: 'movie' | 'episode';
  mediaId: number;
  title: string;
  year?: number | null;
  season?: number | null;
  episode?: number | null;
  tmdbId?: number | null;
}): Promise<string | null> {
  const apiKey = process.env.OPENSUBTITLES_API_KEY?.trim();
  if (!apiKey) return null;

  try {
    const auth = await ensureOpenSubtitlesAuth(apiKey);
    const params = new URLSearchParams({
      languages: 'en',
      order_by: 'download_count',
      order_direction: 'desc',
      hearing_impaired: 'exclude',
    });
    if (options.mediaType === 'movie') {
      params.set('type', 'movie');
      params.set('query', options.title);
      if (options.year) params.set('year', String(options.year));
      if (options.tmdbId) params.set('tmdb_id', String(options.tmdbId));
    } else {
      params.set('type', 'episode');
      params.set('query', options.title);
      if (options.season != null) params.set('season_number', String(options.season));
      if (options.episode != null) params.set('episode_number', String(options.episode));
      if (options.tmdbId) params.set('parent_tmdb_id', String(options.tmdbId));
    }

    const searchResponse = await fetch(`${auth.baseUrl}/subtitles?${params}`, {
      headers: openSubtitlesHeaders(apiKey, auth.token),
    });
    if (!searchResponse.ok) {
      logActivity('warn', 'subtitles', 'OpenSubtitles search failed', {
        status: searchResponse.status,
        body: await searchResponse.text(),
      });
      return null;
    }

    const searchJson = (await searchResponse.json()) as {
      data?: Array<{
        attributes?: {
          hearing_impaired?: boolean;
          files?: Array<{ file_id?: number }>;
        };
      }>;
    };
    const candidates = searchJson.data || [];
    const preferred =
      candidates.find((row) => !row.attributes?.hearing_impaired) || candidates[0];
    const fileId = preferred?.attributes?.files?.[0]?.file_id;
    if (!fileId) return null;

    const downloadResponse = await fetch(`${auth.baseUrl}/download`, {
      method: 'POST',
      headers: openSubtitlesHeaders(apiKey, auth.token),
      body: JSON.stringify({ file_id: fileId, sub_format: 'srt' }),
    });
    if (!downloadResponse.ok) {
      logActivity('warn', 'subtitles', 'OpenSubtitles download failed', {
        status: downloadResponse.status,
        body: await downloadResponse.text(),
      });
      return null;
    }

    const downloadJson = (await downloadResponse.json()) as { link?: string };
    if (!downloadJson.link) return null;

    const fileResponse = await fetch(downloadJson.link);
    if (!fileResponse.ok) return null;
    const buffer = Buffer.from(await fileResponse.arrayBuffer());
    mkdirSync(options.paths.subtitlesCache, { recursive: true });
    const stem = `${options.mediaType}-${options.mediaId}-en-opensubtitles`;
    const srtPath = path.join(options.paths.subtitlesCache, `${stem}.srt`);
    writeFileSync(srtPath, buffer);
    // Force rebuild VTT if a stale empty/partial file exists
    const vttPath = path.join(options.paths.subtitlesCache, `${stem}.vtt`);
    if (existsSync(vttPath)) {
      try {
        safeUnlinkSync(vttPath);
      } catch {
        /* keep existing */
      }
    }
    return ensureVttCopy(options.paths, srtPath, stem);
  } catch (error) {
    logActivity('warn', 'subtitles', 'OpenSubtitles request error', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function listSubtitles(mediaType: 'movie' | 'episode', mediaId: number): SubtitleTrack[] {
  const rows = getDb()
    .prepare(
      `SELECT id, media_type, media_id, language, file_path, source, preferred
       FROM subtitles
       WHERE media_type = ? AND media_id = ?
       ORDER BY preferred DESC, language ASC, id ASC`,
    )
    .all(mediaType, mediaId) as Array<{
    id: number;
    media_type: 'movie' | 'episode';
    media_id: number;
    language: string | null;
    file_path: string;
    source: string;
    preferred: number;
  }>;

  return rows.map((row) => {
    const language = normalizeLang(row.language);
    const sdh = /sdh/i.test(path.basename(row.file_path));
    return {
      id: row.id,
      mediaType: row.media_type,
      mediaId: row.media_id,
      language,
      label: languageLabel(language, sdh),
      source: row.source,
      preferred: Boolean(row.preferred),
      url: `/api/subtitles/${row.id}`,
      filePath: row.file_path,
    };
  });
}

export function getSubtitleFilePath(id: number): string | null {
  const row = getDb().prepare('SELECT file_path FROM subtitles WHERE id = ?').get(id) as
    | { file_path: string }
    | undefined;
  if (!row?.file_path || !existsSync(row.file_path)) return null;
  return row.file_path;
}

export async function syncSubtitlesForMedia(
  paths: AppPaths,
  options: {
    mediaType: 'movie' | 'episode';
    mediaId: number;
    videoPath: string;
    alsoScanPaths?: string[];
    title: string;
    year?: number | null;
    season?: number | null;
    episode?: number | null;
    tmdbId?: number | null;
    /** When true, only index local sidecar subtitle files (skip ffmpeg extract & OpenSubtitles API). */
    localOnly?: boolean;
  },
): Promise<SubtitleTrack[]> {
  const scanRoots = [options.videoPath, ...(options.alsoScanPaths || [])];
  const discovered = new Set<string>();
  for (const root of scanRoots) {
    if (!root) continue;
    for (const file of await listSubtitleFilesNear(root)) discovered.add(file);
  }

  const registered: Array<{ id: number; language: string; source: string; labelHint: string }> = [];

  for (const sourcePath of discovered) {
    try {
      const meta = languageFromFilename(sourcePath);
      const stem = `${options.mediaType}-${options.mediaId}-${meta.language}-${path
        .basename(sourcePath)
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .slice(0, 80)}`;
      const vttPath = ensureVttCopy(paths, sourcePath, stem);
      const id = upsertSubtitle({
        mediaType: options.mediaType,
        mediaId: options.mediaId,
        language: meta.language,
        filePath: vttPath,
        source: 'local',
        preferred: 0,
      });
      registered.push({
        id,
        language: meta.language,
        source: 'local',
        labelHint: meta.label,
      });
    } catch (error) {
      logActivity('warn', 'subtitles', 'Failed to import local subtitle', {
        sourcePath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  let hasEnglish = registered.some((row) => row.language === 'en');

  // Pull English (or first) text track out of the video container when none are beside the file.
  const videoReachable =
    !options.localOnly && !hasEnglish && options.videoPath
      ? await access(options.videoPath).then(
          () => true,
          () => false,
        )
      : false;
  if (videoReachable) {
    const stem = `${options.mediaType}-${options.mediaId}-en-embedded`;
    const srtPath = path.join(paths.subtitlesCache, `${stem}.srt`);
    try {
      if (await extractEmbeddedSubtitleSrt(options.videoPath, srtPath)) {
        const vttPath = ensureVttCopy(paths, srtPath, stem);
        const id = upsertSubtitle({
          mediaType: options.mediaType,
          mediaId: options.mediaId,
          language: 'en',
          filePath: vttPath,
          source: 'embedded',
          preferred: 0,
        });
        registered.push({ id, language: 'en', source: 'embedded', labelHint: 'English' });
        hasEnglish = true;
      }
    } catch (error) {
      logActivity('warn', 'subtitles', 'Embedded subtitle extract failed', {
        videoPath: options.videoPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (!options.localOnly && !hasEnglish) {
    const downloaded = await downloadEnglishFromOpenSubtitles({
      paths,
      mediaType: options.mediaType,
      mediaId: options.mediaId,
      title: options.title,
      year: options.year,
      season: options.season,
      episode: options.episode,
      tmdbId: options.tmdbId,
    });
    if (downloaded) {
      const id = upsertSubtitle({
        mediaType: options.mediaType,
        mediaId: options.mediaId,
        language: 'en',
        filePath: downloaded,
        source: 'opensubtitles',
        preferred: 0,
      });
      registered.push({ id, language: 'en', source: 'opensubtitles', labelHint: 'English' });
    }
  }

  // Prefer English across *all* stored tracks for this title (not only this scan).
  const allForMedia = getDb()
    .prepare(
      `SELECT id, language, source, file_path
       FROM subtitles
       WHERE media_type = ? AND media_id = ?`,
    )
    .all(options.mediaType, options.mediaId) as Array<{
    id: number;
    language: string | null;
    source: string;
    file_path: string;
  }>;

  clearPreferred(options.mediaType, options.mediaId);
  const preferredId = pickPreferredId(
    allForMedia.map((row) => ({
      id: row.id,
      language: normalizeLang(row.language),
      source: row.source,
      labelHint: path.basename(row.file_path),
    })),
  );
  if (preferredId != null) {
    getDb().prepare('UPDATE subtitles SET preferred = 1 WHERE id = ?').run(preferredId);
  }

  const tracks = listSubtitles(options.mediaType, options.mediaId);
  if (registered.length) {
    logActivity('info', 'subtitles', `Synced ${tracks.length} subtitle(s)`, {
      mediaType: options.mediaType,
      mediaId: options.mediaId,
      preferred: tracks.find((track) => track.preferred)?.label ?? null,
      discovered: registered.length,
    });
  }
  return tracks;
}

export async function backfillLibrarySubtitles(paths: AppPaths): Promise<{
  movies: number;
  episodes: number;
  openSubtitles: ReturnType<typeof getOpenSubtitlesStatus>;
}> {
  const db = getDb();
  const movies = db
    .prepare('SELECT id, title, year, tmdb_id, file_path FROM movies')
    .all() as Array<{
    id: number;
    title: string;
    year: number | null;
    tmdb_id: number | null;
    file_path: string;
  }>;
  const episodes = db
    .prepare(
      `SELECT e.id, e.season_number, e.episode_number, e.file_path, s.title, s.tmdb_id, s.year
       FROM episodes e
       JOIN series s ON s.id = e.series_id`,
    )
    .all() as Array<{
    id: number;
    season_number: number;
    episode_number: number;
    file_path: string;
    title: string;
    tmdb_id: number | null;
    year: number | null;
  }>;

  let movieCount = 0;
  for (const movie of movies) {
    if (!existsSync(movie.file_path)) continue;
    const tracks = await syncSubtitlesForMedia(paths, {
      mediaType: 'movie',
      mediaId: movie.id,
      videoPath: movie.file_path,
      title: movie.title,
      year: movie.year,
      tmdbId: movie.tmdb_id,
    });
    if (tracks.length) movieCount += 1;
  }

  let episodeCount = 0;
  for (const episode of episodes) {
    if (!existsSync(episode.file_path)) continue;
    const tracks = await syncSubtitlesForMedia(paths, {
      mediaType: 'episode',
      mediaId: episode.id,
      videoPath: episode.file_path,
      title: episode.title,
      year: episode.year,
      season: episode.season_number,
      episode: episode.episode_number,
      tmdbId: episode.tmdb_id,
    });
    if (tracks.length) episodeCount += 1;
  }

  return {
    movies: movieCount,
    episodes: episodeCount,
    openSubtitles: getOpenSubtitlesStatus(),
  };
}

const onDemandSubAttempted = new Set<string>();
const onDemandSubInFlight = new Map<string, Promise<SubtitleTrack[]>>();

/**
 * Lazy on-demand subtitle fetch when a video is first played.
 * Avoids burning OpenSubtitles quota or running ffmpeg across a 600-video NAS import.
 */
export async function ensureSubtitlesOnPlay(
  paths: AppPaths,
  mediaType: 'movie' | 'episode',
  mediaId: number,
): Promise<SubtitleTrack[]> {
  const existing = listSubtitles(mediaType, mediaId);
  const hasEnglish = existing.some((track) => normalizeLang(track.language) === 'en');
  const key = `${mediaType}:${mediaId}`;
  if (hasEnglish || onDemandSubAttempted.has(key)) {
    return existing;
  }

  const running = onDemandSubInFlight.get(key);
  if (running) return running;

  const task = (async () => {
    try {
      const db = getDb();
      if (mediaType === 'movie') {
        const movie = db
          .prepare('SELECT id, title, year, tmdb_id, file_path FROM movies WHERE id = ?')
          .get(mediaId) as
          | { id: number; title: string; year: number | null; tmdb_id: number | null; file_path: string }
          | undefined;
        if (!movie || !movie.file_path) return existing;
        return await syncSubtitlesForMedia(paths, {
          mediaType: 'movie',
          mediaId: movie.id,
          videoPath: movie.file_path,
          title: movie.title,
          year: movie.year,
          tmdbId: movie.tmdb_id,
          localOnly: false,
        });
      }

      const ep = db
        .prepare(
          `SELECT e.id, e.season_number, e.episode_number, e.file_path, s.title, s.year, s.tmdb_id
           FROM episodes e
           JOIN series s ON s.id = e.series_id
           WHERE e.id = ?`,
        )
        .get(mediaId) as
        | {
            id: number;
            season_number: number;
            episode_number: number;
            file_path: string;
            title: string;
            year: number | null;
            tmdb_id: number | null;
          }
        | undefined;
      if (!ep || !ep.file_path) return existing;
      return await syncSubtitlesForMedia(paths, {
        mediaType: 'episode',
        mediaId: ep.id,
        videoPath: ep.file_path,
        title: ep.title,
        year: ep.year,
        season: ep.season_number,
        episode: ep.episode_number,
        tmdbId: ep.tmdb_id,
        localOnly: false,
      });
    } catch (error) {
      logActivity('warn', 'subtitles', 'On-demand subtitle fetch failed', {
        mediaType,
        mediaId,
        error: error instanceof Error ? error.message : String(error),
      });
      return listSubtitles(mediaType, mediaId);
    } finally {
      onDemandSubAttempted.add(key);
      onDemandSubInFlight.delete(key);
    }
  })();

  onDemandSubInFlight.set(key, task);
  return task;
}

/**
 * Same as ensureSubtitlesOnPlay, but answers within `maxWaitMs` with whatever is already stored.
 * Embedded extraction / OpenSubtitles keep running in the background and are ready next time.
 */
export async function getSubtitlesForPlayback(
  paths: AppPaths,
  mediaType: 'movie' | 'episode',
  mediaId: number,
  maxWaitMs = 1200,
): Promise<SubtitleTrack[]> {
  const task = ensureSubtitlesOnPlay(paths, mediaType, mediaId);
  let timer: NodeJS.Timeout | undefined;
  const fallback = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), maxWaitMs);
  });
  try {
    const tracks = await Promise.race([task, fallback]);
    return tracks ?? listSubtitles(mediaType, mediaId);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
