import { open } from 'node:fs/promises';

/**
 * Best-effort check: can we open the file for read+write?
 * qBittorrent (and similar) often hold an exclusive write handle on SMB —
 * if this fails with a sharing/lock error, PicSee must not move/rename/delete
 * or even ffprobe it (opening competes with the client and can error the torrent).
 */
export async function isFileLockedByAnotherWriter(filePath: string): Promise<boolean> {
  try {
    const handle = await open(filePath, 'r+');
    await handle.close();
    return false;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    const code = String(err.code || '');
    // Windows SMB + qBittorrent commonly surface as EBUSY / EPERM / EACCES /
    // UNKNOWN with "cannot open the file".
    if (
      code === 'EBUSY' ||
      code === 'EPERM' ||
      code === 'EACCES' ||
      code === 'EAGAIN' ||
      code === 'ETXTBSY'
    ) {
      return true;
    }
    const message = String(err.message || '').toLowerCase();
    if (
      message.includes('cannot open the file') ||
      message.includes('being used by another process') ||
      message.includes('resource busy') ||
      message.includes('locked') ||
      message.includes('user-mapped section open')
    ) {
      return true;
    }
    // Missing file / other errors: treat as not locked so callers can handle missing.
    return false;
  }
}
