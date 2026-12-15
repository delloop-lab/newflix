/**
 * Shared rules for when a download is ready to import / when a finished
 * download should replace a smaller (often premature) library copy.
 *
 * External clients (qBittorrent, etc.) write final-named files onto watch folders
 * (often SMB/NAS). Allocated-bytes probes are useless there, and size can look
 * "complete" while the torrent is still open — so we require long quiet windows,
 * an unlocked file handle, and never move/rename the client's path.
 */

/** Local disk: ~3 × 15s monitor ticks. */
export const LOCAL_STABLE_CHECKS = 3;
/**
 * NAS/SMB: ~20 × 15s monitor ticks (~5 minutes unchanged size).
 * Allocated-bytes probes are useless on SMB, and qBittorrent preallocation
 * makes a partial file look "full size" long before it is finished.
 */
export const REMOTE_STABLE_CHECKS = 20;

/** Minimum age since last mtime before autoLibrary / monitor will probe. */
export const LOCAL_MIN_QUIET_MS = 45_000;
/** NAS: wait 10 minutes after last write before ffprobe / import. */
export const REMOTE_MIN_QUIET_MS = 600_000;

/** Back off after an incomplete/locked probe so we do not hammer SMB. */
export const LOCAL_VERIFY_BACKOFF_MS = 60_000;
export const REMOTE_VERIFY_BACKOFF_MS = 300_000;

/** Incoming must be at least this much larger than the library copy to upgrade. */
export const UPGRADE_SIZE_RATIO = 1.05;

/** Incomplete suffixes used by torrent/browser clients (matched case-insensitively). */
export const INCOMPLETE_DOWNLOAD_SUFFIXES = [
  '.picsee-part',
  '.!qb',
  '.!ut',
  '.part',
  '.crdownload',
  '.tmp',
  '.bc!',
  '.download',
] as const;

export function neededStableChecks(isRemote: boolean): number {
  return isRemote ? REMOTE_STABLE_CHECKS : LOCAL_STABLE_CHECKS;
}

export function minQuietAgeMs(isRemote: boolean): number {
  return isRemote ? REMOTE_MIN_QUIET_MS : LOCAL_MIN_QUIET_MS;
}

export function verifyBackoffMs(isRemote: boolean): number {
  return isRemote ? REMOTE_VERIFY_BACKOFF_MS : LOCAL_VERIFY_BACKOFF_MS;
}

export function hasIncompleteDownloadSuffix(filePath: string): boolean {
  const lower = String(filePath || '').toLowerCase();
  if (!lower) return false;
  return INCOMPLETE_DOWNLOAD_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * True when the incoming download is meaningfully larger than the library copy
 * and should replace it (typical after a premature import of a partial file).
 */
export function shouldUpgradeLibraryCopy(
  incomingBytes: number,
  libraryBytes: number,
): boolean {
  const incoming = Math.max(0, Number(incomingBytes) || 0);
  const library = Math.max(0, Number(libraryBytes) || 0);
  if (incoming <= 0) return false;
  if (library <= 0) return true;
  return incoming > library * UPGRADE_SIZE_RATIO;
}
