import { existsSync, readdirSync } from 'node:fs';
import { access, constants, copyFile, mkdir, readdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { isVideoFile } from './filenameParse.js';
import { safeRmdir, safeRmSync, safeUnlink } from './deleteGuard.js';
import { isLikelyRemotePath, probePathReachable } from './nasGuard.js';

let copyChain: Promise<unknown> = Promise.resolve();

/**
 * One large copy at a time: parallel multi-GB copies over SMB stall the NAS for playback and
 * every other request. Remote destinations are probed first so a hung share fails fast.
 */
export function copyLargeFile(sourcePath: string, destinationPath: string, mode?: number): Promise<void> {
  const run = async () => {
    const destinationDir = path.dirname(destinationPath);
    if (isLikelyRemotePath(destinationPath) && !(await probePathReachable(destinationDir, 5000))) {
      throw new Error(`NAS not responding — copy not started: ${destinationDir}`);
    }
    await copyFile(sourcePath, destinationPath, mode);
  };
  const next = copyChain.then(run, run);
  copyChain = next.catch(() => {});
  return next;
}

/** Copy into the library under a temp name, verify size, then rename. Never overwrites. */
export async function copyMediaIntoLibrary(sourcePath: string, destinationPath: string): Promise<string> {
  const sourceSize = (await stat(sourcePath)).size;
  const partPath = `${destinationPath}.picsee-part`;
  await safeUnlink(partPath).catch(() => {});
  try {
    await copyLargeFile(sourcePath, partPath, constants.COPYFILE_EXCL);
    const copiedSize = (await stat(partPath)).size;
    if (copiedSize !== sourceSize) {
      throw new Error('Copy verification failed — sizes do not match');
    }
    await rename(partPath, destinationPath);
  } catch (error) {
    await safeUnlink(partPath).catch(() => {});
    throw error;
  }
  return destinationPath;
}

export function safeFileName(value: string): string {
  return value.replace(/[<>:"/\\|?*]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Move when possible; otherwise copy then remove source after size verify. Never overwrite.
 * Async on purpose: cross-drive fallbacks copy whole movies over SMB.
 */
export async function relocateMediaFile(sourcePath: string, destinationPath: string): Promise<string> {
  let sourceSize: number;
  try {
    sourceSize = (await stat(sourcePath)).size;
  } catch {
    throw new Error(`Source missing: ${sourcePath}`);
  }
  if (path.resolve(sourcePath) === path.resolve(destinationPath)) {
    return destinationPath;
  }
  const destinationExists = await access(destinationPath).then(
    () => true,
    () => false,
  );
  if (destinationExists) {
    throw new Error(`Destination already exists (will not overwrite): ${destinationPath}`);
  }

  await mkdir(path.dirname(destinationPath), { recursive: true });

  try {
    await rename(sourcePath, destinationPath);
  } catch {
    // Windows pre-sizes the destination, so an interrupted copy looks full size.
    // Copy under a temp name and only rename once the whole copy has finished.
    const partPath = `${destinationPath}.picsee-part`;
    await safeUnlink(partPath).catch(() => {});
    try {
      await copyLargeFile(sourcePath, partPath, constants.COPYFILE_EXCL);
      const copiedSize = (await stat(partPath)).size;
      if (copiedSize !== sourceSize) {
        throw new Error('Copy verification failed — sizes do not match');
      }
      await rename(partPath, destinationPath);
    } catch (error) {
      await safeUnlink(partPath).catch(() => {});
      throw error;
    }
    await safeUnlink(sourcePath);
  }

  await removeFolderIfEmpty(path.dirname(sourcePath));
  return destinationPath;
}

/**
 * Replace an existing library file with a larger finished download.
 * Writes via a sibling temp name, then swaps — never leaves a half-written dest.
 *
 * keepSource: true → copy only (for qBit/external clients still seeding the path).
 * keepSource: false → prefer rename/move, fall back to copy+delete source.
 */
export async function replaceMediaFileWithLarger(
  sourcePath: string,
  destinationPath: string,
  options: { keepSource?: boolean } = {},
): Promise<string> {
  const keepSource = Boolean(options.keepSource);
  if (path.resolve(sourcePath) === path.resolve(destinationPath)) {
    return destinationPath;
  }
  let sourceSize: number;
  let destSize = 0;
  try {
    sourceSize = (await stat(sourcePath)).size;
  } catch {
    throw new Error(`Source missing: ${sourcePath}`);
  }
  const destinationExists = await access(destinationPath).then(
    () => true,
    () => false,
  );
  if (destinationExists) {
    destSize = (await stat(destinationPath)).size;
    if (sourceSize <= destSize) {
      throw new Error(
        `Refusing replace — source (${sourceSize}) is not larger than destination (${destSize})`,
      );
    }
  } else if (keepSource) {
    await mkdir(path.dirname(destinationPath), { recursive: true });
    const partPath = `${destinationPath}.picsee-part`;
    await safeUnlink(partPath).catch(() => {});
    await copyLargeFile(sourcePath, partPath, constants.COPYFILE_EXCL);
    const copied = (await stat(partPath)).size;
    if (copied !== sourceSize) {
      await safeUnlink(partPath).catch(() => {});
      throw new Error('Upgrade copy verification failed — sizes do not match');
    }
    await rename(partPath, destinationPath);
    return destinationPath;
  } else {
    return relocateMediaFile(sourcePath, destinationPath);
  }

  await mkdir(path.dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.picsee-upgrade`;
  try {
    await safeUnlink(tempPath);
  } catch {
    /* no temp leftover */
  }

  if (keepSource) {
    // Never rename/move out from under a torrent client.
    await copyLargeFile(sourcePath, tempPath);
    const copied = (await stat(tempPath)).size;
    if (copied !== sourceSize) {
      await safeUnlink(tempPath).catch(() => {});
      throw new Error('Upgrade copy verification failed — sizes do not match');
    }
  } else {
    try {
      await rename(sourcePath, tempPath);
    } catch {
      await copyLargeFile(sourcePath, tempPath);
      const copied = (await stat(tempPath)).size;
      if (copied !== sourceSize) {
        await safeUnlink(tempPath).catch(() => {});
        throw new Error('Upgrade copy verification failed — sizes do not match');
      }
      await safeUnlink(sourcePath);
    }
  }

  const backupPath = `${destinationPath}.picsee-prev`;
  try {
    await safeUnlink(backupPath);
  } catch {
    /* ignore */
  }
  await rename(destinationPath, backupPath);
  try {
    await rename(tempPath, destinationPath);
  } catch (error) {
    // Roll back if swap failed.
    try {
      await rename(backupPath, destinationPath);
    } catch {
      /* best effort */
    }
    throw error;
  }
  try {
    await safeUnlink(backupPath);
  } catch {
    /* leave backup if locked */
  }
  if (!keepSource) {
    await removeFolderIfEmpty(path.dirname(sourcePath));
  }
  return destinationPath;
}

/** Removes the moved file's own folder if it is now empty — never anything above it (e.g. the download root). */
async function removeFolderIfEmpty(folder: string): Promise<void> {
  try {
    if ((await readdir(folder)).length === 0) await safeRmdir(folder);
  } catch {
    /* already gone or in use */
  }
}

export function isUnderDirectory(filePath: string, root: string): boolean {
  const resolvedFile = path.resolve(filePath).toLowerCase();
  const resolvedRoot = path.resolve(root).toLowerCase();
  return resolvedFile === resolvedRoot || resolvedFile.startsWith(`${resolvedRoot}${path.sep}`);
}

function containsAnyVideo(dir: string, depth = 0): boolean {
  if (depth > 6 || !existsSync(dir)) return false;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return true; // err on the side of safety
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (containsAnyVideo(full, depth + 1)) return true;
    } else if (entry.isFile() && isVideoFile(full)) {
      return true;
    }
  }
  return false;
}

/**
 * Safely removes leftover release clutter (.nfo, extra Subs, Screens, empty folders)
 * inside a download watch subfolder AFTER the video and subtitles have been imported.
 * NEVER touches the watch root itself and NEVER removes any folder still containing a video.
 */
export function cleanupDownloadReleaseFolder(sourceFilePath: string, watchFolders: string[]): boolean {
  const sourceDir = path.resolve(path.dirname(sourceFilePath));
  const matchedRoot = watchFolders
    .map((folder) => path.resolve(folder))
    .find((root) => isUnderDirectory(sourceDir, root) && sourceDir.toLowerCase() !== root.toLowerCase());

  if (!matchedRoot) return false;

  // Walk up to the immediate child folder directly under the watch root (the release folder)
  let releaseFolder = sourceDir;
  while (path.dirname(releaseFolder).toLowerCase() !== matchedRoot.toLowerCase()) {
    const parent = path.dirname(releaseFolder);
    if (parent === releaseFolder) return false;
    releaseFolder = parent;
  }

  if (!existsSync(releaseFolder)) return false;
  if (containsAnyVideo(releaseFolder)) return false;

  try {
    safeRmSync(releaseFolder, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
