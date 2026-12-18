PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS movies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  sort_title TEXT,
  year INTEGER,
  overview TEXT,
  runtime_minutes INTEGER,
  rating REAL,
  genres TEXT,
  poster_path TEXT,
  backdrop_path TEXT,
  tmdb_id INTEGER,
  collection_id INTEGER,
  collection_name TEXT,
  file_path TEXT NOT NULL UNIQUE,
  file_size INTEGER,
  file_hash TEXT,
  container TEXT,
  video_codec TEXT,
  audio_codec TEXT,
  width INTEGER,
  height INTEGER,
  duration_seconds REAL,
  watched INTEGER NOT NULL DEFAULT 0,
  resume_position_seconds REAL NOT NULL DEFAULT 0,
  date_added TEXT NOT NULL DEFAULT (datetime('now')),
  date_modified TEXT,
  import_source TEXT NOT NULL DEFAULT 'download',
  identified INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS series (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  sort_title TEXT,
  year INTEGER,
  overview TEXT,
  genres TEXT,
  poster_path TEXT,
  backdrop_path TEXT,
  tmdb_id INTEGER,
  folder_path TEXT NOT NULL UNIQUE,
  watched INTEGER NOT NULL DEFAULT 0,
  date_added TEXT NOT NULL DEFAULT (datetime('now')),
  identified INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS episodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL,
  episode_number INTEGER NOT NULL,
  title TEXT,
  overview TEXT,
  runtime_minutes INTEGER,
  still_path TEXT,
  file_path TEXT NOT NULL UNIQUE,
  file_size INTEGER,
  watched INTEGER NOT NULL DEFAULT 0,
  resume_position_seconds REAL NOT NULL DEFAULT 0,
  date_added TEXT NOT NULL DEFAULT (datetime('now')),
  import_source TEXT NOT NULL DEFAULT 'download',
  UNIQUE(series_id, season_number, episode_number, file_path)
);

CREATE TABLE IF NOT EXISTS subtitles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'episode')),
  media_id INTEGER NOT NULL,
  language TEXT,
  file_path TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'local',
  preferred INTEGER NOT NULL DEFAULT 0,
  date_added TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(file_path)
);

CREATE TABLE IF NOT EXISTS processing_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'review', 'processing', 'done', 'error', 'skipped')),
  media_guess TEXT,
  title_guess TEXT,
  year_guess INTEGER,
  duplicate_of TEXT,
  error_message TEXT,
  requires_confirmation INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS download_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  event_type TEXT NOT NULL,
  stable INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS activity_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL DEFAULT 'info',
  category TEXT NOT NULL,
  message TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS duplicates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  media_type TEXT NOT NULL,
  title TEXT,
  path_a TEXT NOT NULL,
  path_b TEXT NOT NULL,
  reason TEXT,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS profiles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  color TEXT NOT NULL DEFAULT '#e50914',
  avatar TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS profile_watch_state (
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'episode')),
  media_id INTEGER NOT NULL,
  watched INTEGER NOT NULL DEFAULT 0,
  resume_position_seconds REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, media_type, media_id)
);

CREATE TABLE IF NOT EXISTS profile_ratings (
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series', 'episode')),
  media_id INTEGER NOT NULL,
  rating TEXT NOT NULL CHECK (rating IN ('okay', 'good', 'great')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, media_type, media_id)
);

CREATE TABLE IF NOT EXISTS profile_watchlist (
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
  media_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, media_type, media_id)
);

CREATE INDEX IF NOT EXISTS idx_watchlist_profile_added
  ON profile_watchlist(profile_id, created_at DESC);

CREATE TABLE IF NOT EXISTS continue_watching_dismissed (
  profile_id INTEGER NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'episode')),
  media_id INTEGER NOT NULL,
  dismissed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, media_type, media_id)
);

CREATE TABLE IF NOT EXISTS trailers_cache (
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'series')),
  media_id INTEGER NOT NULL,
  tmdb_id INTEGER,
  videos_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (media_type, media_id)
);

CREATE TABLE IF NOT EXISTS media_health_cache (
  media_type TEXT NOT NULL CHECK (media_type IN ('movie', 'episode')),
  media_id INTEGER NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  file_mtime_ms INTEGER NOT NULL DEFAULT 0,
  code TEXT NOT NULL DEFAULT 'ok',
  reason TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (media_type, media_id)
);

CREATE TABLE IF NOT EXISTS episode_alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  series_id INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE,
  season_number INTEGER NOT NULL,
  episode_number INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('new', 'missing')),
  release_name TEXT NOT NULL,
  info_hash TEXT,
  magnet TEXT,
  link TEXT,
  source TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  seeders INTEGER NOT NULL DEFAULT 0,
  dismissed INTEGER NOT NULL DEFAULT 0,
  discovered_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(series_id, season_number, episode_number)
);

CREATE TABLE IF NOT EXISTS series_watch_state (
  series_id INTEGER PRIMARY KEY REFERENCES series(id) ON DELETE CASCADE,
  muted INTEGER NOT NULL DEFAULT 0,
  last_checked_at TEXT
);

CREATE TABLE IF NOT EXISTS torlnk_jobs (
  id TEXT PRIMARY KEY,
  info_hash TEXT,
  name TEXT NOT NULL,
  magnet TEXT,
  link TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  progress INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  retries INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);

-- Paths intentionally removed from the catalogue. Prevents auto-scan from
-- re-importing leftover files after an admin "delete from catalogue" action.
CREATE TABLE IF NOT EXISTS library_exclusions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  path_key TEXT NOT NULL UNIQUE,
  title TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Titles wanted from trailers / discovery; Ready when a proper WEB-DL/WEBRip/BluRay appears.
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

CREATE INDEX IF NOT EXISTS idx_movies_title ON movies(sort_title, title);
CREATE INDEX IF NOT EXISTS idx_movies_year ON movies(year);
CREATE INDEX IF NOT EXISTS idx_episodes_series ON episodes(series_id, season_number, episode_number);
CREATE INDEX IF NOT EXISTS idx_queue_status ON processing_queue(status);
CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_log(created_at);
CREATE INDEX IF NOT EXISTS idx_pws_profile_recent ON profile_watch_state(profile_id, media_type, watched, updated_at DESC);
