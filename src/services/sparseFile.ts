import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isLikelyRemotePath } from './nasGuard.js';

const execFileAsync = promisify(execFile);

/**
 * For sparse torrent files, Node's size is the *logical* final size.
 * Real progress is allocated on-disk bytes (Windows: fsutil sparse queryrange).
 *
 * Must stay async — sync fsutil on NAS/SMB paths freezes the whole server
 * (Fire TV / admin UI stop responding while downloads are scanned).
 *
 * Skip fsutil on SMB/NAS entirely: opening sparse ranges there can lock the
 * file ("user-mapped section open") and make qBittorrent error mid-download.
 */
export async function getAllocatedBytes(filePath: string, logicalSize: number): Promise<number> {
  if (process.platform !== 'win32') return logicalSize;
  if (isLikelyRemotePath(filePath)) return logicalSize;
  try {
    const { stdout } = await execFileAsync('fsutil', ['sparse', 'queryrange', filePath], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 800,
    });
    const matches = [...String(stdout).matchAll(/Length:\s*(0x[0-9a-fA-F]+|\d+)/gi)];
    if (!matches.length) {
      // Not sparse / no ranges reported — treat as fully allocated.
      return logicalSize;
    }
    let allocated = 0;
    for (const match of matches) {
      const raw = match[1];
      allocated += raw.toLowerCase().startsWith('0x')
        ? Number.parseInt(raw, 16)
        : Number.parseInt(raw, 10);
    }
    return Math.min(logicalSize, Math.max(0, allocated));
  } catch {
    return logicalSize;
  }
}

export function isEffectivelyComplete(allocatedBytes: number, logicalSize: number): boolean {
  if (logicalSize <= 0) return false;
  return allocatedBytes / logicalSize >= 0.985;
}
