# PicSee (Newflix)

A self-hosted home media management and playback server built with **Node.js**, **TypeScript**, **Fastify**, and **SQLite (`better-sqlite3`)**.

PicSee provides a browser-based **Admin Dashboard** (`/`), a 10-foot **TV Web UI** (`/tv/`), and an optional native **Android TV / Fire TV** client (`android/`) for organizing, enriching, and streaming local movie and TV libraries over your home network.

---

## Features

### 10-Foot TV Web UI (`/tv/`)
- **Multi-profile support**: Switch between household profiles with isolated watch progress, watched badges, and per-profile ratings (`Okay`, `Good`, `Great`).
- **Browse & discovery**: Dedicated views for **Home**, **Movies**, **Shows**, **Latest Trailers**, **New & Popular**, and 2-column **Search** with genre, decade, runtime, and watch-status filters.
- **5-second silent Hero video previews**: Automatically extracts and caches lightweight 5-second silent H.264 preview clips for featured Home and Shows hero titles, crossfading cleanly back to the panning backdrop.
- **Playback & subtitles**: Direct HTTP range streaming (`/media/movie/:id`, `/media/episode/:id`), resume/restart controls, automatic up-next episode prompts, and on-demand WebVTT subtitle loading (local sidecar `.srt`/`.vtt`, embedded track extraction via `ffmpeg`, or OpenSubtitles lookup).
- **Pick for Me & Collections**: Mood/runtime-aware recommendation picker and TMDB movie collection groupings.
- **Trailers**: In-app trailer modal and curated Latest Trailers feed via TMDB.
- **Remote & Fire TV friendly**: Keyboard/D-pad focus navigation and responsive TV layout modes.

### Admin Dashboard (`/`)
- **Overview & system status**: Library counts, disk/folder health, recent activity log, and LAN access URLs.
- **Movie & TV Library management**: Instant search/filtering, background full-library scanner with live progress, TMDB re-identification and artwork/metadata refresh, duplicate movie detection & cleanup, collection backfill, added-date sync, and media health checks.
- **Processing Queue & Download Monitoring**: Real-time folder watching, file stability tracking, and manual review/confirmation controls when needed.
- **Find & Download (`torlnk`)**: Built-in torrent search and managed local `torlnk` download daemon with local SSD staging, crash/reboot job resume (`torlnk_jobs`), stall detection/retry, and strict **never-seed** enforcement.
- **Episode Advisor**: Advisory-only periodic checker for new or missing episodes of tracked TV series (alerts only; never auto-downloads).
- **Fire TV deployment**: Built-in ADB status check and one-click APK install/update panel for Fire TV devices.
- **Settings & Self-Update**: Manage library folder overrides (`config/paths.local.json`), masked `.env` API keys, profiles, and optional GitHub update checks.

### Background Services
- **Download Watcher (`chokidar`)** & **Auto-Library Organizer**: Watches configured download folders, waits for file writes to stabilize, parses movie/episode filenames, enriches metadata via TMDB, and moves files into the organized Movie/TV library.
- **Hero Preview Worker**: Single-concurrency background `ffmpeg` queue caching 5-second silent hero clips in `data/hero-previews/`.
- **Managed `torlnk` Supervisor**: Launches and monitors the local `torlnk` service with never-seed enforcement and automatic restart with backoff.
- **Episode Advisor Scheduler**: Periodically checks for newly aired or missing episodes for active series.

---

## Prerequisites & External Tools

### Required
- **Node.js `>= 20`** and **npm**
- **`ffmpeg` and `ffprobe`** available on your system `PATH` (used for media probing, compatibility checks, embedded subtitle extraction, and 5-second Hero video previews)

### Optional
- **TMDB API Key** — Movie/TV metadata, cast/credits, collections, artwork, and trailers
- **OpenSubtitles API Key + Account** — On-demand subtitle downloads when local/embedded subtitles are unavailable
- **OMDb API Key** — Optional supplemental ratings data
- **GitHub Personal Access Token** — Optional, only needed if using in-app update checks against a private repository
- **JDK 17+ & Android SDK (`adb`)** — Optional, for building or sideloading the native Android TV / Fire TV client in `android/`

---

## Configuration

### 1. Environment Variables (`.env`)
Create a `.env` file in the project root (or configure supported keys from the Admin **Settings** panel). Never commit real credentials.

