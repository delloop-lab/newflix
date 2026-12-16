import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { AppPaths } from '../config/loadPaths.js';
import { getDb, logActivity } from '../db/database.js';
import { safeUnlinkSync } from './deleteGuard.js';

export type PresetAvatar = {
  id: string;
  key: string;
  label: string;
  url: string;
};

export const PRESET_AVATARS: PresetAvatar[] = [
  { id: 'preset:classic', key: 'classic', label: 'Classic', url: '/avatars/classic.svg' },
  { id: 'preset:shades', key: 'shades', label: 'Cool', url: '/avatars/shades.svg' },
  { id: 'preset:cat', key: 'cat', label: 'Cat', url: '/avatars/cat.svg' },
  { id: 'preset:fox', key: 'fox', label: 'Fox', url: '/avatars/fox.svg' },
  { id: 'preset:panda', key: 'panda', label: 'Panda', url: '/avatars/panda.svg' },
  { id: 'preset:robot', key: 'robot', label: 'Robot', url: '/avatars/robot.svg' },
  { id: 'preset:alien', key: 'alien', label: 'Alien', url: '/avatars/alien.svg' },
  { id: 'preset:crown', key: 'crown', label: 'VIP', url: '/avatars/crown.svg' },
  { id: 'preset:popcorn', key: 'popcorn', label: 'Movie Buff', url: '/avatars/popcorn.svg' },
  { id: 'preset:rocket', key: 'rocket', label: 'Rocket', url: '/avatars/rocket.svg' },
  { id: 'preset:kids', key: 'kids', label: 'Kids', url: '/avatars/kids.svg' },
  { id: 'preset:gamer', key: 'gamer', label: 'Gamer', url: '/avatars/gamer.svg' },
];

const VALID_PRESET_IDS = new Set(PRESET_AVATARS.map((a) => a.id));

export type Profile = {
  id: number;
  name: string;
  color: string;
  avatar: string | null;
  avatarUrl: string | null;
  isPhotoAvatar: boolean;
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

function resolveAvatarFields(avatar: string | null | undefined): {
  avatar: string | null;
  avatarUrl: string | null;
  isPhotoAvatar: boolean;
} {
  const clean = String(avatar ?? '').trim();
  if (!clean) return { avatar: null, avatarUrl: null, isPhotoAvatar: false };
  if (clean.startsWith('preset:')) {
    const preset = PRESET_AVATARS.find((p) => p.id === clean);
    if (preset) return { avatar: preset.id, avatarUrl: preset.url, isPhotoAvatar: false };
    return { avatar: null, avatarUrl: null, isPhotoAvatar: false };
  }
  if (clean.startsWith('file:')) {
    const filename = path.basename(clean.slice('file:'.length));
    if (filename) {
      return {
        avatar: `file:${filename}`,
        avatarUrl: `/artwork/${encodeURIComponent(filename)}`,
        isPhotoAvatar: true,
      };
    }
  }
  return { avatar: null, avatarUrl: null, isPhotoAvatar: false };
}

function removeUploadedAvatarFile(paths: AppPaths | undefined, avatar: string | null | undefined): void {
  if (!paths || !avatar || !avatar.startsWith('file:')) return;
  const filename = path.basename(avatar.slice('file:'.length));
  if (!filename.startsWith('profile-')) return;
  const fullPath = path.join(paths.artworkCache, filename);
  if (existsSync(fullPath)) {
    try {
      safeUnlinkSync(fullPath);
    } catch {
      /* ignore file lock */
    }
  }
}

export function listProfiles(): Profile[] {
  const rows = getDb()
    .prepare(
      `SELECT p.id, p.name, p.color, p.avatar, p.created_at,
              (SELECT COUNT(*) FROM profile_watch_state w WHERE w.profile_id = p.id AND w.watched = 1) AS watched_count,
              (SELECT COUNT(*) FROM profile_watch_state w WHERE w.profile_id = p.id AND w.watched = 0 AND w.resume_position_seconds > 0) AS in_progress_count
       FROM profiles p
       ORDER BY p.id ASC`,
    )
    .all() as Array<{
      id: number;
      name: string;
      color: string;
      avatar: string | null;
      created_at: string;
      watched_count: number;
      in_progress_count: number;
    }>;

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    color: row.color,
    ...resolveAvatarFields(row.avatar),
    createdAt: row.created_at,
    watchedCount: row.watched_count,
    inProgressCount: row.in_progress_count,
  }));
}

export function getProfileById(id: number): Profile | null {
  const row = getDb()
    .prepare(`SELECT id, name, color, avatar, created_at FROM profiles WHERE id = ?`)
    .get(id) as
    | { id: number; name: string; color: string; avatar: string | null; created_at: string }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    ...resolveAvatarFields(row.avatar),
    createdAt: row.created_at,
  };
}

