import { getDb, logActivity } from '../db/database.js';

export type Profile = {
  id: number;
  name: string;
  color: string;
  createdAt: string;
  watchedCount?: number;
  inProgressCount?: number;
};

export const PROFILE_PALETTE = [
  '#e50914', // Newflix Red
  '#2563eb', // Royal Blue
  '#10b981', // Emerald
  '#f59e0b', // Amber
  '#8b5cf6', // Violet
  '#ec4899', // Rose
  '#06b6d4', // Cyan
  '#f97316', // Orange
];

const activeProfileByIp = new Map<string, number>();

export function listProfiles(): Profile[] {
  const rows = getDb()
    .prepare(
      `SELECT p.id, p.name, p.color, p.created_at,
              (SELECT COUNT(*) FROM profile_watch_state w WHERE w.profile_id = p.id AND w.watched = 1) AS watched_count,
              (SELECT COUNT(*) FROM profile_watch_state w WHERE w.profile_id = p.id AND w.watched = 0 AND w.resume_position_seconds > 0) AS in_progress_count
       FROM profiles p
       ORDER BY p.id ASC`,
    )
    .all() as Array<{
      id: number;
      name: string;
      color: string;
      created_at: string;
      watched_count: number;
      in_progress_count: number;
    }>;

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    color: row.color,
    createdAt: row.created_at,
    watchedCount: row.watched_count,
    inProgressCount: row.in_progress_count,
  }));
}

export function getProfileById(id: number): Profile | null {
  const row = getDb()
    .prepare(`SELECT id, name, color, created_at FROM profiles WHERE id = ?`)
    .get(id) as { id: number; name: string; color: string; created_at: string } | undefined;
  if (!row) return null;
  return { id: row.id, name: row.name, color: row.color, createdAt: row.created_at };
}

export function getDefaultProfileId(): number {
  const row = getDb()
    .prepare(`SELECT id FROM profiles ORDER BY id ASC LIMIT 1`)
    .get() as { id: number } | undefined;
  if (row) return row.id;
  const info = getDb()
    .prepare(`INSERT INTO profiles (name, color) VALUES ('Main', '#e50914')`)
    .run();
  return Number(info.lastInsertRowid);
}

/**
 * Resolve which profile a TV request belongs to:
 * 1. Explicit header X-Profile-Id or query ?profileId= (also remembered per client IP for native ExoPlayer).
 * 2. Last active profile remembered for this client IP (so Fire TV native ExoPlayer reports progress under the active profile without APK changes).
 * 3. Default first profile.
 */
export function resolveProfileId(explicit?: string | number | null, clientIp?: string | null): number {
  const ipKey = clientIp ? String(clientIp).trim() : '';
  const parsed = explicit !== undefined && explicit !== null && String(explicit).trim() !== ''
    ? Number(explicit)
    : NaN;

  if (Number.isFinite(parsed) && parsed > 0) {
    const existing = getProfileById(parsed);
    if (existing) {
      if (ipKey) activeProfileByIp.set(ipKey, existing.id);
      return existing.id;
    }
  }

  if (ipKey) {
    const remembered = activeProfileByIp.get(ipKey);
    if (remembered && getProfileById(remembered)) {
      return remembered;
    }
  }

  return getDefaultProfileId();
}

export function rememberActiveProfileForIp(clientIp: string | null | undefined, profileId: number): Profile {
  const profile = getProfileById(profileId);
  if (!profile) throw new Error('Profile not found');
  const ipKey = clientIp ? String(clientIp).trim() : '';
  if (ipKey) activeProfileByIp.set(ipKey, profile.id);
  return profile;
}

function sanitizeColor(color: string | undefined, existingCount: number): string {
  const raw = String(color ?? '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toLowerCase();
  return PROFILE_PALETTE[existingCount % PROFILE_PALETTE.length] ?? '#e50914';
}

export function createProfile(name: string, color?: string): Profile {
  const cleanName = String(name ?? '').trim().slice(0, 32);
  if (!cleanName) throw new Error('Profile name is required');

  const existing = listProfiles();
  if (existing.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`A profile named "${cleanName}" already exists`);
  }

  const pickedColor = sanitizeColor(color, existing.length);
  const info = getDb()
    .prepare(`INSERT INTO profiles (name, color) VALUES (?, ?)`)
    .run(cleanName, pickedColor);

  const created = getProfileById(Number(info.lastInsertRowid))!;
  logActivity('info', 'profiles', `Created profile "${created.name}"`, { id: created.id });
  return created;
}

export function updateProfile(id: number, patch: { name?: string; color?: string }): Profile {
  const current = getProfileById(id);
  if (!current) throw new Error('Profile not found');

  const nextName = patch.name !== undefined ? String(patch.name).trim().slice(0, 32) : current.name;
  if (!nextName) throw new Error('Profile name cannot be empty');

  const duplicate = getDb()
    .prepare(`SELECT id FROM profiles WHERE LOWER(name) = LOWER(?) AND id != ?`)
    .get(nextName, id) as { id: number } | undefined;
  if (duplicate) throw new Error(`A profile named "${nextName}" already exists`);

  const nextColor = patch.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(patch.color.trim())
    ? patch.color.trim().toLowerCase()
    : current.color;

  getDb()
    .prepare(`UPDATE profiles SET name = ?, color = ? WHERE id = ?`)
    .run(nextName, nextColor, id);

  logActivity('info', 'profiles', `Updated profile "${nextName}"`, { id });
  return getProfileById(id)!;
}

export function deleteProfile(id: number): { ok: true; deletedName: string } {
  const current = getProfileById(id);
  if (!current) throw new Error('Profile not found');

  const count = (
    getDb().prepare(`SELECT COUNT(*) AS count FROM profiles`).get() as { count: number }
  ).count;
  if (count <= 1) {
    throw new Error('Cannot delete the last remaining profile');
  }

  getDb().prepare(`DELETE FROM profiles WHERE id = ?`).run(id);
  for (const [ip, pid] of activeProfileByIp.entries()) {
    if (pid === id) activeProfileByIp.delete(ip);
  }
  logActivity('info', 'profiles', `Deleted profile "${current.name}"`, { id });
  return { ok: true, deletedName: current.name };
}