```env
# Server binding (optional)
NEWFLIX_PORT=8787
NEWFLIX_HOST=0.0.0.0
NEWFLIX_TORLNK_PORT=9161

# External metadata & subtitle services (optional, recommended)
TMDB_API_KEY=your_tmdb_api_key_here
OPENSUBTITLES_API_KEY=your_opensubtitles_api_key_here
OPENSUBTITLES_USERNAME=your_opensubtitles_username
OPENSUBTITLES_PASSWORD=your_opensubtitles_password
OMDB_API_KEY=your_omdb_api_key_here

# Optional: Self-update overrides
GITHUB_TOKEN=your_github_token_if_private_repo
NEWFLIX_GITHUB_REPO=owner/repo
NEWFLIX_GITHUB_BRANCH=main

# Optional: Fire TV / ADB overrides
NEWFLIX_ADB_PATH=/path/to/adb
NEWFLIX_APK_PATH=/path/to/newflix-tv.apk
```

### 2. Library Paths (`config/paths.local.json`)
By default, PicSee loads `config/paths.local.json` if present, falling back to `config/paths.json` (and automatically falling back to `./data/...` if a configured Windows drive letter does not exist on the host).

See `config/paths.production.example.json` for a sample template. You can edit paths directly in `config/paths.local.json` or from the Admin **Settings** tab:

```json
{
  "environment": "production",
  "mediaRoot": "/path/to/media",
  "movies": "/path/to/media/Movies",
  "extraMovieFolders": [],
  "tv": "/path/to/media/TV",
  "downloadWatchFolders": [
    "/path/to/media/Downloads"
  ],
  "artworkCache": "./data/library-artwork",
  "subtitlesCache": "./data/subtitles",
  "temp": "./data/temp",
  "database": "./data/library.sqlite"
}
```

---

## Setup & Run

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Initialize the SQLite database**
   ```bash
   npm run db:init
   ```

3. **Start the server**
   - Development (auto-reload with `tsx watch`):
     ```bash
     npm run dev
     ```
   - Production:
     ```bash
     npm start
     ```

4. **Open in your browser**
   - **Admin Dashboard**: `http://127.0.0.1:8787/`
   - **TV Web UI**: `http://127.0.0.1:8787/tv/`

### Available npm Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Start server in watch mode (`tsx watch src/server.ts`) |
| `npm start` | Start server (`tsx src/server.ts`) |
| `npm run typecheck` | Run TypeScript typechecking (`tsc --noEmit`) |
| `npm run db:init` | Initialize or migrate the SQLite database schema |
| `npm run db:seed-demo` | Seed sample demo movie entries into SQLite |
| `npm run import:movie` | CLI helper to import a single movie (`src/scripts/importFirstMovie.ts`) |
| `npm run import:episode` | CLI helper to import a single TV episode (`src/scripts/importEpisode.ts`) |
| `npm run sound:intro` | Regenerate intro sound asset (`scripts/generateIntroSound.mjs`) |

---

## Native Android TV / Fire TV Client (`android/`)

An optional native Leanback + Media3 ExoPlayer Android TV / Fire TV app lives under `android/`. See [`android/README.md`](android/README.md) for Gradle build instructions and ADB sideloading steps.

---

## Architecture & Key Routes

### Repository Layout
- `src/server.ts` — Fastify HTTP server, API routes, static asset hosting, and background service lifecycle
- `src/config/` — `.env` loader (`loadEnv.ts`) and Zod-validated path config (`loadPaths.ts`)
- `src/db/` — SQLite connection (`database.ts`) and schema (`schema.sql`)
- `src/services/` — Media catalog, streaming, subtitles, TMDB/trailers, hero previews, scanner, download monitor, auto-organizer, `torlnk` manager, Episode Advisor, profiles, Fire TV ADB, and self-updater
- `public/` — Admin web UI (`index.html`, `app.js`, `styles.css`), shared button system (`glass-buttons.css`), and 10-foot TV web UI (`public/tv/`)
- `scripts/` — Operational/packaging helpers (such as `scripts/build-usb-bundle.ps1`)
- `android/` — Native Android TV / Fire TV client

### Core API Groups
- `GET /api/health`, `GET /api/overview`, `GET /api/paths` — System health, dashboard summary, and path config
- `/api/library/*` — Full library scan, health scan, duplicate detection/resolution, collections backfill, and added-date sync
- `/api/tv/*` — TV Home, Movies, Series, Episodes, Hero previews (`/api/tv/hero-preview/:type/:id`), Pick for Me, Trailers, active downloads, profiles, watch progress, and ratings
- `/api/torlnk/*` — Managed `torlnk` status/start, search, downloads, and Episode Advisor alerts
- `/api/subtitles/*` — On-demand WebVTT subtitle serving, OpenSubtitles status, and backfill
- `/api/profiles`, `/api/settings/env`, `/api/firetv`, `/api/system/update/*` — Household profiles, settings, Fire TV deployment, and update management
- `/media/movie/:id`, `/media/episode/:id` — HTTP range-enabled video streaming
