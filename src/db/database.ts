import Database from 'better-sqlite3';
import { copyFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getProjectRoot, type AppPaths } from '../config/loadPaths.js';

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
    app_name: 'PicSee',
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

    // Ensure import_source, collection_id, and collection_name columns exist on movies for existing SQLite databases.
    const movieCols = database.prepare(`PRAGMA table_info(movies)`).all() as Array<{ name: string }>;
    if (!movieCols.some((c) => c.name === 'import_source')) {
      database.exec(`ALTER TABLE movies ADD COLUMN import_source TEXT NOT NULL DEFAULT 'download'`);
    }
    if (!movieCols.some((c) => c.name === 'collection_id')) {
      database.exec(`ALTER TABLE movies ADD COLUMN collection_id INTEGER`);
    }
    if (!movieCols.some((c) => c.name === 'collection_name')) {
      database.exec(`ALTER TABLE movies ADD COLUMN collection_name TEXT`);
    }
    database.exec(`CREATE INDEX IF NOT EXISTS idx_movies_collection ON movies(collection_id)`);
    const episodeCols = database.prepare(`PRAGMA table_info(episodes)`).all() as Array<{ name: string }>;
    if (!episodeCols.some((c) => c.name === 'import_source')) {
      database.exec(`ALTER TABLE episodes ADD COLUMN import_source TEXT NOT NULL DEFAULT 'download'`);
    }
    if (!episodeCols.some((c) => c.name === 'still_path')) {
      database.exec(`ALTER TABLE episodes ADD COLUMN still_path TEXT`);
    }

    // Per-profile My List / Watchlist (movies + series).
    database.exec(`
      CREATE TABLE IF NOT EXISTS profile_watchlist (
        profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
        media_id INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (profile_id, media_type, media_id)
      );
      CREATE INDEX IF NOT EXISTS idx_watchlist_profile_added
        ON profile_watchlist(profile_id, created_at DESC);
    `);

    // Trailer / discovery download wishlist (manual confirm when a proper release appears).
    database.exec(`
      CREATE TABLE IF NOT EXISTS download_wishlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
        tmdb_id INTEGER NOT NULL,
        title TEXT NOT NULL,
        year INTEGER,
        poster_url TEXT,
        library_id INTEGER,
        status TEXT NOT NULL DEFAULT 'watching' CHECK (status IN ('watching', 'ready', 'queued')),
        match_name TEXT,
        match_magnet TEXT,
        match_info_hash TEXT,
        match_size_bytes INTEGER,
        match_seeders INTEGER,
        match_source TEXT,
        last_checked_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        UNIQUE(media_type, tmdb_id)
      );
      CREATE INDEX IF NOT EXISTS idx_download_wishlist_status
        ON download_wishlist(status, updated_at DESC);
    `);

    // Allow per-episode ratings (existing DBs may still have movie|series-only CHECK).
    const ratingTableSql = (
      database.prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'profile_ratings'`).get() as
        | { sql?: string }
        | undefined
    )?.sql;
    if (ratingTableSql && !ratingTableSql.includes("'episode'")) {
      database.exec(`
        CREATE TABLE profile_ratings_v2 (
          profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
          media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series', 'episode')),
          media_id INTEGER NOT NULL,
          rating TEXT NOT NULL CHECK (rating IN ('okay', 'good', 'great')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          PRIMARY KEY (profile_id, media_type, media_id)
        );
        INSERT INTO profile_ratings_v2 (profile_id, media_type, media_id, rating, updated_at)
          SELECT profile_id, media_type, media_id, rating, updated_at FROM profile_ratings;
        DROP TABLE profile_ratings;
        ALTER TABLE profile_ratings_v2 RENAME TO profile_ratings;
      `);
    }

    // Ensure at least one default user profile exists and migrate legacy watch progress once.
    const profileCount = (
      database.prepare('SELECT COUNT(*) AS count FROM profiles').get() as { count: number }
    ).count;
    if (profileCount === 0) {
      const projectRoot = getProjectRoot();
      const seedFile = path.join(projectRoot, 'config', 'profiles.seed.json');
      const seedAvatarsDir = path.join(projectRoot, 'config', 'seed-avatars');
      let seededProfiles: Array<{ name: string; color?: string; avatar?: string }> = [];

      if (existsSync(seedFile)) {
        try {
          const parsed = JSON.parse(readFileSync(seedFile, 'utf8').replace(/^\uFEFF/, '')) as unknown;
          if (Array.isArray(parsed)) {
            seededProfiles = parsed.filter(
              (entry): entry is { name: string; color?: string; avatar?: string } =>
                Boolean(entry && typeof entry === 'object' && typeof (entry as { name?: unknown }).name === 'string' && (entry as { name: string }).name.trim()),
            );
          }
        } catch {
          seededProfiles = [];
        }
      }

      const insertProfile = database.prepare(
        `INSERT INTO profiles (name, color, avatar) VALUES (?, ?, ?)`,
      );
      let defaultProfileId = 0;

      if (seededProfiles.length > 0) {
        try {
          mkdirSync(paths.artworkCache, { recursive: true });
        } catch {
          /* ignore */
        }
        for (const prof of seededProfiles) {
          let avatarVal = typeof prof.avatar === 'string' && prof.avatar.trim() ? prof.avatar.trim() : 'preset:classic';
          if (avatarVal.startsWith('file:')) {
            const fileName = path.basename(avatarVal.slice(5));
            const srcAvatar = path.join(seedAvatarsDir, fileName);
            const destAvatar = path.join(paths.artworkCache, fileName);
            if (existsSync(srcAvatar)) {
              try {
                if (!existsSync(destAvatar)) {
                  copyFileSync(srcAvatar, destAvatar);
                }
                avatarVal = `file:${fileName}`;
              } catch {
                avatarVal = 'preset:classic';
              }
            } else if (!existsSync(destAvatar)) {
              avatarVal = 'preset:classic';
            }
          }
          const colorVal = typeof prof.color === 'string' && prof.color.trim() ? prof.color.trim() : '#e50914';
          const info = insertProfile.run(prof.name.trim(), colorVal, avatarVal);
          if (!defaultProfileId) defaultProfileId = Number(info.lastInsertRowid);
        }
      } else {
        const info = insertProfile.run('Main', '#e50914', 'preset:classic');
        defaultProfileId = Number(info.lastInsertRowid);
      }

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
