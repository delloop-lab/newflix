import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { logActivity } from '../db/database.js';

const BROWSER_AUDIO = new Set(['aac', 'mp3', 'opus', 'vorbis', 'flac']);
const BROWSER_VIDEO = new Set(['h264', 'avc1', 'vp8', 'vp9', 'av1']);

export type StreamProbe = {
  videoCodec: string | null;
  audioCodec: string | null;
  hasSubtitles: boolean;
  durationSeconds: number | null;
};

function runFfprobeJson(filePath: string): Record<string, unknown> | null {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', filePath],
    { encoding: 'utf8', windowsHide: true },
  );
  if (result.status !== 0 || !result.stdout) return null;
  try {
    return JSON.parse(result.stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function probeMediaFile(filePath: string): StreamProbe {
  const json = runFfprobeJson(filePath);
  const streams = (json?.streams as Array<{ codec_type?: string; codec_name?: string }> | undefined) || [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const hasSubtitles = streams.some((stream) => stream.codec_type === 'subtitle');
  const durationRaw = (json?.format as { duration?: string } | undefined)?.duration;
  return {
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    hasSubtitles,
    durationSeconds: durationRaw ? Number(durationRaw) : null,
  };
}

export function isBrowserPlayableCodecs(probe: StreamProbe): boolean {
  const videoOk = Boolean(probe.videoCodec && BROWSER_VIDEO.has(probe.videoCodec.toLowerCase()));
  const audioOk = Boolean(probe.audioCodec && BROWSER_AUDIO.has(probe.audioCodec.toLowerCase()));
  return videoOk && audioOk;
}

export function browserSidecarPath(filePath: string): string {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath, path.extname(filePath));
  return path.join(dir, `${base}.browser.mp4`);
}

/** Prefer an existing browser-friendly remux when present. */
export function resolvePlayablePath(filePath: string): string {
  const sidecar = browserSidecarPath(filePath);
  if (existsSync(sidecar)) return sidecar;
  return filePath;
}

/**
 * Remux/copy video and convert audio to AAC for Chrome/Silk preview.
 * Returns sidecar path on success, null on failure.
 */
export function ensureBrowserRemux(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  const sidecar = browserSidecarPath(filePath);
  if (existsSync(sidecar)) {
    const probe = probeMediaFile(sidecar);
    if (isBrowserPlayableCodecs(probe)) return sidecar;
  }

  const probe = probeMediaFile(filePath);
  // If codecs are already Chrome-safe, keep the original (even inside MKV).
  if (isBrowserPlayableCodecs(probe)) {
    return filePath;
  }

  mkdirSync(path.dirname(sidecar), { recursive: true });
  const args = [
    '-y',
    '-err_detect',
    'ignore_err',
    '-i',
    filePath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    sidecar,
  ];

  const result = spawnSync('ffmpeg', args, { encoding: 'utf8', windowsHide: true });
  if (result.status !== 0 || !existsSync(sidecar)) {
    logActivity('warn', 'media', 'Browser remux failed', {
      filePath,
      status: result.status,
      stderr: (result.stderr || '').slice(-500),
    });
    return null;
  }

  const outProbe = probeMediaFile(sidecar);
  if (!isBrowserPlayableCodecs(outProbe)) {
    logActivity('warn', 'media', 'Browser remux produced incompatible codecs', {
      filePath,
      outProbe,
    });
    return null;
  }

  logActivity('info', 'media', 'Created browser remux', { filePath, sidecar });
  return sidecar;
}

/** Extract the first English (or first) text subtitle stream to an SRT file. */
export function extractEmbeddedSubtitleSrt(videoPath: string, outputSrt: string): boolean {
  if (!existsSync(videoPath)) return false;
  mkdirSync(path.dirname(outputSrt), { recursive: true });

  const probe = spawnSync(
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
    { encoding: 'utf8', windowsHide: true },
  );
  if (probe.status !== 0 || !probe.stdout) return false;

  let streams: Array<{ index?: number; tags?: { language?: string } }> = [];
  try {
    streams = ((JSON.parse(probe.stdout) as { streams?: typeof streams }).streams || []);
  } catch {
    return false;
  }
  if (!streams.length) return false;

  const english = streams.find((stream) => /^(en|eng)$/i.test(stream.tags?.language || ''));
  const chosen = english || streams[0];
  const streamIndex = chosen.index;
  if (streamIndex == null) return false;

  // Map by absolute stream index: 0:N
  const result = spawnSync(
    'ffmpeg',
    ['-y', '-i', videoPath, '-map', `0:${streamIndex}`, '-c:s', 'srt', outputSrt],
    { encoding: 'utf8', windowsHide: true },
  );
  return result.status === 0 && existsSync(outputSrt);
}
