import { spawn, type ChildProcess } from 'node:child_process';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { logActivity } from '../db/database.js';
import { probeMediaFile } from './mediaCompat.js';
import { streamMediaFile } from './mediaStream.js';

/**
 * Chrome plays the MKV picture and then disables the speaker, because the TV
 * library audio is Dolby Digital Plus (E-AC-3), which it cannot decode.
 * Stream a copy of the video with stereo AAC so a real audio track arrives
 * immediately. AC-3 / AAC files (most movies) are sent unchanged.
 */
const PASSTHROUGH_AUDIO = new Set(['aac', 'mp3', 'ac3', 'opus', 'vorbis', 'flac']);

function startSeconds(request: FastifyRequest): number {
  const raw = (request.query as { start?: string | number } | undefined)?.start;
  const start = Number(raw);
  if (!Number.isFinite(start) || start < 2) return 0;
  return Math.floor(start);
}

function pipeFfmpeg(child: ChildProcess, reply: FastifyReply): void {
  reply.hijack();
  reply.raw.writeHead(200, {
    'Content-Type': 'video/mp4',
    'Cache-Control': 'no-store',
  });

  const stop = () => {
    if (!child.killed) {
      try {
        child.kill();
      } catch {
        /* already exited */
      }
    }
  };
  reply.raw.on('close', stop);
  child.stdout?.on('error', stop);
  child.stdout?.pipe(reply.raw);
  child.on('close', () => {
    if (!reply.raw.writableEnded) reply.raw.end();
  });
  child.on('error', (error) => {
    logActivity('warn', 'media', 'Playback audio transcode failed to start', {
      error: error.message,
    });
    stop();
    if (!reply.raw.writableEnded) reply.raw.end();
  });
}

function browserWantsAac(request: FastifyRequest): boolean {
  const audio = (request.query as { audio?: string } | undefined)?.audio;
  return audio === 'aac';
}

/**
 * Direct file for Fire TV (ExoPlayer plays E-AC-3 and needs byte ranges).
 * Browser preview asks with ?audio=aac and gets a live stereo AAC stream.
 */
export async function sendPlayback(
  request: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
): Promise<void> {
  if (!browserWantsAac(request)) {
    return streamMediaFile(request, reply, filePath);
  }

  const probe = await probeMediaFile(filePath);
  const audio = (probe.audioCodec || '').toLowerCase();
  if (audio && PASSTHROUGH_AUDIO.has(audio)) {
    return streamMediaFile(request, reply, filePath);
  }

  const start = startSeconds(request);
  // Copying the original HEVC picture into a new file left the browser with sound
  // and a blank player. Re-encode to H.264 so the picture and the audio both play.
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    ...(start > 0 ? ['-ss', String(start)] : []),
    '-i',
    filePath,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'zerolatency',
    '-pix_fmt',
    'yuv420p',
    '-vf',
    "scale='min(1280,iw)':-2",
    '-c:a',
    'aac',
    '-ac',
    '2',
    '-b:a',
    '160k',
    '-f',
    'mp4',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    'pipe:1',
  ];

  const child = spawn('ffmpeg', args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  pipeFfmpeg(child, reply);
}
