import { access, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/*
 * ffprobe/ffmpeg read media straight off the NAS. They must always run as async
 * child processes with a timeout — a sync spawn blocks every HTTP request
 * (admin + Fire TV) until the probe finishes.
 */
async function runTool(
  command: 'ffprobe' | 'ffmpeg',
  args: string[],
  timeoutMs: number,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(command, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function fileMtimeMs(filePath: string): Promise<number | null> {
  try {
    return (await stat(filePath)).mtimeMs;
  } catch {
    return null;
  }
}

const BROWSER_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const BROWSER_VIDEO = new Set(['h264', 'avc1', 'vp8', 'vp9', 'av1']);

export type StreamProbe = {
  videoCodec: string | null;
  audioCodec: string | null;
  hasSubtitles: boolean;
  durationSeconds: number | null;
};

export type DetailedAudioTrack = {
  codec: string;
  channels: string | null;
  language: string | null;
  title: string | null;
  label: string;
};

export type DetailedMediaInfo = {
  resolution: string | null;
  videoCodec: string | null;
  hdr: boolean;
  primaryAudio: string | null;
  audioTracks: DetailedAudioTrack[];
  subtitleTrackCount: number;
};

const streamProbeCache = new Map<string, { mtimeMs: number; probe: StreamProbe }>();
const streamProbeInFlight = new Map<string, Promise<StreamProbe>>();
const EMPTY_PROBE: StreamProbe = { videoCodec: null, audioCodec: null, hasSubtitles: false, durationSeconds: null };

export async function probeMediaFile(filePath: string): Promise<StreamProbe> {
  const mtimeMs = await fileMtimeMs(filePath);
  if (mtimeMs == null) return EMPTY_PROBE;
  const cached = streamProbeCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) return cached.probe;

  const stdout = await runTool(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', filePath],
    8000,
  );
  let json: Record<string, unknown> | null = null;
  try {
    json = stdout ? (JSON.parse(stdout) as Record<string, unknown>) : null;
  } catch {
    json = null;
  }
  const streams = (json?.streams as Array<{ codec_type?: string; codec_name?: string }> | undefined) || [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const hasSubtitles = streams.some((stream) => stream.codec_type === 'subtitle');
  const durationRaw = (json?.format as { duration?: string } | undefined)?.duration;
  const probe: StreamProbe = {
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    hasSubtitles,
    durationSeconds: durationRaw ? Number(durationRaw) : null,
  };
  if (json) streamProbeCache.set(filePath, { mtimeMs, probe });
  return probe;
}

/**
 * Instant, filesystem-free lookup for request handlers. Returns the last probe
 * (if any) and refreshes it in the background so the next request is accurate.
 */
export function getCachedStreamProbe(filePath: string): StreamProbe | null {
  if (!streamProbeInFlight.has(filePath)) {
    const task = probeMediaFile(filePath).finally(() => streamProbeInFlight.delete(filePath));
    streamProbeInFlight.set(filePath, task);
  }
  return streamProbeCache.get(filePath)?.probe ?? null;
}

export function isBrowserPlayableCodecs(probe: StreamProbe): boolean {
  const videoOk = Boolean(probe.videoCodec && BROWSER_VIDEO.has(probe.videoCodec.toLowerCase()));
  const audioOk = Boolean(probe.audioCodec && BROWSER_AUDIO.has(probe.audioCodec.toLowerCase()));
  return videoOk && audioOk;
}

const detailedProbeCache = new Map<string, { mtimeMs: number; info: DetailedMediaInfo }>();

function friendlyVideoCodec(raw?: string): string | null {
  const c = (raw || '').toLowerCase();
  if (!c) return null;
  if (c === 'h264' || c === 'avc1') return 'H.264';
  if (c === 'hevc' || c === 'h265' || c === 'hev1' || c === 'hvc1') return 'HEVC';
  if (c === 'av1') return 'AV1';
  if (c === 'vp9') return 'VP9';
  if (c === 'mpeg4' || c === 'xvid') return 'MPEG-4';
  return c.toUpperCase();
}

function friendlyResolution(width?: number, height?: number): string | null {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w >= 3600 || h >= 2000) return '4K UHD';
  if (w >= 1800 || h >= 1000) return '1080p';
  if (w >= 1200 || h >= 680) return '720p';
  if (w > 0 || h > 0) return 'SD';
  return null;
}

function friendlyAudioCodec(raw?: string, profile?: string, title?: string): string {
  const c = (raw || '').toLowerCase();
  const p = (profile || '').toLowerCase();
  const t = (title || '').toLowerCase();
  const isAtmos = p.includes('atmos') || t.includes('atmos');
  if (c === 'truehd') return isAtmos ? 'Dolby TrueHD Atmos' : 'Dolby TrueHD';
  if (c === 'eac3') return isAtmos ? 'Dolby Digital Plus Atmos' : 'Dolby Digital Plus';
  if (c === 'ac3') return 'Dolby Digital';
  if (c === 'dts') {
    if (p.includes('dts:x') || t.includes('dts:x')) return 'DTS:X';
    if (p.includes('ma') || p.includes('hd')) return 'DTS-HD MA';
    return 'DTS';
  }
  if (c === 'aac') return 'AAC';
  if (c === 'flac') return 'FLAC';
  if (c === 'opus') return 'Opus';
  if (c === 'mp3') return 'MP3';
  if (c.startsWith('pcm')) return 'PCM';
  return c ? c.toUpperCase() : 'Audio';
}

function friendlyChannels(channels?: number, layout?: string): string | null {
  const l = (layout || '').toLowerCase();
  if (l.includes('7.1')) return '7.1';
  if (l.includes('5.1')) return '5.1';
  if (l.includes('2.1')) return '2.1';
  if (l === 'stereo') return 'Stereo';
  if (l === 'mono') return 'Mono';
  if (channels === 8) return '7.1';
  if (channels === 6) return '5.1';
  if (channels === 2) return 'Stereo';
  if (channels === 1) return 'Mono';
  return channels ? `${channels}ch` : null;
}

const LANG_NAMES: Record<string, string> = {
  eng: 'English', en: 'English',
  spa: 'Spanish', es: 'Spanish',
  fra: 'French', fre: 'French', fr: 'French',
  deu: 'German', ger: 'German', de: 'German',
  ita: 'Italian', it: 'Italian',
  jpn: 'Japanese', ja: 'Japanese',
  kor: 'Korean', ko: 'Korean',
  zho: 'Chinese', chi: 'Chinese', zh: 'Chinese',
  por: 'Portuguese', pt: 'Portuguese',
  rus: 'Russian', ru: 'Russian',
  hin: 'Hindi', hi: 'Hindi',
  nld: 'Dutch', dut: 'Dutch', nl: 'Dutch',
  pol: 'Polish', pl: 'Polish',
  swe: 'Swedish', sv: 'Swedish',
};

function friendlyLang(raw?: string): string | null {
  const code = (raw || '').trim().toLowerCase();
  if (!code || code === 'und' || code === 'unk') return null;
  return LANG_NAMES[code] || code.toUpperCase();
}

export async function probeDetailedMediaInfo(filePath: string): Promise<DetailedMediaInfo | null> {
  if (!filePath) return null;
  const mtimeMs = await fileMtimeMs(filePath);
  if (mtimeMs == null) return null;
  const cached = detailedProbeCache.get(filePath);
  if (cached && cached.mtimeMs === mtimeMs) {
    return cached.info;
  }

  const stdout = await runTool(
    'ffprobe',
    [
      '-v', 'error',
      '-show_entries',
      'stream=codec_type,codec_name,profile,width,height,channels,channel_layout,color_transfer:stream_tags=language,title',
      '-of', 'json',
      filePath,
    ],
    2500,
  );
  if (!stdout) return null;

  try {
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        profile?: string;
        width?: number;
        height?: number;
        channels?: number;
        channel_layout?: string;
        color_transfer?: string;
        tags?: { language?: string; title?: string };
      }>;
    };
    const streams = parsed.streams ?? [];
    const video = streams.find((s) => s.codec_type === 'video');
    const audioStreams = streams.filter((s) => s.codec_type === 'audio');
    const subtitleTrackCount = streams.filter((s) => s.codec_type === 'subtitle').length;

    const colorTransfer = (video?.color_transfer || '').toLowerCase();
    const hdr = colorTransfer === 'smpte2084' || colorTransfer === 'arib-std-b67';

    const audioTracks: DetailedAudioTrack[] = audioStreams.map((a) => {
      const codec = friendlyAudioCodec(a.codec_name, a.profile, a.tags?.title);
      const channels = friendlyChannels(a.channels, a.channel_layout);
      const language = friendlyLang(a.tags?.language);
      const title = (a.tags?.title || '').trim() || null;
      const parts = [language, [codec, channels].filter(Boolean).join(' ')].filter(Boolean);
      const label = title && !parts.join(' ').toLowerCase().includes(title.toLowerCase()) && title.length <= 32
        ? `${parts.join(' · ')} (${title})`
        : parts.join(' · ');
      return { codec, channels, language, title, label: label || codec };
    });

    const firstAudio = audioTracks[0];
    const primaryAudio = firstAudio
      ? [firstAudio.codec, firstAudio.channels].filter(Boolean).join(' ')
      : null;

    const info: DetailedMediaInfo = {
      resolution: friendlyResolution(video?.width, video?.height),
      videoCodec: friendlyVideoCodec(video?.codec_name),
      hdr,
      primaryAudio,
      audioTracks,
      subtitleTrackCount,
    };

    detailedProbeCache.set(filePath, { mtimeMs, info });
    return info;
  } catch {
    return null;
  }
}

