import { rmSync, rmdirSync, unlinkSync } from 'node:fs';
import { rm, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { getProjectRoot, type AppPaths } from '../config/loadPaths.js';
import { logActivity } from '../db/database.js';

/**
 * PicSee may only delete inside content folders (Movies, extra movie folders, TV, download folders)
 * or its own folders (project folder, app data, caches). Everything else — including the NAS media
 * root itself and any content folder root — is refused.
 */

let livePaths: AppPaths | null = null;
const extraOwnFolders = new Set<string>();

export function initDeleteGuard(paths: AppPaths): void {
  livePaths = paths;
}

/** Register a scratch folder PicSee created itself (e.g. an update work dir in OS temp). */
export function registerOwnFolder(folder: string): void {
  extraOwnFolders.add(path.resolve(folder));
}

function normalize(target: string): string {
  return path.resolve(target).replace(/[\\/]+$/, '').toLowerCase();
}

function allowedRoots(): string[] {
  const roots: string[] = [getProjectRoot(), ...extraOwnFolders];
  if (livePaths) {
    roots.push(
      livePaths.movies,
      ...livePaths.extraMovieFolders,
      livePaths.tv,
      ...livePaths.downloadWatchFolders,
      livePaths.artworkCache,
      livePaths.subtitlesCache,
      livePaths.temp,
      path.dirname(livePaths.database),
    );
  }
  return roots.filter((root) => typeof root === 'string' && root.trim()).map(normalize);
}

export function isDeleteAllowed(target: string): boolean {
  if (!target || !String(target).trim()) return false;
  const resolved = normalize(target);
  // Never a drive / share root.
  if (path.parse(resolved).root.replace(/[\\/]+$/, '').toLowerCase() === resolved) return false;
  // A scratch folder PicSee registered itself may be removed whole.
  if ([...extraOwnFolders].some((folder) => normalize(folder) === resolved)) return true;
  return allowedRoots().some((root) => resolved !== root && resolved.startsWith(`${root}${path.sep}`));
}

function refuse(target: string, action: string): Error {
  const message = `Refused to ${action} outside PicSee content folders: ${target}`;
  try {
    logActivity('warn', 'safety', message, { path: target, action });
  } catch {
    /* DB may not be ready */
  }
  return new Error(message);
}

export async function safeUnlink(target: string): Promise<void> {
  if (!isDeleteAllowed(target)) throw refuse(target, 'delete file');
  await unlink(target);
}

export function safeUnlinkSync(target: string): void {
  if (!isDeleteAllowed(target)) throw refuse(target, 'delete file');
  unlinkSync(target);
}

export async function safeRmdir(target: string): Promise<void> {
  if (!isDeleteAllowed(target)) throw refuse(target, 'remove folder');
  await rmdir(target);
}

export function safeRmdirSync(target: string): void {
  if (!isDeleteAllowed(target)) throw refuse(target, 'remove folder');
  rmdirSync(target);
}

export async function safeRm(target: string, options: { recursive?: boolean; force?: boolean } = {}): Promise<void> {
  if (!isDeleteAllowed(target)) throw refuse(target, 'remove');
  await rm(target, options);
}

export function safeRmSync(target: string, options: { recursive?: boolean; force?: boolean } = {}): void {
  if (!isDeleteAllowed(target)) throw refuse(target, 'remove');
  rmSync(target, options);
}
