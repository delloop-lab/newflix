import Fastify, { type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import { spawn } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { loadEnv, getEnvSummary, saveEnvKeys } from './config/loadEnv.js';
import { loadPaths, saveLocalPaths, getProjectRoot, getLocalConfigFile } from './config/loadPaths.js';
import { initDatabase, logActivity, setSetting } from './db/database.js';
import {
  PRESET_AVATARS,
  PROFILE_PALETTE,
  createProfile,
  deleteProfile,
  listProfiles,
  rememberActiveProfileForIp,
  resolveProfileId,
  updateProfile,
  uploadProfilePhoto,
} from './services/profiles.js';
import { applyGitHubUpdate, checkForGitHubUpdate } from './services/selfUpdate.js';
import { ensureAppVersionFile } from './services/appVersion.js';
import {
  getServerLifecycleLogPath,
  installServerLifecycleHandlers,
  logServerLifecycle,
  markServerBoot,
  markServerExit,
  readServerLifecycleLog,
} from './services/serverLifecycleLog.js';
import { getLatestTrailers, getTrailersForMedia, getTrailersForTmdbId } from './services/trailers.js';
import { getStreamingProviderRails } from './services/streamingCatalog.js';
import { getCinemaBranding, getCinemaRails, getCinemaWatchProviders } from './services/cinemaCatalog.js';
import { getEpisodeSkipSegments, getMovieSkipSegments } from './services/introSkip.js';
import { getRichMovieInfo, getTitleLogoUrl, getTopCast } from './services/tmdb.js';
import { probeDetailedMediaInfo, probeMediaFile } from './services/mediaCompat.js';
import { sendPlayback } from './services/playbackAudio.js';
import {
  deleteMovie,
  deleteSeries,
  deleteEpisode,
  rematchMovie,
  rematchSeries,
  searchTmdbForAdmin,
} from './services/libraryManage.js';
import {
  getLibraryHealthStatus,
  startLibraryHealthScan,
  stopLibraryHealthScan,
} from './services/mediaHealth.js';
import { getSyncDatesStatus, startSyncAddedDates } from './services/freshness.js';
import { getCollectionBackfillStatus, startCollectionBackfill } from './services/collections.js';
import {
  addToTorlnk,
  addTorrentFileToTorlnk,
  browseTorlnkTop,
  controlTorlnkDownload,
  ensureTorlnkServe,
  getTorlnkDownloads,
  getTorlnkStatus,
  searchTorlnk,
  stopManagedTorlnkServe,
  syncTorlnkPaths,
  type SafeTorlnkAction,
} from './services/torlnk.js';
import {
  dismissEpisodeAlert,
  getEpisodeAlertsState,
  setSeriesAlertMuted,
  startEpisodeAdvisorScheduler,
  stopEpisodeAdvisorScheduler,
  triggerEpisodeAdvisorScan,
} from './services/episodeAdvisor.js';
import {
  deduplicateAllMovies,
  deduplicateMovieGroup,
  findMovieDuplicates,
} from './services/movieDuplicates.js';
import { ensureMediaFolders } from './services/ensureFolders.js';
import {
  getEnabledWeatherRegionIds,
  getEnabledWeatherRegions,
  getWeatherHomeCity,
  listWeatherRegionOptions,
  setEnabledWeatherRegionIds,
  setWeatherHomeCity,
  type WeatherHomeCity,
} from './services/weatherRegions.js';
import { getUpcomingHolidays } from './services/holidays.js';
import {
  getScreensaverMode,
  listScreensaverModeOptions,
  setScreensaverMode,
} from './services/screensaverSettings.js';
import {
  getSportsTickerPayload,
  getSportsTickerSettings,
  listSportsTickerOptions,
  setSportsTickerSettings,
  type SportsTickerSport,
} from './services/sportsTicker.js';
import { getOverview, readAppVersion } from './services/systemStatus.js';
import {
  getCachedActiveDownloads,
  kickActiveDownloadsRefresh,
  startActiveDownloadsCache,
  stopActiveDownloadsCache,
} from './services/activeDownloads.js';
import {
  addToDownloadWishlist,
  checkDownloadWishlist,
  getReadyWishlistHomeCards,
  getWishlistStatusForTmdb,
  listDownloadWishlist,
  removeFromDownloadWishlist,
  startDownloadWishlistChecker,
  startWishlistDownload,
  stopDownloadWishlistChecker,
  type WishlistMediaType,
} from './services/downloadWishlist.js';
import {
  browseWindowsFolder,
  deleteFireTvDevice,
  getAdbInfo,
  getApkInfo,
  getConfiguredServerUrl,
  getLanServerUrls,
  installToFireTvDevice,
  launchOnFireTvDevice,
  listFireTvDevices,
  probeFireTvDevice,
  resolveApkPath,
  saveConfiguredServerUrl,
  upsertFireTvDevice,
} from './services/fireTv.js';
import {
  getTvHome,
  getTvMovies,
  getTvMovie,
  getTvSeriesList,
  getTvSeries,
  searchTvCatalog,
  getPickForMe,
  getMovieFilePath,
  getEpisodeFilePath,
  getEpisode,
  updateMovieProgress,
  updateEpisodeProgress,
  setMovieWatched,
  setEpisodeWatched,
  dismissContinueWatching,
  setWatchlist,
  setMediaRating,
  type UserRatingValue,
  type WatchlistMediaType,
} from './services/tvCatalog.js';
import { streamMediaFile } from './services/mediaStream.js';
import { initDeleteGuard } from './services/deleteGuard.js';
import {
  getCachedHeroPreviewPath,
  prewarmHeroPreview,
  type HeroPreviewType,
} from './services/heroPreview.js';
import {
  getSubtitleFilePath,
  getSubtitlesForPlayback,
  backfillLibrarySubtitles,
  getOpenSubtitlesStatus,
} from './services/subtitles.js';
import {
  approveQueueItem,
  retryQueueItem,
  dismissQueueItem,
  renameQueueItem,
} from './services/queueActions.js';
import {
  getLibraryScanProgress,
  startFullLibraryScan,
  startNightlyLibraryScan,
  stopLibraryScan,
  stopNightlyLibraryScan,
} from './services/libraryScanner.js';
import { createReadStream, existsSync, statSync } from 'node:fs';

loadEnv();
installServerLifecycleHandlers();

const PORT = Number(process.env.NEWFLIX_PORT ?? 8787);
const HOST = process.env.NEWFLIX_HOST ?? '0.0.0.0';

function isPortInUse(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', (error: NodeJS.ErrnoException) => {
      resolve(error.code === 'EADDRINUSE');
    });
    probe.once('listening', () => {
      probe.close(() => resolve(false));
    });
    probe.listen(port, host);
  });
}