export function getDefaultProfileId(): number {
  const row = getDb()
    .prepare(`SELECT id FROM profiles ORDER BY id ASC LIMIT 1`)
    .get() as { id: number } | undefined;
  if (row) return row.id;
  const info = getDb()
    .prepare(`INSERT INTO profiles (name, color, avatar) VALUES ('Main', '#e50914', 'preset:classic')`)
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
  const parsed =
    explicit !== undefined && explicit !== null && String(explicit).trim() !== ''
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

export function rememberActiveProfileForIp(
  clientIp: string | null | undefined,
  profileId: number,
): Profile {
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

function sanitizeAvatarInput(
  avatar: string | null | undefined,
  fallbackIndex?: number,
): string | null {
  if (avatar === null || avatar === '') return null;
  const raw = String(avatar ?? '').trim();
  if (!raw) {
    if (fallbackIndex !== undefined) {
      return PRESET_AVATARS[fallbackIndex % PRESET_AVATARS.length]?.id ?? 'preset:classic';
    }
    return null;
  }
  if (VALID_PRESET_IDS.has(raw)) return raw;
  return null;
}

export function createProfile(name: string, color?: string, avatar?: string | null): Profile {
  const cleanName = String(name ?? '').trim().slice(0, 32);
  if (!cleanName) throw new Error('Profile name is required');

  const existing = listProfiles();
  if (existing.some((p) => p.name.toLowerCase() === cleanName.toLowerCase())) {
    throw new Error(`A profile named "${cleanName}" already exists`);
  }

  const pickedColor = sanitizeColor(color, existing.length);
  const pickedAvatar =
    avatar === null || avatar === ''
      ? null
      : sanitizeAvatarInput(avatar, existing.length);

  const info = getDb()
    .prepare(`INSERT INTO profiles (name, color, avatar) VALUES (?, ?, ?)`)
    .run(cleanName, pickedColor, pickedAvatar);

  const created = getProfileById(Number(info.lastInsertRowid))!;
  logActivity('info', 'profiles', `Created profile "${created.name}"`, { id: created.id });
  return created;
}

export function updateProfile(
  id: number,
  patch: { name?: string; color?: string; avatar?: string | null },
  paths?: AppPaths,
): Profile {
  const current = getProfileById(id);
  if (!current) throw new Error('Profile not found');

  const nextName =
    patch.name !== undefined ? String(patch.name).trim().slice(0, 32) : current.name;
  if (!nextName) throw new Error('Profile name cannot be empty');

  const duplicate = getDb()
    .prepare(`SELECT id FROM profiles WHERE LOWER(name) = LOWER(?) AND id != ?`)
    .get(nextName, id) as { id: number } | undefined;
  if (duplicate) throw new Error(`A profile named "${nextName}" already exists`);

  const nextColor =
    patch.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(patch.color.trim())
      ? patch.color.trim().toLowerCase()
      : current.color;

  let nextAvatar = current.avatar;
  if (patch.avatar !== undefined) {
    nextAvatar = patch.avatar === null || patch.avatar === '' ? null : sanitizeAvatarInput(patch.avatar);
    if (current.avatar && current.avatar.startsWith('file:') && current.avatar !== nextAvatar) {
      removeUploadedAvatarFile(paths, current.avatar);
    }
  }

  getDb()
    .prepare(`UPDATE profiles SET name = ?, color = ?, avatar = ? WHERE id = ?`)
    .run(nextName, nextColor, nextAvatar, id);

  logActivity('info', 'profiles', `Updated profile "${nextName}"`, { id });
  return getProfileById(id)!;
}

export function uploadProfilePhoto(paths: AppPaths, id: number, dataUrl: string): Profile {
  const current = getProfileById(id);
  if (!current) throw new Error('Profile not found');

  const match = String(dataUrl ?? '').match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    throw new Error('Please upload a valid PNG, JPG, WebP, or GIF image.');
  }

  const rawExt = match[1].toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
  const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (buffer.length === 0) throw new Error('Uploaded image is empty.');
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error('Image is too large (max 5 MB).');
  }

  mkdirSync(paths.artworkCache, { recursive: true });
  const filename = `profile-${id}-${Date.now()}.${ext}`;
  writeFileSync(path.join(paths.artworkCache, filename), buffer);

  if (current.avatar && current.avatar.startsWith('file:')) {
    removeUploadedAvatarFile(paths, current.avatar);
  }

  getDb()
    .prepare(`UPDATE profiles SET avatar = ? WHERE id = ?`)
    .run(`file:${filename}`, id);

  logActivity('info', 'profiles', `Uploaded custom photo for profile "${current.name}"`, {
    id,
    filename,
  });
  return getProfileById(id)!;
}

export function deleteProfile(id: number, paths?: AppPaths): { ok: true; deletedName: string } {
  const current = getProfileById(id);
  if (!current) throw new Error('Profile not found');

  const count = (
    getDb().prepare(`SELECT COUNT(*) AS count FROM profiles`).get() as { count: number }
  ).count;
  if (count <= 1) {
    throw new Error('Cannot delete the last remaining profile');
  }

  removeUploadedAvatarFile(paths, current.avatar);
  getDb().prepare(`DELETE FROM profiles WHERE id = ?`).run(id);
  for (const [ip, pid] of activeProfileByIp.entries()) {
    if (pid === id) activeProfileByIp.delete(ip);
  }
  logActivity('info', 'profiles', `Deleted profile "${current.name}"`, { id });
  return { ok: true, deletedName: current.name };
}
