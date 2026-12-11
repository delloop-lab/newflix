import { createReadStream, existsSync, statSync } from 'node:fs';
import type { FastifyReply, FastifyRequest } from 'fastify';
import path from 'node:path';

const CONTENT_TYPES: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mov': 'video/quicktime',
};

export async function streamMediaFile(
  request: FastifyRequest,
  reply: FastifyReply,
  filePath: string,
): Promise<void> {
  if (!existsSync(filePath)) {
    reply.code(404).send({ error: 'Media file not found' });
    return;
  }

  const stats = statSync(filePath);
  const total = stats.size;
  const extension = path.extname(filePath).toLowerCase();
  const contentType = CONTENT_TYPES[extension] ?? 'application/octet-stream';
  const range = request.headers.range;

  reply.header('Accept-Ranges', 'bytes');
  reply.header('Content-Type', contentType);

  if (!range) {
    reply.header('Content-Length', total);
    reply.code(200);
    const stream = createReadStream(filePath);
    return reply.send(stream);
  }

  const match = /bytes=(\d*)-(\d*)/.exec(range);
  if (!match) {
    reply.code(416).header('Content-Range', `bytes */${total}`).send();
    return;
  }

  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Number(match[2]) : total - 1;

  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
    reply.code(416).header('Content-Range', `bytes */${total}`).send();
    return;
  }

  const chunkEnd = Math.min(end, total - 1);
  const chunkSize = chunkEnd - start + 1;

  reply.code(206);
  reply.header('Content-Range', `bytes ${start}-${chunkEnd}/${total}`);
  reply.header('Content-Length', chunkSize);

  const stream = createReadStream(filePath, { start, end: chunkEnd });
  return reply.send(stream);
}