async function main(): Promise<void> {
  // Exit 0 so START-NEWFLIX.bat stops instead of relaunching every few seconds.
  if (await isPortInUse(PORT, HOST)) {
    console.log(`PicSee is already running on port ${PORT} — open http://localhost:${PORT}`);
    markServerExit('port-already-in-use', { exitCode: 0, port: PORT, host: HOST });
    process.exit(0);
  }

  const paths = loadPaths();
  initDeleteGuard(paths);
  initDatabase(paths);
  // Only ensure local SSD folders at boot. Probing Z:\ / W:\ with existsSync can
  // freeze the whole process when the Synology share is slow or offline.
  try {
    ensureMediaFolders({
      ...paths,
      mediaRoot: paths.temp,
      movies: paths.artworkCache,
      extraMovieFolders: [],
      tv: paths.subtitlesCache,
      downloadWatchFolders: [paths.temp],
    });
  } catch {
    /* ignore */
  }

  const app = Fastify({ logger: true, bodyLimit: 8 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  await app.register(fastifyStatic, {
    root: path.join(getProjectRoot(), 'public'),
    prefix: '/',
  });

  const artworkMimeTypes: Record<string, string> = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
  };

  // Serve artwork dynamically from current paths.artworkCache so folder edits apply live without restart.
  app.get<{ Params: { file: string } }>('/artwork/:file', async (request, reply) => {
    const safeName = path.basename(request.params.file || '');
    if (!safeName || safeName === '.' || safeName === '..') {
      return reply.code(400).send({ error: 'Invalid artwork filename' });
    }
    const fullPath = path.join(paths.artworkCache, safeName);
    if (!existsSync(fullPath)) {
      return reply.code(404).send({ error: 'Artwork not found' });
    }
    const stat = statSync(fullPath);
    if (!stat.isFile()) {
      return reply.code(404).send({ error: 'Artwork not found' });
    }
    const ext = path.extname(safeName).toLowerCase();
    reply.header('Content-Type', artworkMimeTypes[ext] || 'application/octet-stream');
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.send(createReadStream(fullPath));
  });

  app.get('/api/health', async () => ({
    ok: true,
    service: 'newflix-manager',
    appName: 'PicSee',
    version: readAppVersion(),
  }));

  app.get('/api/overview', async () => getOverview(paths));

  app.post<{ Params: { id: string } }>('/api/queue/:id/approve', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid queue id' });
    return approveQueueItem(paths, id);
  });

  app.post<{ Params: { id: string } }>('/api/queue/:id/retry', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid queue id' });
    return retryQueueItem(paths, id);
  });

  app.post<{ Params: { id: string }; Body: { name?: string } }>('/api/queue/:id/rename', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid queue id' });
    return renameQueueItem(paths, id, request.body?.name ?? '');
  });

  app.post<{ Params: { id: string } }>('/api/queue/:id/dismiss', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid queue id' });
    return dismissQueueItem(id);
  });

  app.post('/api/library/scan', async () => startFullLibraryScan(paths));
  app.get('/api/library/scan/status', async () => getLibraryScanProgress());
  app.post('/api/library/scan/stop', async () => stopLibraryScan());

  app.get('/api/library/health', async () => getLibraryHealthStatus());
  app.get('/api/library/movies/duplicates', async () => findMovieDuplicates());
  app.post<{ Body: { keepId?: number; removeIds?: number[] } }>(
    '/api/library/movies/duplicates/resolve',
    async (request, reply) => {
      const keepId = Number(request.body?.keepId);
      const removeIds = Array.isArray(request.body?.removeIds)
        ? request.body.removeIds.map(Number).filter(Number.isFinite)
        : [];
      if (!Number.isFinite(keepId) || !removeIds.length) {
        return reply.code(400).send({ error: 'keepId and removeIds are required' });
      }
      try {
        return deduplicateMovieGroup(keepId, removeIds);
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );
  app.post('/api/library/movies/duplicates/resolve-all', async () => deduplicateAllMovies());

  app.post<{ Body: { limit?: number; forceRecheck?: boolean } }>(
    '/api/library/health/scan',
    async (request) =>
      startLibraryHealthScan({
        limit: request.body?.limit,
        forceRecheck: Boolean(request.body?.forceRecheck),
      }),
  );

  app.post('/api/library/health/stop', async () => stopLibraryHealthScan());

  app.get('/api/library/sync-dates/status', async () => getSyncDatesStatus());
  app.post('/api/library/sync-dates', async () => startSyncAddedDates(paths));
  app.get('/api/library/backfill-collections/status', async () => getCollectionBackfillStatus());
  app.post<{ Body: { forceAll?: boolean } }>('/api/library/backfill-collections', async (request) =>
    startCollectionBackfill(Boolean(request.body?.forceAll)),
  );

  // Local torlnk headless search & never-seed download endpoints
  app.get('/api/torlnk/status', async () => getTorlnkStatus(paths));
  app.post('/api/torlnk/start', async (_request, reply) => {
    try {
      return await ensureTorlnkServe(paths);
    } catch (error) {
      return reply.code(500).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });
  app.get<{ Querystring: { category?: string; refresh?: string } }>(
    '/api/torlnk/top',
    async (request, reply) => {
      try {
        const category = request.query?.category === 'tv' ? 'tv' : 'movies';
        const refresh = request.query?.refresh === '1' || request.query?.refresh === 'true';
        return await browseTorlnkTop(category, refresh);
      } catch (error) {
        return reply.code(500).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );
  app.post<{ Body: { query?: string; category?: string; timeoutSec?: number } }>(
    '/api/torlnk/search',
    async (request, reply) => {
      try {
        return await searchTorlnk({
          query: request.body?.query ?? '',
          category: request.body?.category,
          timeoutSec: request.body?.timeoutSec,
        });
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );
  app.post<{ Body: { magnet?: string; link?: string; name?: string } }>(
    '/api/torlnk/add',
    async (request, reply) => {
      try {
        return await addToTorlnk(paths, {
          magnet: request.body?.magnet,
          link: request.body?.link,
          name: request.body?.name,
        });
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );
  app.post<{ Body: { torrentBase64?: string; name?: string } }>(
    '/api/torlnk/add-torrent',
    async (request, reply) => {
      try {
        return await addTorrentFileToTorlnk(paths, {
          torrentBase64: request.body?.torrentBase64 || '',
          name: request.body?.name,
        });
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );
  app.get('/api/torlnk/alerts', async () => getEpisodeAlertsState());
  app.post<{ Body: { seriesId?: number } }>('/api/torlnk/alerts/check', async (request) => {
    const rawId = request.body?.seriesId;
    const seriesId = typeof rawId === 'number' && Number.isFinite(rawId) ? rawId : undefined;
    return triggerEpisodeAdvisorScan({ seriesId, reason: 'manual' });
  });
  app.post<{ Params: { id: string } }>('/api/torlnk/alerts/:id/dismiss', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid alert id' });
    return { ok: dismissEpisodeAlert(id) };
  });
  app.post<{ Params: { seriesId: string }; Body: { muted?: boolean } }>(
    '/api/torlnk/alerts/series/:seriesId/mute',
    async (request, reply) => {
      const seriesId = Number(request.params.seriesId);
      if (!Number.isFinite(seriesId)) return reply.code(400).send({ error: 'Invalid series id' });
      setSeriesAlertMuted(seriesId, Boolean(request.body?.muted));
      return { ok: true };
    },
  );
  app.get('/api/torlnk/downloads', async () => getTorlnkDownloads());
  app.post<{ Body: { id?: string; action?: string } }>(
    '/api/torlnk/control',
    async (request, reply) => {
      try {
        const id = String(request.body?.id || '').trim();
        const action = String(request.body?.action || '').trim() as SafeTorlnkAction;
        if (!id) return reply.code(400).send({ error: 'Missing download id' });
        return await controlTorlnkDownload(id, action, paths);
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  // Admin Library management: Delete (with explicit deleteFiles opt-in) & Fix TMDB Match
  app.delete<{ Params: { id: string }; Querystring: { deleteFiles?: string } }>(
    '/api/movies/:id',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid movie id' });
      try {
        return deleteMovie(paths, id, { deleteFiles: request.query.deleteFiles === 'true' });
      } catch (error) {
        return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.delete<{ Params: { id: string }; Querystring: { deleteFiles?: string } }>(
    '/api/series/:id',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid series id' });
      try {
        return deleteSeries(paths, id, { deleteFiles: request.query.deleteFiles === 'true' });
      } catch (error) {
        return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.delete<{ Params: { id: string }; Querystring: { deleteFiles?: string } }>(
    '/api/episodes/:id',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid episode id' });
      try {
        return deleteEpisode(paths, id, { deleteFiles: request.query.deleteFiles === 'true' });
      } catch (error) {
        return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.get<{ Querystring: { kind?: string; q?: string; year?: string } }>(
    '/api/tmdb/search',
    async (request, reply) => {
      const kind = request.query.kind === 'series' ? 'series' : 'movie';
      const q = (request.query.q ?? '').trim();
      const year = request.query.year ? Number(request.query.year) || null : null;
      if (!q) return { items: [] };
      try {
        const items = await searchTmdbForAdmin(kind, q, year);
        return { items };
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { tmdbId?: number } }>(
    '/api/movies/:id/rematch',
    async (request, reply) => {
      const id = Number(request.params.id);
      const tmdbId = Number(request.body?.tmdbId);
      if (!Number.isFinite(id) || !Number.isFinite(tmdbId)) {
        return reply.code(400).send({ error: 'Invalid movie id or tmdbId' });
      }
      try {
        return await rematchMovie(paths, id, tmdbId);
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { tmdbId?: number } }>(
    '/api/series/:id/rematch',
    async (request, reply) => {
      const id = Number(request.params.id);
      const tmdbId = Number(request.body?.tmdbId);
      if (!Number.isFinite(id) || !Number.isFinite(tmdbId)) {
        return reply.code(400).send({ error: 'Invalid series id or tmdbId' });
      }
      try {
        return await rematchSeries(paths, id, tmdbId);
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.get('/api/settings/env', async () => ({ keys: getEnvSummary() }));

  app.put<{
    Body: {
      TMDB_API_KEY?: string;
      OPENSUBTITLES_API_KEY?: string;
      OPENSUBTITLES_USERNAME?: string;
      OPENSUBTITLES_PASSWORD?: string;
      GITHUB_TOKEN?: string;
    };
  }>('/api/settings/env', async (request, reply) => {
    try {
      saveEnvKeys(request.body ?? {});
      logActivity('info', 'settings', 'Updated API keys / subtitle account settings from Admin');
      return { ok: true, keys: getEnvSummary(), openSubtitles: getOpenSubtitlesStatus() };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/settings/weather-regions', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      available: listWeatherRegionOptions(),
      enabledIds: getEnabledWeatherRegionIds(),
      homeCity: getWeatherHomeCity(),
    };
  });

  app.put<{
    Body: { enabledIds?: string[]; homeCity?: WeatherHomeCity | null; clearHomeCity?: boolean };
  }>('/api/settings/weather-regions', async (request, reply) => {
    try {
      const enabledIds = setEnabledWeatherRegionIds(
        Array.isArray(request.body?.enabledIds) ? request.body.enabledIds : [],
      );
      let homeCity = getWeatherHomeCity();
      if (request.body?.clearHomeCity) {
        homeCity = setWeatherHomeCity(null);
      } else if (request.body && 'homeCity' in request.body) {
        homeCity = setWeatherHomeCity(request.body.homeCity ?? null);
      }
      logActivity('info', 'settings', `Updated Weather maps: ${enabledIds.join(', ')}`);
      return {
        ok: true,
        available: listWeatherRegionOptions(),
        enabledIds,
        homeCity,
      };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/tv/weather-config', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      enabledIds: getEnabledWeatherRegionIds(),
      regions: getEnabledWeatherRegions(),
      homeCity: getWeatherHomeCity(),
    };
  });

  app.get('/api/holidays', async (_request, reply) => {
    try {
      const data = await getUpcomingHolidays();
      // Browser was caching the old 4-item payload for up to an hour.
      reply.header('Cache-Control', 'no-store');
      return data;
    } catch (error) {
      return reply.code(502).send({
        error: error instanceof Error ? error.message : 'Holiday lookup unavailable',
      });
    }
  });

  app.get('/api/settings/screensaver', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      mode: getScreensaverMode(),
      available: listScreensaverModeOptions(),
    };
  });

  app.put<{ Body: { mode?: string } }>('/api/settings/screensaver', async (request, reply) => {
    try {
      const mode = setScreensaverMode(String(request.body?.mode || 'auto'));
      logActivity('info', 'settings', `Updated screensaver mode: ${mode}`);
      return {
        ok: true,
        mode,
        available: listScreensaverModeOptions(),
      };
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/settings/sports-ticker', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      settings: getSportsTickerSettings(),
      available: listSportsTickerOptions(),
    };
  });

  app.put<{
    Body: {
      enabled?: boolean;
      sport?: SportsTickerSport | string;
      favorite?: string;
      spoilerProtection?: boolean;
      icalUrl?: string;
      customLeague?: string;
      customLabel?: string;
    };
  }>('/api/settings/sports-ticker', async (request, reply) => {
    try {
      const body = request.body ?? {};
      const settings = setSportsTickerSettings({
        enabled: body.enabled,
        sport: body.sport as SportsTickerSport | undefined,
        favorite: body.favorite,
        spoilerProtection: body.spoilerProtection,
        icalUrl: body.icalUrl,
        customLeague: body.customLeague,
        customLabel: body.customLabel,
      });
      logActivity(
        'info',
        'settings',
        `Updated sports ticker: ${settings.enabled ? settings.sport : 'disabled'}`,
      );
      return {
        ok: true,
        settings,
        available: listSportsTickerOptions(),
      };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.get('/api/tv/sports-ticker', async (_request, reply) => {
    try {
      const payload = await getSportsTickerPayload();
      reply.header('Cache-Control', 'no-store');
      return payload;
    } catch (error) {
      return reply.code(502).send({
        error: error instanceof Error ? error.message : 'Sports ticker unavailable',
      });
    }
  });

  app.get('/api/tv/screensaver-config', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      mode: getScreensaverMode(),
      available: listScreensaverModeOptions(),
    };
  });

  app.get('/api/paths', async () => ({
    environment: paths.environment,
    mediaRoot: paths.mediaRoot,
    movies: paths.movies,
    extraMovieFolders: paths.extraMovieFolders ?? [],
    tv: paths.tv,
    downloadWatchFolders: paths.downloadWatchFolders,
    incomingFolder: paths.downloadWatchFolders[0] ?? '',
    completedFolder: paths.downloadWatchFolders[1] ?? paths.downloadWatchFolders[0] ?? '',
    artworkCache: paths.artworkCache,
    subtitlesCache: paths.subtitlesCache,
    temp: paths.temp,
    database: paths.database,
    projectRoot: getProjectRoot(),
    configFile: getLocalConfigFile(),
  }));

  app.put<{
    Body: {
      environment?: string;
      mediaRoot?: string;
      incomingFolder?: string;
      completedFolder?: string;
      movies?: string;
      extraMovieFolders?: string[] | string;
      tv?: string;
      artworkCache?: string;
      subtitlesCache?: string;
      temp?: string;
      database?: string;
      downloadWatchFolders?: string[];
    };
  }>('/api/paths', async (request, reply) => {
    try {
      const body = request.body ?? {};
      let watchFolders = body.downloadWatchFolders;
      if (!watchFolders) {
        const incoming = (body.incomingFolder ?? paths.downloadWatchFolders[0] ?? '').trim();
        const completed = (body.completedFolder ?? paths.downloadWatchFolders[1] ?? '').trim();
        const extra = paths.downloadWatchFolders.slice(2);
        watchFolders = [incoming, completed, ...extra].filter(Boolean);
      }
      if (!watchFolders.length) {
        return reply.code(400).send({ error: 'At least one download watch folder (incoming or completed) is required' });
      }

      let nextExtraMovies: string[] | undefined;
      if (body.extraMovieFolders !== undefined) {
        nextExtraMovies = Array.isArray(body.extraMovieFolders)
          ? body.extraMovieFolders.map((f) => String(f || '').trim()).filter(Boolean)
          : String(body.extraMovieFolders || '')
              .split(/\r?\n|;/)
              .map((f) => f.trim())
              .filter(Boolean);
      }

      const previousDatabase = paths.database;
      let nextDatabase = (body.database ?? paths.database).trim() || paths.database;
      // If the user selected or typed a folder path instead of a .sqlite/.db file, append library.sqlite.
      const dbExt = path.extname(nextDatabase).toLowerCase();
      if (!dbExt || (existsSync(nextDatabase) && statSync(nextDatabase).isDirectory())) {
        nextDatabase = path.join(nextDatabase, 'library.sqlite');
      }

      saveLocalPaths(paths, {
        environment: body.environment?.trim() || paths.environment,
        mediaRoot: body.mediaRoot?.trim() || paths.mediaRoot,
        movies: body.movies?.trim() || paths.movies,
        extraMovieFolders: nextExtraMovies !== undefined ? nextExtraMovies : paths.extraMovieFolders,
        tv: body.tv?.trim() || paths.tv,
        artworkCache: body.artworkCache?.trim() || paths.artworkCache,
        subtitlesCache: body.subtitlesCache?.trim() || paths.subtitlesCache,
        temp: body.temp?.trim() || paths.temp,
        database: nextDatabase,
        downloadWatchFolders: watchFolders,
      });

      const databaseSwitched = path.resolve(previousDatabase) !== path.resolve(paths.database);
      if (databaseSwitched) {
        initDatabase(paths);
      }

      const warnings = ensureMediaFolders(paths);
      setSetting('environment', paths.environment);
      setSetting('movies_path', paths.movies);
      setSetting('tv_path', paths.tv);
      syncTorlnkPaths(paths);

      logActivity('info', 'settings', 'Updated folder paths from Admin', {
        environment: paths.environment,
        mediaRoot: paths.mediaRoot,
        movies: paths.movies,
        extraMovieFolders: paths.extraMovieFolders,
        tv: paths.tv,
        artworkCache: paths.artworkCache,
        subtitlesCache: paths.subtitlesCache,
        temp: paths.temp,
        database: paths.database,
        databaseSwitched,
        warnings,
        downloadWatchFolders: paths.downloadWatchFolders,
      });

      return {
        ok: true,
        savedTo: getLocalConfigFile(),
        databaseSwitched,
        warnings,
        paths: {
          environment: paths.environment,
          mediaRoot: paths.mediaRoot,
          movies: paths.movies,
          extraMovieFolders: paths.extraMovieFolders,
          tv: paths.tv,
          artworkCache: paths.artworkCache,
          subtitlesCache: paths.subtitlesCache,
          temp: paths.temp,
          database: paths.database,
          projectRoot: getProjectRoot(),
          downloadWatchFolders: paths.downloadWatchFolders,
          incomingFolder: paths.downloadWatchFolders[0] ?? '',
          completedFolder: paths.downloadWatchFolders[1] ?? paths.downloadWatchFolders[0] ?? '',
        },
      };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.post<{ Body: { initialDir?: string } }>('/api/system/browse-folder', async (request, reply) => {
    try {
      const selected = await browseWindowsFolder(request.body?.initialDir);
      return { ok: true, cancelled: !selected, path: selected };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // Fire TV / Fire Stick management & prod installer endpoints
  const fireTvApkDownloadPath = '/downloads/picsee-tv.apk';
  app.get('/api/firetv', async () => {
    const lan = getLanServerUrls(PORT);
    const serverUrl = getConfiguredServerUrl(PORT);
    const [adb, apk] = await Promise.all([getAdbInfo(), Promise.resolve(getApkInfo())]);
    return {
      serverUrl,
      lan,
      downloadUrl: `${serverUrl}${fireTvApkDownloadPath}`,
      adb,
      apk,
      devices: listFireTvDevices(),
    };
  });

  app.put<{ Body: { serverUrl?: string } }>('/api/firetv/server-url', async (request, reply) => {
    try {
      const serverUrl = saveConfiguredServerUrl(String(request.body?.serverUrl ?? ''));
      return { ok: true, serverUrl, downloadUrl: `${serverUrl}${fireTvApkDownloadPath}` };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.post<{ Body: { id?: string; name?: string; host?: string; port?: number } }>(
    '/api/firetv/devices',
    async (request, reply) => {
      try {
        const device = upsertFireTvDevice({
          id: request.body?.id,
          name: request.body?.name ?? '',
          host: request.body?.host ?? '',
          port: request.body?.port,
        });
        return { ok: true, device };
      } catch (error) {
        return reply.code(400).send({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/firetv/devices/:id', async (request, reply) => {
    const deleted = deleteFireTvDevice(decodeURIComponent(request.params.id));
    if (!deleted) return reply.code(404).send({ error: 'Device not found' });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/firetv/devices/:id/test', async (request, reply) => {
    const id = decodeURIComponent(request.params.id);
    const device = listFireTvDevices().find((d) => d.id === id);
    if (!device) return reply.code(404).send({ error: 'Device not found' });
    try {
      const result = await probeFireTvDevice(device);
      return { ok: result.status === 'connected', ...result };
    } catch (error) {
      return reply.code(500).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.post<{ Params: { id: string }; Body: { serverUrl?: string } }>(
    '/api/firetv/devices/:id/install',
    async (request, reply) => {
      const id = decodeURIComponent(request.params.id);
      const device = listFireTvDevices().find((d) => d.id === id);
      if (!device) return reply.code(404).send({ error: 'Device not found' });
      const serverUrl = request.body?.serverUrl?.trim() || getConfiguredServerUrl(PORT);
      try {
        return await installToFireTvDevice(device, serverUrl);
      } catch (error) {
        return reply.code(400).send({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { serverUrl?: string } }>(
    '/api/firetv/devices/:id/launch',
    async (request, reply) => {
      const id = decodeURIComponent(request.params.id);
      const device = listFireTvDevices().find((d) => d.id === id);
      if (!device) return reply.code(404).send({ error: 'Device not found' });
      const serverUrl = request.body?.serverUrl?.trim() || getConfiguredServerUrl(PORT);
      try {
        return await launchOnFireTvDevice(device, serverUrl);
      } catch (error) {
        return reply.code(400).send({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  // Keep the old URL working for Fire TV Downloader bookmarks.
  for (const apkDownloadPath of [fireTvApkDownloadPath, '/downloads/newflix-tv.apk']) {
    app.get(apkDownloadPath, async (_request, reply) => {
      const apkPath = resolveApkPath();
      if (!apkPath || !existsSync(apkPath)) {
        return reply.code(404).send({ error: 'PicSee TV APK not found on server' });
      }
      const stats = statSync(apkPath);
      reply.header('Content-Type', 'application/vnd.android.package-archive');
      reply.header('Content-Disposition', 'attachment; filename="picsee-tv.apk"');
      reply.header('Content-Length', stats.size);
      return reply.send(createReadStream(apkPath));
    });
  }

  const reqProfileId = (request: FastifyRequest): number => {
    const headerVal = request.headers['x-profile-id'];
    const headerId = Array.isArray(headerVal) ? headerVal[0] : headerVal;
    const queryObj = (request.query ?? {}) as Record<string, unknown>;
    const queryId = typeof queryObj.profileId === 'string' ? queryObj.profileId : undefined;
    return resolveProfileId(headerId ?? queryId, request.ip);
  };

  // Profiles CRUD (Admin + TV "Who's watching?" screen)
  app.get('/api/profiles', async () => ({
    items: listProfiles(),
    palette: PROFILE_PALETTE,
    presetAvatars: PRESET_AVATARS,
  }));

  app.post<{ Body: { name?: string; color?: string; avatar?: string | null } }>(
    '/api/profiles',
    async (request, reply) => {
      try {
        const profile = createProfile(
          request.body?.name ?? '',
          request.body?.color,
          request.body?.avatar,
        );
        return { ok: true, profile };
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.put<{ Params: { id: string }; Body: { name?: string; color?: string; avatar?: string | null } }>(
    '/api/profiles/:id',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid profile id' });
      try {
        const profile = updateProfile(
          id,
          {
            name: request.body?.name,
            color: request.body?.color,
            avatar: request.body?.avatar,
          },
          paths,
        );
        return { ok: true, profile };
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.post<{ Params: { id: string }; Body: { dataUrl?: string } }>(
    '/api/profiles/:id/avatar',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid profile id' });
      try {
        const profile = uploadProfilePhoto(paths, id, request.body?.dataUrl ?? '');
        return { ok: true, profile };
      } catch (error) {
        return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );

  app.delete<{ Params: { id: string } }>('/api/profiles/:id', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id)) return reply.code(400).send({ error: 'Invalid profile id' });
    try {
      return deleteProfile(id, paths);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get<{ Querystring: { limit?: string } }>('/api/system/lifecycle-log', async (request) => {
    const limit = Number(request.query.limit);
    return readServerLifecycleLog(Number.isFinite(limit) ? limit : 120);
  });

  // One-click GitHub Update (works via git pull on DEV or GitHub ZIP on offline-installed PROD PCs)
  app.get('/api/system/update/check', async () => checkForGitHubUpdate());

  app.post('/api/system/update/apply', async (_request, reply) => {
    try {
      const result = await applyGitHubUpdate();
      // Give Fastify a moment to flush the JSON response, then cleanly restart so updated code loads.
      setTimeout(() => {
        void (async () => {
          try {
            await app.close();
          } catch {
            /* ignore close errors */
          }
          if (process.env.NEWFLIX_SUPERVISED === '1') {
            markServerExit('github-update-supervised-restart', { exitCode: 42 });
            process.exit(42);
          } else {
            const child = spawn(process.execPath, process.argv.slice(1), {
              cwd: getProjectRoot(),
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
            });
            child.unref();
            markServerExit('github-update-spawn-restart', { exitCode: 0, childPid: child.pid ?? null });
            process.exit(0);
          }
        })();
      }, 700);
      return result;
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  // TV / Fire TV preview API (per-profile watch history & continue watching)
  app.get('/api/tv/profiles', async () => ({
    items: listProfiles(),
    palette: PROFILE_PALETTE,
    presetAvatars: PRESET_AVATARS,
  }));
  app.post<{ Body: { profileId?: number } }>('/api/tv/profiles/active', async (request, reply) => {
    const pid = Number(request.body?.profileId);
    if (!Number.isFinite(pid) || pid <= 0) {
      return reply.code(400).send({ error: 'Invalid profileId' });
    }
    try {
      const profile = rememberActiveProfileForIp(request.ip, pid);
      return { ok: true, profile };
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.get('/api/tv/home', async (request) => {
    const data = await getTvHome(paths, reqProfileId(request));
    const heroes = Array.isArray((data as { heroes?: unknown }).heroes)
      ? ((data as { heroes: Array<{ type?: string; id?: number }> }).heroes || [])
      : data.hero
        ? [data.hero]
        : [];
    // Prewarm the first couple of carousel clips; NAS lookup stays off the request path.
    for (const item of heroes.slice(0, 3)) {
      if (item && (item.type === 'movie' || item.type === 'series') && Number(item.id) > 0) {
        setImmediate(() => prewarmHeroPreview(paths, item.type as HeroPreviewType, Number(item.id)));
      }
    }
    return data;
  });

  app.get<{ Params: { type: string; id: string }; Querystring: { check?: string } }>(
    '/api/tv/hero-preview/:type/:id',
    async (request, reply) => {
      const rawType = request.params.type;
      if (rawType !== 'movie' && rawType !== 'series') {
        return reply.code(400).send({ error: 'Invalid preview type' });
      }
      const type: HeroPreviewType = rawType;
      const id = Number(request.params.id);
      if (!Number.isFinite(id) || id <= 0) {
        return reply.code(400).send({ error: 'Invalid media id' });
      }

      const cached = getCachedHeroPreviewPath(paths, type, id);
      if (request.query.check === '1') {
        if (cached) return { ready: true, status: 'ready' };
        const status = prewarmHeroPreview(paths, type, id);
        return { ready: status === 'ready', status };
      }

      if (cached) {
        reply.header('Cache-Control', 'public, max-age=86400');
        return streamMediaFile(request, reply, cached);
      }

      const status = prewarmHeroPreview(paths, type, id);
      if (status === 'generating') {
        return reply.code(202).send({ ready: false, status: 'generating' });
      }
      return reply.code(404).send({ ready: false, status: 'unavailable' });
    },
  );
  app.get<{
    Querystring: {
      count?: string;
      maxRuntime?: string;
      minRating?: string;
      genre?: string;
      decade?: string;
      exclude?: string;
    };
  }>('/api/tv/pick-for-me', async (request) => {
    const excludeIds = String(request.query.exclude || '')
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n) && n > 0);
    return getPickForMe(reqProfileId(request), {
      count: request.query.count ? Number(request.query.count) : 3,
      maxRuntime: request.query.maxRuntime ? Number(request.query.maxRuntime) : undefined,
      minRating: request.query.minRating ? Number(request.query.minRating) : undefined,
      genre: request.query.genre,
      decade: request.query.decade,
      excludeIds,
      paths,
    });
  });
  // Fire TV polls this often — serve background cache only (never walk Z:\ here).
  app.get('/api/tv/downloads', async () => ({
    items: [...getReadyWishlistHomeCards(), ...getCachedActiveDownloads()],
  }));

  app.get('/api/tv/download-wishlist', async () => ({
    items: listDownloadWishlist(),
  }));

  app.get<{ Querystring: { mediaType?: string; tmdbId?: string } }>(
    '/api/tv/download-wishlist/status',
    async (request, reply) => {
      const mediaType = String(request.query.mediaType || '') === 'series' ? 'series' : 'movie';
      const tmdbId = Number(request.query.tmdbId);
      if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
        return reply.code(400).send({ error: 'Invalid tmdbId' });
      }
      return { item: getWishlistStatusForTmdb(mediaType, tmdbId) };
    },
  );

  app.post<{
    Body: {
      mediaType?: string;
      tmdbId?: number;
      title?: string;
      year?: number | null;
      posterUrl?: string | null;
      libraryId?: number | null;
    };
  }>('/api/tv/download-wishlist', async (request, reply) => {
    try {
      const body = request.body ?? {};
      const mediaType: WishlistMediaType =
        String(body.mediaType || '') === 'series' ? 'series' : 'movie';
      const item = addToDownloadWishlist({
        mediaType,
        tmdbId: Number(body.tmdbId),
        title: String(body.title || ''),
        year: body.year ?? null,
        posterUrl: body.posterUrl ?? null,
        libraryId: body.libraryId ?? null,
      });
      return { ok: true, item };
    } catch (error) {
      return reply.code(400).send({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  app.delete<{ Params: { id: string } }>('/api/tv/download-wishlist/:id', async (request, reply) => {
    const id = Number(request.params.id);
    if (!Number.isFinite(id) || id <= 0) return reply.code(400).send({ error: 'Invalid id' });
    const ok = removeFromDownloadWishlist(id);
    if (!ok) return reply.code(404).send({ error: 'Not found' });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>(
    '/api/tv/download-wishlist/:id/download',
    async (request, reply) => {
      const id = Number(request.params.id);
      if (!Number.isFinite(id) || id <= 0) return reply.code(400).send({ error: 'Invalid id' });
      try {
        const result = await startWishlistDownload(paths, id);
        kickActiveDownloadsRefresh();
        return result;
      } catch (error) {
        return reply.code(400).send({
          error: error instanceof Error ? error.message : String(error),
        });
      }
    },
  );

  app.post('/api/tv/download-wishlist/check', async () => {
    const result = await checkDownloadWishlist();
    return { ok: true, ...result, items: listDownloadWishlist() };
  });
  // Admin can nudge a background refresh without blocking the request on a NAS walk.
  app.post('/api/downloads/refresh', async () => {
    kickActiveDownloadsRefresh();
    return { ok: true, items: getCachedActiveDownloads() };
  });
  app.get<{ Querystring: { sort?: string } }>('/api/tv/movies', async (request) => {
    const sort =
      request.query.sort === 'recent'
        ? 'recent'
        : request.query.sort === 'rating'
          ? 'rating'
          : 'alpha';
    return getTvMovies(sort, paths, reqProfileId(request));
  });
  app.get<{ Params: { id: string } }>('/api/tv/movies/:id', async (request, reply) => {
    const movieId = Number(request.params.id);
    const movie = getTvMovie(movieId, reqProfileId(request));
    if (!movie) return reply.code(404).send({ error: 'Movie not found' });
    const filePath = getMovieFilePath(movieId);
    const [mediaInfo, extra] = await Promise.all([
      // ffprobe's own timeout can't interrupt a read stuck on the NAS; cap the wait here instead.
      filePath
        ? Promise.race([
            probeDetailedMediaInfo(filePath),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
          ])
        : null,
      movie.tmdbId
        ? Promise.race([
            getRichMovieInfo(movie.tmdbId),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 2600)),
          ])
        : null,
    ]);
    return { ...movie, mediaInfo, extra };
  });

  /** Top-billed cast + title logo — used by Home hero (fast, cached). */
  app.get<{ Params: { id: string } }>('/api/tv/movies/:id/cast', async (request, reply) => {
    const movieId = Number(request.params.id);
    const movie = getTvMovie(movieId, reqProfileId(request));
    if (!movie) return reply.code(404).send({ error: 'Movie not found' });
    if (!movie.tmdbId) {
      return { cast: [] as Array<{ name: string; character: string }>, logoUrl: null as string | null };
    }
    const [cast, logoUrl] = await Promise.all([
      getTopCast('movie', movie.tmdbId, 3),
      getTitleLogoUrl('movie', movie.tmdbId),
    ]);
    return { cast, logoUrl };
  });
  app.post<{ Params: { id: string }; Body: { positionSeconds?: number; durationSeconds?: number } }>(
    '/api/tv/movies/:id/progress',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      const position = Number(request.body?.positionSeconds ?? 0);
      if (!getTvMovie(id, pid)) return reply.code(404).send({ error: 'Movie not found' });
      updateMovieProgress(id, position, request.body?.durationSeconds, pid);
      return { ok: true };
    },
  );
  app.post<{ Body: { mediaType?: string; mediaId?: number } }>(
    '/api/tv/continue-watching/dismiss',
    async (request, reply) => {
      const mediaType = request.body?.mediaType === 'episode' ? 'episode' : 'movie';
      const mediaId = Number(request.body?.mediaId);
      if (!Number.isFinite(mediaId) || mediaId <= 0) {
        return reply.code(400).send({ error: 'Invalid mediaId' });
      }
      try {
        return dismissContinueWatching(mediaType, mediaId, reqProfileId(request));
      } catch (error) {
        return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
      }
    },
  );
  app.post<{ Params: { id: string }; Body: { watched?: boolean } }>(
    '/api/tv/movies/:id/watched',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      if (!getTvMovie(id, pid)) return reply.code(404).send({ error: 'Movie not found' });
      setMovieWatched(id, Boolean(request.body?.watched), pid);
      return { ok: true, watched: Boolean(request.body?.watched) };
    },
  );

  app.post<{
    Body: { mediaType?: string; mediaId?: number; onList?: boolean };
  }>('/api/tv/watchlist', async (request, reply) => {
    const pid = reqProfileId(request);
    const mediaType = String(request.body?.mediaType || '');
    const mediaId = Number(request.body?.mediaId);
    const onList = Boolean(request.body?.onList);
    if (mediaType !== 'movie' && mediaType !== 'series') {
      return reply.code(400).send({ error: 'mediaType must be movie or series' });
    }
    if (!Number.isFinite(mediaId) || mediaId <= 0) {
      return reply.code(400).send({ error: 'Invalid mediaId' });
    }
    try {
      return setWatchlist(mediaType as WatchlistMediaType, mediaId, onList, pid);
    } catch (error) {
      return reply.code(404).send({ error: error instanceof Error ? error.message : String(error) });
    }
  });

  app.post<{ Params: { id: string }; Body: { rating?: string | null } }>(
    '/api/tv/movies/:id/rating',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      if (!getTvMovie(id, pid)) return reply.code(404).send({ error: 'Movie not found' });
      const raw = request.body?.rating ?? null;
      const valid: UserRatingValue | null =
        raw === 'okay' || raw === 'good' || raw === 'great' ? raw : null;
      return { ok: true, ...setMediaRating('movie', id, valid, pid) };
    },
  );
  app.get('/api/tv/series', async () => {
    const data = await getTvSeriesList(paths);
    const featured =
      (data.items || []).find((item) => Boolean(item.backdropUrl) && Number(item.id) > 0) ||
      (data.items || []).find((item) => Number(item.id) > 0);
    if (featured) {
      prewarmHeroPreview(paths, 'series', featured.id);
    }
    return data;
  });
  app.get<{ Params: { id: string } }>('/api/tv/series/:id', async (request, reply) => {
    const series = getTvSeries(Number(request.params.id), reqProfileId(request));
    if (!series) return reply.code(404).send({ error: 'Series not found' });
    return series;
  });

  /** Top-billed cast + title logo — used by TV Shows hero (fast, cached). */
  app.get<{ Params: { id: string } }>('/api/tv/series/:id/cast', async (request, reply) => {
    const seriesId = Number(request.params.id);
    const series = getTvSeries(seriesId, reqProfileId(request));
    if (!series) return reply.code(404).send({ error: 'Series not found' });
    const tmdbId = Number((series as { tmdbId?: number | null }).tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      return { cast: [] as Array<{ name: string; character: string }>, logoUrl: null as string | null };
    }
    const [cast, logoUrl] = await Promise.all([
      getTopCast('tv', tmdbId, 3),
      getTitleLogoUrl('tv', tmdbId),
    ]);
    return { cast, logoUrl };
  });
  app.post<{ Params: { id: string }; Body: { rating?: string | null } }>(
    '/api/tv/series/:id/rating',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      if (!getTvSeries(id, pid)) return reply.code(404).send({ error: 'Series not found' });
      const raw = request.body?.rating ?? null;
      const valid: UserRatingValue | null =
        raw === 'okay' || raw === 'good' || raw === 'great' ? raw : null;
      return { ok: true, ...setMediaRating('series', id, valid, pid) };
    },
  );
  app.get<{ Params: { id: string } }>('/api/tv/episodes/:id', async (request, reply) => {
    const pid = reqProfileId(request);
    const episode = getEpisode(Number(request.params.id), pid);
    if (!episode) return reply.code(404).send({ error: 'Episode not found' });
    const series = getTvSeries(episode.seriesId, pid);
    return {
      ...episode,
      seriesTitle: series?.title ?? null,
      posterUrl: series?.posterUrl ?? null,
    };
  });
  app.post<{ Params: { id: string }; Body: { rating?: string | null } }>(
    '/api/tv/episodes/:id/rating',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      if (!getEpisode(id, pid)) return reply.code(404).send({ error: 'Episode not found' });
      const raw = request.body?.rating ?? null;
      const valid: UserRatingValue | null =
        raw === 'okay' || raw === 'good' || raw === 'great' ? raw : null;
      return { ok: true, ...setMediaRating('episode', id, valid, pid) };
    },
  );

  app.get<{ Params: { id: string } }>('/api/tv/episodes/:id/next', async (request, reply) => {
    const pid = reqProfileId(request);
    const episode = getEpisode(Number(request.params.id), pid);
    if (!episode) return reply.code(404).send({ error: 'Episode not found' });
    const series = getTvSeries(episode.seriesId, pid);
    if (!series) return { next: null };
    const idx = series.episodes.findIndex((e) => e.id === episode.id);
    const nextEp = idx >= 0 && idx + 1 < series.episodes.length ? series.episodes[idx + 1] : null;
    if (!nextEp) return { next: null };
    const code = `S${String(nextEp.season).padStart(2, '0')}E${String(nextEp.episode).padStart(2, '0')}`;
    return {
      next: {
        id: nextEp.id,
        seasonNumber: nextEp.season,
        episodeNumber: nextEp.episode,
        title: `${series.title} · ${code}${nextEp.title ? ` · ${nextEp.title}` : ''}`,
        episodeTitle: nextEp.title ?? code,
        playUrl: nextEp.playUrl,
      },
    };
  });
  app.post<{ Params: { id: string }; Body: { positionSeconds?: number; durationSeconds?: number } }>(
    '/api/tv/episodes/:id/progress',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      if (!getEpisode(id, pid)) return reply.code(404).send({ error: 'Episode not found' });
      updateEpisodeProgress(
        id,
        Number(request.body?.positionSeconds ?? 0),
        request.body?.durationSeconds,
        pid,
      );
      return { ok: true };
    },
  );
  app.post<{ Params: { id: string }; Body: { watched?: boolean } }>(
    '/api/tv/episodes/:id/watched',
    async (request, reply) => {
      const id = Number(request.params.id);
      const pid = reqProfileId(request);
      if (!getEpisode(id, pid)) return reply.code(404).send({ error: 'Episode not found' });
      setEpisodeWatched(id, Boolean(request.body?.watched), pid);
      return { ok: true, watched: Boolean(request.body?.watched) };
    },
  );
  app.get<{ Querystring: { q?: string; type?: string; genre?: string; decade?: string } }>(
    '/api/tv/search',
    async (request) =>
      searchTvCatalog(request.query.q ?? '', reqProfileId(request), {
        type:
          request.query.type === 'movie' || request.query.type === 'series'
            ? request.query.type
            : 'all',
        genre: request.query.genre,
        decade: request.query.decade,
        paths,
      }),
  );

  app.get<{ Params: { id: string } }>('/api/tv/movies/:id/subtitles', async (request, reply) => {
    const id = Number(request.params.id);
    if (!getTvMovie(id)) return reply.code(404).send({ error: 'Movie not found' });
    return { items: await getSubtitlesForPlayback(paths, 'movie', id) };
  });

  app.get<{ Params: { id: string } }>('/api/tv/episodes/:id/subtitles', async (request, reply) => {
    const id = Number(request.params.id);
    if (!getEpisode(id)) return reply.code(404).send({ error: 'Episode not found' });
    return { items: await getSubtitlesForPlayback(paths, 'episode', id) };
  });

  app.get<{ Params: { id: string } }>('/api/tv/movies/:id/skip-segments', async (request, reply) => {
    const id = Number(request.params.id);
    if (!getTvMovie(id)) return reply.code(404).send({ error: 'Movie not found' });
    return getMovieSkipSegments(id);
  });

  app.get<{ Params: { id: string } }>('/api/tv/episodes/:id/skip-segments', async (request, reply) => {
    const id = Number(request.params.id);
    if (!getEpisode(id)) return reply.code(404).send({ error: 'Episode not found' });
    return getEpisodeSkipSegments(id);
  });

  // Free TMDB Trailers (per movie, per series, and Latest 15 Trailers from TMDB)
  app.get<{ Params: { id: string } }>('/api/tv/movies/:id/trailers', async (request, reply) => {
    const id = Number(request.params.id);
    if (!getTvMovie(id)) return reply.code(404).send({ error: 'Movie not found' });
    return { items: await getTrailersForMedia('movie', id) };
  });

  app.get<{ Params: { id: string } }>('/api/tv/series/:id/trailers', async (request, reply) => {
    const id = Number(request.params.id);
    if (!getTvSeries(id)) return reply.code(404).send({ error: 'Series not found' });
    return { items: await getTrailersForMedia('series', id) };
  });

  app.get('/api/tv/trailers/latest', async () => ({
    items: await getLatestTrailers(20),
  }));

  app.get<{ Params: { mediaType: string; tmdbId: string } }>(
    '/api/tv/trailers/tmdb/:mediaType/:tmdbId',
    async (request, reply) => {
      const mediaType = String(request.params.mediaType || '') === 'series' ? 'series' : 'movie';
      const tmdbId = Number(request.params.tmdbId);
      if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
        return reply.code(400).send({ error: 'Invalid tmdbId' });
      }
      return { items: await getTrailersForTmdbId(mediaType, tmdbId) };
    },
  );

  app.get('/api/tv/streaming', async () => getStreamingProviderRails());

  /** Title logo + top cast for a TMDB movie or series that is not in the library. */
  app.get<{ Params: { mediaType: string; tmdbId: string } }>(
    '/api/tv/tmdb/:mediaType/:tmdbId/branding',
    async (request, reply) => {
      const mediaType = String(request.params.mediaType || '') === 'series' ? 'series' : 'movie';
      const tmdbId = Number(request.params.tmdbId);
      if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
        return reply.code(400).send({ error: 'Invalid tmdbId' });
      }
      const kind = mediaType === 'series' ? 'tv' : 'movie';
      const [cast, logoUrl] = await Promise.all([
        getTopCast(kind, tmdbId, 3).catch(() => []),
        getTitleLogoUrl(kind, tmdbId).catch(() => null),
      ]);
      return { cast, logoUrl };
    },
  );

  app.get('/api/tv/cinema', async () => getCinemaRails());

  app.get<{ Params: { tmdbId: string } }>('/api/tv/cinema/:tmdbId/providers', async (request, reply) => {
    const tmdbId = Number(request.params.tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      return reply.code(400).send({ error: 'Invalid tmdbId' });
    }
    return getCinemaWatchProviders(tmdbId);
  });

  app.get<{ Params: { tmdbId: string } }>('/api/tv/cinema/:tmdbId/branding', async (request, reply) => {
    const tmdbId = Number(request.params.tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      return reply.code(400).send({ error: 'Invalid tmdbId' });
    }
    return getCinemaBranding(tmdbId);
  });

  /** Fire TV deep link for Watch on Netflix/Prime — content id when known, else null. */
  app.get<{
    Querystring: { provider?: string; title?: string; year?: string; tmdbId?: string };
  }>('/api/tv/streaming/deep-link', async (request) => {
    const { resolveStreamingDeepLink } = await import('./services/streamingDeepLinks.js');
    const provider = String(request.query.provider || '').trim().toLowerCase();
    const title = String(request.query.title || '').trim();
    const yearRaw = Number(request.query.year);
    const tmdbRaw = Number(request.query.tmdbId);
    const result = await resolveStreamingDeepLink({
      provider,
      title,
      year: Number.isFinite(yearRaw) && yearRaw > 0 ? yearRaw : null,
      tmdbId: Number.isFinite(tmdbRaw) && tmdbRaw > 0 ? tmdbRaw : null,
    });
    return result;
  });

  app.get<{ Params: { id: string } }>('/api/subtitles/:id', async (request, reply) => {
    const filePath = getSubtitleFilePath(Number(request.params.id));
    if (!filePath || !existsSync(filePath)) return reply.code(404).send({ error: 'Subtitle not found' });
    const stats = statSync(filePath);
    reply.header('Content-Type', 'text/vtt; charset=utf-8');
    reply.header('Content-Length', stats.size);
    reply.header('Cache-Control', 'public, max-age=3600');
    return reply.send(createReadStream(filePath));
  });

  app.get('/api/subtitles/status', async () => getOpenSubtitlesStatus());
  app.post('/api/subtitles/backfill', async () => backfillLibrarySubtitles(paths));

  app.get<{ Params: { id: string }; Querystring: { start?: string } }>('/media/movie/:id', async (request, reply) => {
    const filePath = getMovieFilePath(Number(request.params.id));
    if (!filePath) return reply.code(404).send({ error: 'Movie not found' });
    await sendPlayback(request, reply, filePath);
  });

  app.get<{ Params: { id: string }; Querystring: { start?: string } }>(
    '/media/episode/:id',
    async (request, reply) => {
      const filePath = getEpisodeFilePath(Number(request.params.id));
      if (!filePath) return reply.code(404).send({ error: 'Episode not found' });
      await sendPlayback(request, reply, filePath);
    },
  );

  app.get<{ Params: { id: string } }>('/media/episode/:id/info', async (request, reply) => {
    const filePath = getEpisodeFilePath(Number(request.params.id));
    if (!filePath) return reply.code(404).send({ error: 'Episode not found' });
    const probe = await probeMediaFile(filePath);
    return { durationSeconds: probe.durationSeconds ?? null };
  });

  const shutdown = async (signal: string) => {
    markServerExit(`signal-${signal}`, { exitCode: 0, signal });
    stopActiveDownloadsCache();
    stopDownloadWishlistChecker();
    stopNightlyLibraryScan();
    stopEpisodeAdvisorScheduler();
    stopManagedTorlnkServe();
    try {
      await app.close();
    } catch (error) {
      logServerLifecycle('warn', 'app-close-error', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  ensureAppVersionFile();

  // Listen first so health/admin/TV never wait on NAS download scans at boot.
  await app.listen({ port: PORT, host: HOST });
  markServerBoot({
    port: PORT,
    host: HOST,
    environment: paths.environment,
    lifecycleLog: getServerLifecycleLogPath(),
  });
  try {
    logActivity('info', 'system', `Lifecycle log: ${getServerLifecycleLogPath()}`);
  } catch {
    /* ignore */
  }
  startEventLoopStallMonitor();

  // Torlnk stages on local SSD — safe to start without touching Z:\.
  setTimeout(() => {
    void ensureTorlnkServe(paths).catch(() => {});
  }, 20_000);
  // Advisory-only periodic new-episode checker (never auto-downloads)
  startEpisodeAdvisorScheduler();

  // Nothing in the background walks the NAS except the nightly library check.
  // Torlnk adds finished downloads straight into the library; external torrent apps
  // save into movie folders and are picked up by Scan Library / the nightly check.
  startActiveDownloadsCache();
  startDownloadWishlistChecker();
  startNightlyLibraryScan(paths);

  logActivity('info', 'system', 'PicSee Media Manager started', {
    port: PORT,
    host: HOST,
    environment: paths.environment,
  });

  console.log('');
  console.log(`PicSee admin dashboard:  http://127.0.0.1:${PORT}`);
  console.log(`PicSee TV preview:       http://127.0.0.1:${PORT}/tv/`);
  console.log('Library check: nightly at 3am, or Admin → Scan Library');
  console.log('');
}

/**
 * Any synchronous NAS/ffmpeg call on the main thread freezes admin + Fire TV.
 * Log stalls so the next one shows up in Activity instead of looking like a crash.
 */
function startEventLoopStallMonitor(): void {
  const intervalMs = 1000;
  const stallThresholdMs = 2000;
  let expected = Date.now() + intervalMs;
  const timer = setInterval(() => {
    const now = Date.now();
    const lagMs = now - expected;
    expected = now + intervalMs;
    if (lagMs < stallThresholdMs) return;
    const seconds = (lagMs / 1000).toFixed(1);
    console.warn(`[stall] Event loop was blocked for ${seconds}s`);
    logServerLifecycle('warn', 'event-loop-stall', { lagMs, seconds: Number(seconds) });
    try {
      logActivity('warn', 'system', `Server was unresponsive for ${seconds}s (blocking work on main thread)`, {
        lagMs,
      });
    } catch {
      /* DB unavailable */
    }
  }, intervalMs);
  timer.unref();
}

main().catch((error: unknown) => {
  console.error('Failed to start PicSee Media Manager');
  console.error(error);
  markServerExit('startup-failed', {
    exitCode: 1,
    message: error instanceof Error ? error.message : String(error),
    stack: error instanceof Error ? error.stack : null,
  });
  process.exit(1);
});
