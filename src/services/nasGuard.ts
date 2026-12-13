import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';

const execFileAsync = promisify(execFile);

/**
 * Windows mapped SMB drives (Z:\, W:\) can wedge Node forever on existsSync /
 * readdirSync / even fs.promises — a single stuck call freezes admin + Fire TV.
 *
 * Rules:
 * - Never touch remote paths with sync fs on the HTTP thread.
 * - Probe remote paths only via a killable child process with a hard timeout.
 */

const LOCAL_ROOT = path.resolve(os.homedir()).slice(0, 3).toLowerCase(); // e.g. "c:\"
const PROJECT_DRIVE = path.resolve(process.cwd()).slice(0, 3).toLowerCase();

export function isLikelyRemotePath(targetPath: string): boolean {
  if (process.platform !== 'win32') return false;
  const trimmed = String(targetPath || '').trim();
  if (!trimmed) return false;
  // UNC shares
  if (trimmed.startsWith('\\\\') || trimmed.startsWith('//')) return true;
  const drive = trimmed.match(/^([a-zA-Z]):[\\/]/);
  if (!drive) return false;
  const root = `${drive[1].toLowerCase()}:\\`;
  // Treat anything that isn't this PC's system/project drive as potentially SMB.
  return root !== LOCAL_ROOT && root !== PROJECT_DRIVE;
}

/**
 * Killable reachability check. Safe to call from the main process — on timeout the
 * child is killed and we return false without freezing the event loop.
 */
export async function probePathReachable(targetPath: string, timeoutMs = 2500): Promise<boolean> {
  if (!targetPath) return false;
  if (!isLikelyRemotePath(targetPath)) {
    // Local SSD — cheap sync check is fine.
    try {
      return existsSync(targetPath);
    } catch {
      return false;
    }
  }

  if (process.platform !== 'win32') return true;

  try {
    // `dir /b` forces a real directory listing through cmd; timeout kills the child.
    await execFileAsync('cmd.exe', ['/d', '/s', '/c', `dir /b "${targetPath}" >nul 2>&1`], {
      windowsHide: true,
      timeout: timeoutMs,
    });
    return true;
  } catch {
    return false;
  }
}

export async function waitForRemotePath(
  targetPath: string,
  options?: { timeoutMs?: number; retries?: number; gapMs?: number },
): Promise<boolean> {
  const timeoutMs = options?.timeoutMs ?? 2500;
  const retries = options?.retries ?? 3;
  const gapMs = options?.gapMs ?? 15_000;
  for (let i = 0; i < retries; i += 1) {
    if (await probePathReachable(targetPath, timeoutMs)) return true;
    if (i + 1 < retries) {
      await new Promise<void>((resolve) => setTimeout(resolve, gapMs));
    }
  }
  return false;
}