export function browserSidecarPath(filePath: string): string {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  return path.join(dir, `${base}.browser.mp4`);
}

const PLAYABLE_PATH_TTL_MS = 5 * 60_000;
const playablePathCache = new Map<string, { path: string; at: number }>();
const playablePathChecks = new Set<string>();

/**
 * Prefer an existing browser-friendly remux when present.
 * Never blocks: a missing-file lookup on the NAS can take seconds, so the sidecar check runs in the
 * background and the original file is used until it reports back.
 */
export function resolvePlayablePath(filePath: string): string {
  const cached = playablePathCache.get(filePath);
  if (cached && Date.now() - cached.at < PLAYABLE_PATH_TTL_MS) return cached.path;
  if (!playablePathChecks.has(filePath)) {
    playablePathChecks.add(filePath);
    const sidecar = browserSidecarPath(filePath);
    void access(sidecar)
      .then(
        () => sidecar,
        () => filePath,
      )
      .then((resolved) => {
        if (playablePathCache.size > 2000) playablePathCache.clear();
        playablePathCache.set(filePath, { path: resolved, at: Date.now() });
      })
      .finally(() => playablePathChecks.delete(filePath));
  }
  return cached?.path ?? filePath;
}

/** Extract the first English (or first) text subtitle stream to an SRT file. */
export async function extractEmbeddedSubtitleSrt(videoPath: string, outputSrt: string): Promise<boolean> {
  if ((await fileMtimeMs(videoPath)) == null) return false;
  await mkdir(path.dirname(outputSrt), { recursive: true });

  const probeOut = await runTool(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      's',
      '-show_entries',
      'stream=index:stream_tags=language',
      '-of',
      'json',
      videoPath,
    ],
    15_000,
  );
  if (!probeOut) return false;

  let streams: Array<{ index?: number; tags?: { language?: string } }> = [];
  try {
    streams = ((JSON.parse(probeOut) as { streams?: typeof streams }).streams || []);
  } catch {
    return false;
  }
  if (!streams.length) return false;

  const english = streams.find((stream) => /^(en|eng)$/i.test(stream.tags?.language || ''));
  const chosen = english || streams[0];
  const streamIndex = chosen.index;
  if (streamIndex == null) return false;

  // Map by absolute stream index: 0:N. Subtitle extraction reads the whole file, so allow time.
  const result = await runTool(
    'ffmpeg',
    ['-y', '-v', 'error', '-i', videoPath, '-map', `0:${streamIndex}`, '-c:s', 'srt', outputSrt],
    180_000,
  );
  return result !== null && (await fileMtimeMs(outputSrt)) != null;
}
