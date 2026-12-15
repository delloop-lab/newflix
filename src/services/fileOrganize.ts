import { existsSync, rmSync, readdirSync } from 'node:fs';
import { access, constants, copyFile, mkdir, readdir, rename, rmdir, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { isVideoFile } from './filenameParse.js';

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
    await unlink(partPath).catch(() => {});
    try {
      await copyFile(sourcePath, partPath, constants.COPYFILE_EXCL);
      const copiedSize = (await stat(partPath)).size;
      if (copiedSize !== sourceSize) {
        throw new Error('Copy verification failed — sizes do not match');
      }
      await rename(partPath, destinationPath);
    } catch (error) {
      await unlink(partPath).catch(() => {});
      throw error;
    }
    await unlink(sourcePath);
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
    await unlink(partPath).catch(() => {});
    await copyFile(sourcePath, partPath, constants.COPYFILE_EXCL);
    const copied = (await stat(partPath)).size;
    if (copied !== sourceSize) {
      await unlink(partPath).catch(() => {});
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
    await unlink(tempPath);
  } catch {
    /* no temp leftover */
  }

  if (keepSource) {
    // Never rename/move out from under a torrent client.
    await copyFile(sourcePath, tempPath);
    const copied = (await stat(tempPath)).size;
    if (copied !== sourceSize) {
      await unlink(tempPath).catch(() => {});
      throw new Error('Upgrade copy verification failed — sizes do not match');
    }
  } else {
    try {
      await rename(sourcePath, tempPath);
    } catch {
      await copyFile(sourcePath, tempPath);
      const copied = (await stat(tempPath)).size;
      if (copied !== sourceSize) {
        await unlink(tempPath).catch(() => {});
        throw new Error('Upgrade copy verification failed — sizes do not match');
      }
      await unlink(sourcePath);
    }
  }

  const backupPath = `${destinationPath}.picsee-prev`;
  try {
    await unlink(backupPath);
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
    await unlink(backupPath);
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
    if ((await readdir(folder)).length === 0) await rmdir(folder);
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
    rmSync(releaseFolder, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}
