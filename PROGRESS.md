# Home Movie System — Progress Document

Last updated: 2026-12-10

## Status

**Current phase:** Phase 2/3 — imports + TV UI live; **automatic download organise** enabled.

**Auto-library:** Watches `D:\newflix-media\downloads\incoming` + `completed`. When a video file stops growing (~30s), Newflix identifies it (movie vs TV), moves it into `movies\` or `tv\...`, fetches TMDB metadata/posters, and updates the catalogue. Uncertain/failed items stay in the Processing Queue for review. Never overwrites existing library files.

**Application:** Windows Media Manager is live at `http://127.0.0.1:8787`

**Demo data:** 4 synthetic movies seeded for UI preview (`npm run db:seed-demo`), with local SVG poster cards in admin Overview + Movie Library.

**TMDB:** API key saved in local `.env` (gitignored). First real import complete:

- File: `D:\newflix-media\movies\The.January.Man.1989.720p.BluRay.x264.YIFY.mp4`
- Matched: **The January Man (1989)** (TMDB `32059`)
- Poster cached: `D:\newflix-media\library-artwork\tmdb-32059.jpg`
- Command: `npm run import:movie`

**TV preview (Windows):** `http://127.0.0.1:8787/tv/` — Fire TV-style home with hero, rows, details, search, and browser playback for MP4. Same APIs intended for the Android app later.

**Startup sonic logo:** uses bundled `public/sounds/newflix_sound.mp3`, played **reversed** via Web Audio on splash. Mute preference in `localStorage` (`newflix.introSoundEnabled`).

---

## Completed work

- Project assessment (architecture, free dependencies, limitations, phased plan).
- Local media folders at `D:\newflix-media\` (stand-in for Synology on this dev machine).
- Node.js / TypeScript Media Manager scaffold.
- SQLite database schema (`movies`, `series`, `episodes`, `subtitles`, `processing_queue`, `download_events`, `activity_log`, `duplicates`, `settings`).
- Path config loader (`config/paths.json`) — swap folders for production later.
- Basic admin dashboard (Overview, Library, Queue, Downloads, Settings, System Status).
- Download folder monitor (watches for **new** completed video files only; does not seed; does not move/delete).
- FFmpeg / FFprobe availability shown on dashboard.
- Safety rules encoded: never auto-delete, never overwrite, never seed, confirmation required.

## Outstanding work

- Phase 2: scan existing collection, identify titles, TMDB metadata, duplicates, local subtitles.
- Phase 3: smarter download completion / torrent client checks, organise with confirmation.
- Phase 4–6: Fire TV app, integration, deployment.
- Production laptop: point `config/paths.json` at Synology folders.
- JDK 17+ / Android Studio when Fire TV work begins.

## Files changed

| File / folder | Change |
|---------------|--------|
| `package.json`, `tsconfig.json`, `.gitignore` | Project setup |
| `config/paths.json` | Dev paths + Downloads watch folder |
| `config/paths.production.example.json` | Production path example |
| `src/server.ts` | HTTP server + API |
| `src/config/loadPaths.ts` | Path config loader |
| `src/db/*` | SQLite schema + init |
| `src/services/*` | Status, folders, download monitor |
| `public/*` | Admin dashboard UI |
| `data/library.sqlite` | Created at runtime |
| `D:\newflix-media\` | Local media tree |
| `PROGRESS.md` | This document |

## Dependencies

**Runtime:** `fastify`, `@fastify/static`, `@fastify/cors`, `better-sqlite3`, `chokidar`, `zod`  
**Dev:** `typescript`, `tsx`, `@types/node`, `@types/better-sqlite3`  
**System (already present):** Node 22, FFmpeg 9, FFprobe 9

## Tests performed

| Test | Result |
|------|--------|
| `npx tsc --noEmit` | Passed |
| `npm run start` | Server listens on port **8787** |
| `GET /api/health` | `{ ok: true }` |
| `GET /api/overview` | Returns counts, folder health, FFmpeg OK, activity log |
| Admin dashboard in browser | Loads Overview UI |
| Download monitor | Started; `ignoreInitial: true` so existing Downloads clutter is ignored |

## Known issues

1. This PC has no Synology — using `D:\newflix-media\`.
2. `C:\Users\Lou\Downloads` contains thousands of existing files; watcher only tracks **new** files after startup.
3. Queue does not yet identify/organise media (Phase 2/3).
4. C: disk space still low for future Android Studio install.

## How to run (this machine)

```powershell
cd C:\projects\newflix
npm run start
```

Open: http://127.0.0.1:8787

Optional watch mode (auto-restart on code changes):

```powershell
npm run dev
```

## Where to put the downloading movie

Easiest for testing right now:

1. When the download **finishes**, copy or save the video into  
   `D:\newflix-media\downloads\completed`
2. Or leave it in `C:\Users\Lou\Downloads` **if the manager is already running** when the file first appears / finishes growing.
3. After the file size stays unchanged for about 30 seconds, it should appear under **Processing Queue** for review (no auto-move yet).

## Next development step

**Phase 2 start:** library scanner — detect video files in `D:\newflix-media\movies`, basic title/year parsing from filenames, add to SQLite catalogue, show them on the dashboard.
