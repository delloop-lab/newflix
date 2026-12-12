import Database from 'better-sqlite3';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppPaths } from '../config/loadPaths.js';

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    throw new Error('Database has not been initialised yet.');
  }
  return db;
}

export function initDatabase(paths: AppPaths): Database.Database {
  const dir = path.dirname(paths.database);
  mkdirSync(dir, { recursive: true });

  if (db) {
    try {
      db.close();
    } catch {
      /* ignore close errors when switching database files */
    }
    db = null;
  }

  db = new Database(paths.database);
  db.pragma('foreign_keys = ON');
  db.pragma('journal_mode = WAL');

  const schemaPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema.sql');
  const schema = readFileSync(schemaPath, 'utf8');
  db.exec(schema);

  seedDefaults(db, paths);
  return db;
}

function seedDefaults(database: Database.Database, paths: AppPaths): void {
  const upsert = database.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (@key, @value, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = datetime('now')
  `);

  const defaults: Record<string, string> = {
    app_name: 'Newflix',
    environment: paths.environment,
    movies_path: paths.movies,
    tv_path: paths.tv,
    never_auto_delete: 'true',
    never_overwrite: 'true',
    never_seed: 'true',
    require_confirmation_for_destructive: 'true',
  };

  const tx = database.transaction(() => {
    for (const [key, value] of Object.entries(defaults)) {
      upsert.run({ key, value });
    }

    // Ensure profiles.avatar column exists on existing SQLite databases.
    const profileCols = database.prepare(`PRAGMA table_info(profiles)`).all() as Array<{ name: string }>;
    if (!profileCols.some((c) => c.name === 'avatar')) {
      database.exec(`ALTER TABLE profiles ADD COLUMN avatar TEXT`);
      database.exec(`UPDATE profiles SET avatar = 'preset:classic' WHERE avatar IS NULL`);
    }

    // Ensure at least one default user profile exists and migrate legacy watch progress once.
    const profileCount = (
      database.prepare('SELECT COUNT(*) AS count FROM profiles').get() as { count: number }
    ).count;
    if (profileCount === 0) {
      const info = database
        .prepare(`INSERT INTO profiles (name, color, avatar) VALUES ('Main', '#e50914', 'preset:classic')`)
        .run();
      const defaultProfileId = Number(info.lastInsertRowid);

      database
        .prepare(
          `INSERT OR IGNORE INTO profile_watch_state (profile_id, media_type, media_id, watched, resume_position_seconds)
           SELECT ?, 'movie', id, watched, resume_position_seconds
           FROM movies
           WHERE watched = 1 OR resume_position_seconds > 0`,
        )
        .run(defaultProfileId);

      database
        .prepare(
          `INSERT OR IGNORE INTO profile_watch_state (profile_id, media_type, media_id, watched, resume_position_seconds)
           SELECT ?, 'episode', id, watched, resume_position_seconds
           FROM episodes
           WHERE watched = 1 OR resume_position_seconds > 0`,
        )
        .run(defaultProfileId);
    }
  });
  tx();
}

export function logActivity(
  level: 'info' | 'warn' | 'error',
  category: string,
  message: string,
  details?: unknown,
): void {
  getDb()
    .prepare(
      `INSERT INTO activity_log (level, category, message, details)
       VALUES (?, ?, ?, ?)`,
    )
    .run(level, category, message, details ? JSON.stringify(details) : null);
}

export function getSetting(key: string): string | null {
  const row = getDb()
    .prepare(`SELECT value FROM settings WHERE key = ?`)
    .get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  getDb()
    .prepare(
      `INSERT INTO settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = datetime('now')`,
    )
    .run(key, value);
}

export function databaseFileExists(paths: AppPaths): boolean {
  return existsSync(paths.database);
}
