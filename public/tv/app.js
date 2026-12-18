const screen = document.getElementById('screen');
const playerShell = document.getElementById('player-shell');
const player = document.getElementById('player');
const playerTitle = document.getElementById('player-title');
const playerBack = document.getElementById('player-back');
const playerSeeMore = document.getElementById('player-see-more');
const playerCc = document.getElementById('player-cc');
const playerError = document.getElementById('player-error');
const playerSpinner = document.getElementById('player-spinner');
const playerSpinnerLabel = document.getElementById('player-spinner-label');
const playerEndOverlay = document.getElementById('player-end-overlay');
const trailerShell = document.getElementById('trailer-shell');
const trailerBack = document.getElementById('trailer-back');
const trailerTitle = document.getElementById('trailer-title');
const trailerMeta = document.getElementById('trailer-meta');
const trailerOverview = document.getElementById('trailer-overview');
const trailerCast = document.getElementById('trailer-cast');
const trailerPoster = document.getElementById('trailer-poster');
const trailerKindPill = document.getElementById('trailer-kind-pill');
const trailerClipLabel = document.getElementById('trailer-clip-label');
const trailerPlayToggle = document.getElementById('trailer-play-toggle');
const trailerFullscreenToggle = document.getElementById('trailer-fullscreen-toggle');
const trailerMuteToggle = document.getElementById('trailer-mute-toggle');
const trailerWishlistBtn = document.getElementById('trailer-wishlist-btn');
const trailerNext = document.getElementById('trailer-next');
const trailerFrame = document.getElementById('trailer-frame');
const splash = document.getElementById('splash');
const splashHint = document.getElementById('splash-hint');
const openerVideoEl = document.getElementById('opener-video');
const appRoot = document.getElementById('app');
const soundToggle = document.getElementById('sound-toggle');
const profileBtn = document.getElementById('profile-btn');
const profileBtnChip = document.getElementById('profile-btn-chip');
const profileBtnName = document.getElementById('profile-btn-name');
const navDownloadsAlert = document.getElementById('nav-downloads-alert');
const navDownloadsLabel = document.getElementById('nav-downloads-label');
const navMenuBtn = document.getElementById('nav-menu-btn');
const profileGate = document.getElementById('profile-gate');
const profileGateGrid = document.getElementById('profile-gate-grid');
const profileGateAddForm = document.getElementById('profile-gate-add-form');
const profileGateAddInput = document.getElementById('profile-gate-add-input');
const profileGateAddCancel = document.getElementById('profile-gate-add-cancel');
const profileGateAddError = document.getElementById('profile-gate-add-error');
const profileGateBack = document.getElementById('profile-gate-back');

const SOUND_PREF_KEY = 'newflix.introSoundEnabled';
const SUBS_PREF_KEY = 'newflix.subtitlesEnabled';
const PROFILE_PREF_KEY = 'newflix.activeProfileId';
let activeProfile = null;
let profilesList = [];
let profileGateAllowCancel = false;
let profileSelectionPending = true;
let preferredSubtitleIndex = 0;
const UNLOCK_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'click', 'mousedown'];

let currentNav = 'home';
let lastFocus = null;
let homeHeroRefreshTimer = null;
let progressTimer = null;
let liveStream = null;
let seekDragging = false;
const playerTimeline = document.getElementById('player-timeline');
const playerToggle = document.getElementById('player-toggle');
const playerTime = document.getElementById('player-time');
const playerSeek = document.getElementById('player-seek');
const playerFullscreen = document.getElementById('player-fullscreen');
const playerSkipSegment = document.getElementById('player-skip-segment');
let introStartedThisLoad = false;
let skipSegments = null;
let skipSegmentsDismissed = new Set();
let activeSkipKind = null;

function wait(ms) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function isIntroSoundEnabled() {
  const saved = localStorage.getItem(SOUND_PREF_KEY);
  if (saved === null) return true;
  return saved === 'true';
}

function sendTrailerHeroCommand(func, args = []) {
  const frame = document.getElementById('hero-trailer-frame');
  if (!frame?.contentWindow) return;
  try {
    frame.contentWindow.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      '*',
    );
  } catch {
    /* ignore */
  }
}

function applyHeroPreviewSoundPref() {
  const wantSound = isIntroSoundEnabled();
  document.querySelectorAll('.hero-preview-video').forEach((el) => {
    if (!(el instanceof HTMLVideoElement)) return;
    el.muted = !wantSound;
    el.defaultMuted = !wantSound;
    if (wantSound) el.removeAttribute('muted');
    else el.setAttribute('muted', '');
  });
  // Latest Trailers YouTube billboard follows the same speaker preference.
  sendTrailerHeroCommand(wantSound ? 'unMute' : 'mute');
  sendTrailerHeroCommand('setVolume', [wantSound ? 100 : 0]);
}

function setIntroSoundEnabled(enabled) {
  localStorage.setItem(SOUND_PREF_KEY, enabled ? 'true' : 'false');
  syncSoundToggle();
  applyHeroPreviewSoundPref();
  if (!enabled) stopIntroSound();
}

function syncSoundToggle() {
  const enabled = isIntroSoundEnabled();
  const label = enabled ? 'Mute sound' : 'Unmute sound';
  document.querySelectorAll('.hero-mute').forEach((button) => {
    button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    if (button.hasAttribute('data-tooltip')) {
      button.setAttribute('data-tooltip', label);
      button.setAttribute('aria-label', label);
      button.removeAttribute('title');
    } else {
      button.title = label;
    }
  });
}

function stopIntroSound() {
  if (openerVideoEl) {
    try {
      openerVideoEl.muted = true;
    } catch {
      /* ignore */
    }
  }
  document.querySelectorAll('.hero-preview-video').forEach((el) => {
    if (el instanceof HTMLVideoElement) el.muted = true;
  });
}

function setSplashWaiting(waiting) {
  if (!splash) return;
  splash.classList.toggle('is-waiting', waiting);
  if (splashHint) splashHint.hidden = !waiting;
}

const OPENER_VIDEO_FALLBACK_SEC = 4.1;
const OPENER_DURATION_SEC = 4.1;
const OPENER_REDUCED_DURATION_SEC = 1.2;

function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}

function getOpenerDurationSeconds() {
  return prefersReducedMotion() ? OPENER_REDUCED_DURATION_SEC : OPENER_DURATION_SEC;
}

function startSplashAnimation(durationSec) {
  if (!splash) return;
  const effectiveSec = durationSec || getOpenerDurationSeconds();
  splash.style.setProperty('--splash-duration', `${effectiveSec}s`);
  splash.setAttribute('aria-hidden', 'false');
  setSplashWaiting(false);
  // Drop any static hold before revealing the animated opener.
  splash.classList.remove('is-playing', 'is-done', 'is-warm-start');
  void splash.offsetWidth;
  splash.classList.add('is-playing');
}

/**
 * Play /picsee_new.mp4 (native 16:9 video + audio) in the opener stage.
 * Attempts unmuted playback when sound is enabled, and falls back to muted
 * playback immediately if browser autoplay policy blocks sound so the splash
 * never freezes or stalls.
 */
async function playOpenerVideo({ fromGesture = false, boundStartupWait = false } = {}) {
  // Animated opener owns the stage alone — never leave a static wordmark behind it.
  splash?.classList.remove('is-warm-start');

  if (!openerVideoEl) {
    if (boundStartupWait) return;
    startSplashAnimation(getOpenerDurationSeconds());
    await wait(Math.round(getOpenerDurationSeconds() * 1000));
    return;
  }

  const reduced = prefersReducedMotion();
  openerVideoEl.loop = false;
  openerVideoEl.playsInline = true;
  openerVideoEl.volume = 1;
  try {
    openerVideoEl.pause();
    openerVideoEl.currentTime = 0;
  } catch {
    /* ignore */
  }

  if (reduced) {
    if (boundStartupWait) return;
    openerVideoEl.muted = true;
    startSplashAnimation(OPENER_REDUCED_DURATION_SEC);
    await wait(Math.round(OPENER_REDUCED_DURATION_SEC * 1000));
    return;
  }

  const wantSound = isIntroSoundEnabled();
  let fellBackToMuted = false;
  let startupAbandoned = false;

  const tryStart = async () => {
    if (wantSound) {
      openerVideoEl.muted = false;
      try {
        await openerVideoEl.play();
        return true;
      } catch {
        // Browser blocked unmuted autoplay — retry muted so the opener plays immediately.
        fellBackToMuted = true;
      }
    }
    if (startupAbandoned) return false;
    openerVideoEl.muted = true;
    try {
      await openerVideoEl.play();
      return true;
    } catch {
      return false;
    }
  };

  // Keep the stage dark until the mp4 is actually playing — never fade in over a static logo.
  let startupTimer;
  const started = boundStartupWait
    ? await Promise.race([
        tryStart(),
        new Promise((resolve) => {
          startupTimer = window.setTimeout(() => resolve(false), 2500);
        }),
      ])
    : await tryStart();
  window.clearTimeout(startupTimer);
  if (!started) {
    if (boundStartupWait) {
      startupAbandoned = true;
      openerVideoEl.pause();
    } else {
      await wait(1200);
    }
    return;
  }
  startSplashAnimation(OPENER_VIDEO_FALLBACK_SEC);

  // If desktop autoplay policy forced muted playback, unmute seamlessly on any user gesture.
  let removeUnmuteListeners = null;
  if (fellBackToMuted && wantSound && !fromGesture) {
    const onGestureUnmute = () => {
      if (isIntroSoundEnabled() && openerVideoEl && !openerVideoEl.paused && !openerVideoEl.ended) {
        try {
          openerVideoEl.muted = false;
          openerVideoEl.volume = 1;
        } catch {
          /* ignore */
        }
      }
      removeUnmuteListeners?.();
    };
    removeUnmuteListeners = () => {
      UNLOCK_EVENTS.forEach((eventName) => {
        window.removeEventListener(eventName, onGestureUnmute, true);
      });
      removeUnmuteListeners = null;
    };
    UNLOCK_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, onGestureUnmute, { capture: true, once: true });
    });
  }

  await new Promise((resolve) => {
    let settled = false;
    let safetyTimer = null;

    const cleanup = () => {
      if (safetyTimer) window.clearTimeout(safetyTimer);
      openerVideoEl.removeEventListener('ended', done);
      openerVideoEl.removeEventListener('error', done);
      openerVideoEl.removeEventListener('loadedmetadata', armTimer);
      removeUnmuteListeners?.();
    };

    const done = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const armTimer = () => {
      if (safetyTimer) window.clearTimeout(safetyTimer);
      const rawDuration = Number.isFinite(openerVideoEl.duration) && openerVideoEl.duration > 0
        ? openerVideoEl.duration
        : OPENER_VIDEO_FALLBACK_SEC;
      const ms = Math.min(6000, Math.max(1500, Math.ceil(rawDuration * 1000) + 650));
      safetyTimer = window.setTimeout(done, ms);
    };

    if (openerVideoEl.ended) {
      done();
      return;
    }

    openerVideoEl.addEventListener('ended', done, { once: true });
    openerVideoEl.addEventListener('error', done, { once: true });
    openerVideoEl.addEventListener('loadedmetadata', armTimer, { once: true });
    armTimer();
  });
}

function finishSplash() {
  setSplashWaiting(false);
  splash?.classList.add('is-done');
  splash?.setAttribute('aria-hidden', 'true');
  if (openerVideoEl) {
    window.setTimeout(() => {
      if (splash?.classList.contains('is-done')) {
        try {
          openerVideoEl.pause();
        } catch {
          /* ignore */
        }
      }
    }, 650);
  }
}

function isFireTvClient() {
  return Boolean(window.NewflixNative) || new URLSearchParams(window.location.search).get('client') === 'firetv';
}

let tvToastTimer = 0;
function showToast(message) {
  const text = String(message || '').trim();
  if (!text) return;
  let el = document.getElementById('tv-toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'tv-toast';
    el.className = 'tv-toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = text;
  el.classList.add('is-visible');
  window.clearTimeout(tvToastTimer);
  tvToastTimer = window.setTimeout(() => el.classList.remove('is-visible'), 3200);
}

async function runSplashSequence() {
  if (!splash) return;

  const fireTv = isFireTvClient();
  // Only once per application load — never again while navigating screens.
  if (introStartedThisLoad) {
    if (!fireTv) finishSplash();
    return;
  }
  introStartedThisLoad = true;

  // The installed app requests the animated opener only for a fresh launch.
  if (fireTv && new URLSearchParams(window.location.search).get('opener') !== '1') {
    splash.classList.add('is-warm-start');
    return;
  }

  try {
    await playOpenerVideo({ boundStartupWait: fireTv });
  } finally {
    if (fireTv) {
      // Keep the last frame in place until the library or profile picker is ready.
      openerVideoEl?.pause();
    } else {
      finishSplash();
    }
  }
}

let introReplayBusy = false;

async function replayPicSeeIntro() {
  if (!splash || introReplayBusy) return;
  introReplayBusy = true;
  splash.classList.remove('is-warm-start');
  const previousFocus = document.activeElement;
  try {
    await playOpenerVideo({ fromGesture: true });
  } finally {
    finishSplash();
    introReplayBusy = false;
    if (previousFocus && typeof previousFocus.focus === 'function' && document.contains(previousFocus)) {
      previousFocus.focus();
    }
  }
}

window.replayPicSeeIntro = replayPicSeeIntro;
window.replayNewflixIntro = replayPicSeeIntro;

async function runSplashIntro() {
  if (!splash) return;

  try {
    await runSplashSequence();
  } catch (error) {
    console.error('Splash failed', error);
    if (!isFireTvClient()) finishSplash();
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll("'", '&#39;');
}

/** Clean title for UI: movie name only — no years, dots, or release tags. */
function displayTitle(raw) {
  let title = String(raw ?? '').trim();
  if (!title) return '';
  title = title.replace(/[._]+/g, ' ');
  title = title.replace(/\(\s*((?:19|20)\d{2})\s*\)/g, ' ');
  title = title.replace(/\[(?:19|20)\d{2}\]/g, ' ');
  title = title.replace(/(?:^|[\s\-])((?:19|20)\d{2})(?=$|[\s\-])/g, ' ');
  title = title.replace(
    /\b(720p|1080p|2160p|480p|bluray|blu-ray|webrip|web-dl|webdl|hdtv|x264|x265|h264|h265|hevc|yify|rarbg|proper|repack)\b/gi,
    ' ',
  );
  title = title.replace(/\s+/g, ' ').trim();
  return title || String(raw ?? '').trim();
}

function posterMarkup(item) {
  const title = displayTitle(item.title);
  if (item.posterUrl) {
    return `<img src="${escapeHtml(item.posterUrl)}" alt="${escapeHtml(title)} poster" loading="lazy" />`;
  }
  return `<div class="poster-fallback">${escapeHtml(title)}</div>`;
}

function collectGenres(items) {
  const set = new Set();
  for (const item of items) {
    String(item.genres || '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .forEach((genre) => set.add(genre));
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

function filterByGenre(items, genre) {
  if (!genre || genre === 'all') return items;
  return items.filter((item) =>
    String(item.genres || '')
      .split(',')
      .map((part) => part.trim().toLowerCase())
      .includes(genre.toLowerCase()),
  );
}

function heroCastMarkup(cast) {
  const names = (Array.isArray(cast) ? cast : [])
    .map((c) => (c && c.name ? String(c.name).trim() : ''))
    .filter(Boolean)
    .slice(0, 3);
  if (!names.length) return '';
  return `<p class="hero-cast">Starring ${escapeHtml(names.join(', '))}</p>`;
}

/** Official title logo — replaces the text title when present. */
function heroLogoMarkup(logoUrl) {
  const url = typeof logoUrl === 'string' ? logoUrl.trim() : '';
  if (!url) return '';
  return `<div class="hero-logo"><img src="${escapeHtml(url)}" alt="" decoding="async" /></div>`;
}

function applyHeroLogoSlot(host, logoUrl) {
  const slot = host?.querySelector?.('.hero-logo-slot');
  if (!slot) return;
  slot.classList.remove('is-pending');
  slot.innerHTML = heroLogoMarkup(logoUrl);
  const title = host?.querySelector?.('.hero-copy h1');
  if (title) title.hidden = Boolean(logoUrl);
}

function heroLogoPending(item) {
  if (!item || Object.prototype.hasOwnProperty.call(item, 'logoUrl')) return false;
  if (item.tmdbId) return true;
  return Boolean(item.id && (item.type === 'movie' || item.type === 'series'));
}

function heroBrandMarkup(item, title) {
  const pending = heroLogoPending(item);
  const logoUrl = typeof item?.logoUrl === 'string' ? item.logoUrl.trim() : '';
  return `
        <div class="hero-logo-slot${pending ? ' is-pending' : ''}">${heroLogoMarkup(logoUrl)}</div>
        <h1${logoUrl || pending ? ' hidden' : ''}>${escapeHtml(title)}</h1>`;
}

function heroTagsMarkup() {
  // Bottom hero pills removed — recommendation status lives in the meta line badge.
  return '';
}

/**
 * Fill hero cast + logo without blocking first paint (Home / Movies / TV Shows).
 * Caches on the item so slides / re-renders stay instant.
 */
async function enrichHeroBranding(item, host, { isStillCurrent } = {}) {
  if (!item || !item.id) return;
  const kind = item.type === 'series' ? 'series' : item.type === 'movie' ? 'movie' : null;
  if (!kind) {
    item.logoUrl = null;
    if (host?.isConnected) applyHeroLogoSlot(host, null);
    return;
  }

  const castReady = Object.prototype.hasOwnProperty.call(item, 'cast');
  const logoReady = Object.prototype.hasOwnProperty.call(item, 'logoUrl');
  if (castReady && logoReady) {
    if (host?.isConnected && (!isStillCurrent || isStillCurrent())) {
      applyHeroLogoSlot(host, item.logoUrl);
      const slot = host.querySelector('.hero-cast-slot');
      if (slot && !slot.querySelector('.hero-cast')) slot.innerHTML = heroCastMarkup(item.cast);
    }
    return;
  }
  if (item._castLoading) return;
  item._castLoading = true;
  try {
    const endpoint =
      kind === 'series' ? `/api/tv/series/${item.id}/cast` : `/api/tv/movies/${item.id}/cast`;
    const data = await fetchJson(endpoint);
    const cast = Array.isArray(data?.cast) ? data.cast.slice(0, 3) : [];
    const logoUrl = typeof data?.logoUrl === 'string' && data.logoUrl.trim() ? data.logoUrl.trim() : null;
    item.cast = cast;
    item.logoUrl = logoUrl;
    const liveHost = host?.isConnected
      ? host
      : screen?.querySelector('.home-hero-slide-host, .category-hero-stage') || screen;
    if (!liveHost) return;
    if (typeof isStillCurrent === 'function' && !isStillCurrent()) return;
    applyHeroLogoSlot(liveHost, logoUrl);
    const slot = liveHost.querySelector('.hero-cast-slot');
    if (slot) slot.innerHTML = heroCastMarkup(cast);
  } catch {
    item.cast = item.cast || [];
    if (!Object.prototype.hasOwnProperty.call(item, 'logoUrl')) item.logoUrl = null;
    const liveHost = host?.isConnected
      ? host
      : screen?.querySelector('.home-hero-slide-host, .category-hero-stage') || screen;
    if (liveHost && (!isStillCurrent || isStillCurrent())) applyHeroLogoSlot(liveHost, null);
  } finally {
    item._castLoading = false;
  }
}

async function enrichTmdbHeroBranding(item, host, { mediaType = 'movie', isStillCurrent } = {}) {
  if (!item?.tmdbId) return;
  const apply = (target) => {
    if (!target?.isConnected) return;
    applyHeroLogoSlot(target, item.logoUrl);
    const slot = target.querySelector('.hero-cast-slot');
    if (slot) slot.innerHTML = heroCastMarkup(item.cast);
  };
  if (Object.prototype.hasOwnProperty.call(item, 'logoUrl')) {
    apply(host);
    return;
  }
  if (item._brandingLoading) return;
  item._brandingLoading = true;
  try {
    const kind = mediaType === 'series' ? 'series' : 'movie';
    const data = await fetchJson(`/api/tv/tmdb/${kind}/${item.tmdbId}/branding`);
    item.cast = Array.isArray(data?.cast) ? data.cast.slice(0, 3) : [];
    item.logoUrl = typeof data?.logoUrl === 'string' && data.logoUrl.trim() ? data.logoUrl.trim() : null;
    if (typeof isStillCurrent === 'function' && !isStillCurrent()) return;
    // Prefetch calls pass host=null. Never paint that result onto whichever hero is currently on screen.
    if (!host?.isConnected) return;
    apply(host);
  } catch {
    item.cast = item.cast || [];
    item.logoUrl = null;
    if (typeof isStillCurrent === 'function' && !isStillCurrent()) return;
    if (host?.isConnected) apply(host);
  } finally {
    item._brandingLoading = false;
  }
}

function findTmdbCatalogItem(tmdbId, mediaType = 'movie') {
  const id = Number(tmdbId);
  if (!Number.isFinite(id) || id <= 0) return null;
  const wantSeries = mediaType === 'series';
  const pools = [
    ...(cachedCinema.rails || []).flatMap((rail) => rail.items || []),
    ...(cachedStreaming.rails || []).flatMap((rail) => rail.items || []),
    ...(cachedLatestTrailers || []),
  ];
  return (
    pools.find((item) => {
      if (Number(item?.tmdbId) !== id) return false;
      const itemSeries = item.mediaType === 'series' || item.type === 'series';
      return wantSeries ? itemSeries || item.mediaType !== 'movie' : !itemSeries || item.mediaType === 'movie';
    }) || null
  );
}

/** @deprecated use enrichHeroBranding */
function enrichHomeHeroCast(item, host) {
  return enrichHeroBranding(item, host, {
    isStillCurrent: () => homeHeroItems[homeHeroIndex] === item,
  });
}

function sortModeLabel(sort) {
  if (sort === 'recent') return 'Newest';
  if (sort === 'rating') return 'Top Rated';
  if (sort === 'year') return 'Year';
  return 'A–Z';
}

/** Hero plot max length — longer copy is clipped with an ellipsis. */
const HERO_OVERVIEW_MAX_CHARS = 305;

function truncateHeroOverview(text, maxChars = HERO_OVERVIEW_MAX_CHARS) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if (raw.length <= maxChars) return raw;
  const slice = raw.slice(0, Math.max(0, maxChars - 1)).trim();
  // Prefer breaking on a word boundary when the cut isn't tiny.
  const softened = slice.replace(/\s+\S*$/, '').trim();
  const base = softened.length >= Math.floor(maxChars * 0.6) ? softened : slice;
  return `${base}…`;
}

function renderHero(item, { showOverview = true, showPickForMe = false, libraryCount = '' } = {}) {
  if (!item) return '';
  const heroArtUrl = item.backdropUrl || null;
  const soundOn = isIntroSoundEnabled();
  const canPreviewClip =
    Boolean(heroArtUrl) && (item.type === 'movie' || item.type === 'series') && Number(item.id) > 0;
  const countOverlay = libraryCount
    ? `<div class="hero-library-count">${escapeHtml(libraryCount)}</div>`
    : '';
  const overviewText = truncateHeroOverview(item.overview || '') || 'No plot summary available yet.';
  return `
    <section class="hero ${heroArtUrl ? 'has-backdrop' : 'poster-only'}">
      ${
        heroArtUrl
          ? `<div class="hero-art" style="background-image:url('${escapeHtml(heroArtUrl)}')"></div>`
          : `<div class="hero-art hero-art-fallback"></div>
             <div class="hero-side-poster">${posterMarkup(item)}</div>`
      }
      ${
        canPreviewClip
          ? `<video
              class="hero-preview-video"
              data-hero-preview-url="/api/tv/hero-preview/${encodeURIComponent(item.type)}/${item.id}"
              muted
              playsinline
              webkit-playsinline
              preload="none"
              aria-hidden="true"
              disablepictureinpicture
              disableremoteplayback
            ></video>`
          : ''
      }
      ${countOverlay}
      <div class="hero-copy">
        ${heroBrandMarkup(item, displayTitle(item.title))}
        <div class="hero-cast-slot">${heroCastMarkup(item.cast)}</div>
        ${
          showOverview
            ? `<p class="hero-overview">${escapeHtml(overviewText)}</p>`
            : ''
        }
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" data-play-type="${escapeHtml(item.type)}" data-play-id="${item.id}" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
            ${escapeHtml(resumeLabel(item) || 'Play')}
          </button>
          ${
            canRestartFromStart(item)
              ? playFromStartButton(
                  `data-play-type="${escapeHtml(item.type)}" data-play-id="${item.id}" data-play-from-start="1"`,
                )
              : ''
          }
          ${
            item.type === 'movie' || item.type === 'series'
              ? `<button class="btn btn-secondary" type="button" data-trailer-type="${escapeHtml(item.type)}" data-trailer-id="${item.id}" data-trailer-title="${escapeHtml(displayTitle(item.title))}" tabindex="0">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/></svg>
                  Trailer
                </button>`
              : item.type === 'episode' && item.seriesId
                ? `<button class="btn btn-secondary" type="button" data-trailer-type="series" data-trailer-id="${item.seriesId}" data-trailer-title="${escapeHtml(displayTitle(item.seriesTitle || item.title))}" tabindex="0">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/></svg>
                  Trailer
                </button>`
                : ''
          }
          <button class="btn btn-secondary" type="button" data-info-type="${escapeHtml(
            item.type === 'episode' && item.seriesId ? 'series' : item.type,
          )}" data-info-id="${item.type === 'episode' && item.seriesId ? item.seriesId : item.id}" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>
            More Info
          </button>
          ${
            item.type === 'movie' || item.type === 'series'
              ? `<button class="btn btn-secondary" type="button" data-watchlist-type="${escapeHtml(item.type)}" data-watchlist-id="${item.id}" data-watchlist-on="${item.inWatchlist ? '1' : '0'}" tabindex="0" aria-pressed="${item.inWatchlist ? 'true' : 'false'}" aria-label="${item.inWatchlist ? 'Remove from My List' : 'Add to My List'}"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${item.inWatchlist ? 'M19 13H5v-2h14v2z' : 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z'}"/></svg><span>My List</span></button>`
              : ''
          }
          ${
            showPickForMe
              ? `<button class="btn btn-secondary btn-pick-for-me" type="button" data-pick-for-me="1" tabindex="0">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
                  Pick for Me
                </button>`
              : ''
          }
          ${heroMuteButtonHtml(soundOn)}
        </div>
      </div>
    </section>`;
}

function heroMuteButtonHtml(soundOn) {
  return `<button
    class="btn btn-secondary hero-mute"
    type="button"
    tabindex="0"
    aria-pressed="${soundOn ? 'true' : 'false'}"
    aria-label="${soundOn ? 'Mute sound' : 'Unmute sound'}"
    title="${soundOn ? 'Mute sound' : 'Unmute sound'}"
  >
    <svg class="icon-sound-on" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a3.5 3.5 0 0 0-1.5-2.9v5.8A3.5 3.5 0 0 0 15.5 12z"/></svg>
    <svg class="icon-sound-off" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm12.5 3l2.1-2.1 1.4 1.4L18 13.4l2 2-1.4 1.4-2.1-2.1-2.1 2.1-1.4-1.4 2.1-2 2.1-2.1-1.4-1.4z"/></svg>
  </button>`;
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function resumeLabel(item) {
  const pos = effectiveStartAt(item);
  if (pos <= 0) return '';
  return `Resume ${formatClock(pos)}`;
}

function canRestartFromStart(item) {
  return effectiveStartAt(item) > 0;
}

function playFromStartButton(attrs = '') {
  return `
    <button class="btn btn-secondary" type="button" ${attrs} tabindex="0">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 6h2v12H6V6zm3.5 6 8.5 6V6l-8.5 6z"/></svg>
      Play from start
    </button>`;
}

function landscapeCard(item, { continueWatching = false } = {}) {
  const title = displayTitle(item.title);
  const artUrl =
    item.type === 'episode'
      ? item.stillUrl || item.backdropUrl || item.posterUrl || ''
      : item.backdropUrl || item.posterUrl || '';
  const resume = resumeLabel(item);
  const isUpNext = String(item.subtitle || '').startsWith('Up Next');
  const meta =
    item.subtitle ||
    [item.year, item.runtimeMinutes ? `${item.runtimeMinutes} min` : null, resume || null]
      .filter(Boolean)
      .join(' · ');
  const duration =
    Number(item.durationSeconds) > 0
      ? Number(item.durationSeconds)
      : Number(item.runtimeMinutes) > 0
        ? Number(item.runtimeMinutes) * 60
        : 0;
  const pos = Number(item.resumePositionSeconds) || 0;
  const progressPct =
    !isUpNext && duration > 0 && pos > 0
      ? Math.max(2, Math.min(98, Math.round((pos / duration) * 100)))
      : 0;
  const card = `
    <button
      class="billboard ${item.watched ? 'is-watched' : ''}"
      type="button"
      data-open-type="${escapeHtml(item.type || 'movie')}"
      data-open-id="${item.id}"
      tabindex="0"
    >
      <div class="billboard-frame">
        ${
          artUrl
            ? `<img class="billboard-art" src="${escapeHtml(artUrl)}" alt="" loading="lazy" />`
            : `<div class="billboard-art billboard-art-fallback"></div>`
        }
        <div class="billboard-shade"></div>
        <span class="billboard-play" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
        </span>
        ${
          item.watched
            ? '<span class="billboard-watched" title="Watched" aria-label="Watched"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg></span>'
            : ''
        }
        ${resume && !isUpNext ? `<span class="billboard-resume">${escapeHtml(resume)}</span>` : ''}
        ${
          progressPct
            ? `<div class="billboard-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progressPct}"><div class="billboard-progress-fill" style="width:${progressPct}%"></div></div>`
            : ''
        }
      </div>
      <div class="billboard-copy">
        <div class="billboard-title">${escapeHtml(title)}</div>
        ${meta ? `<div class="billboard-meta">${escapeHtml(meta)}</div>` : ''}
      </div>
    </button>`;
  if (!continueWatching) return card;
  const mediaType = item.type === 'episode' ? 'episode' : 'movie';
  return `
    <div class="billboard-continue">
      ${card}
      <button
        class="billboard-remove"
        type="button"
        tabindex="0"
        data-continue-dismiss-type="${mediaType}"
        data-continue-dismiss-id="${item.id}"
        aria-label="Remove ${escapeHtml(title)} from Continue Watching"
      >Remove</button>
    </div>`;
}

function posterButton(item, { showNewBadge = false, layout = 'poster', continueWatching = false } = {}) {
  if (layout === 'landscape' || item.cardStyle === 'landscape') {
    return landscapeCard(item, { continueWatching });
  }

  const title = displayTitle(item.title);
  if (item.isWishlistReady) {
    const subtitle = item.subtitle || 'Ready to download';
    return `
      <button class="poster is-wishlist-ready" type="button" data-wishlist-ready-id="${escapeHtml(String(item.wishlistId || item.id))}" tabindex="0" title="Download ${escapeHtml(title)}">
        <div class="poster-frame">
          <span class="poster-download-badge is-ready">Ready</span>
          ${posterMarkup(item)}
        </div>
        <div class="poster-caption">
          <strong class="poster-caption-title">${escapeHtml(title)}</strong>
          <span>${escapeHtml(subtitle)}</span>
        </div>
      </button>`;
  }

  if (item.isWishlistWatching) {
    const subtitle = item.subtitle || 'Finding a release…';
    const mediaType = item.type === 'series' ? 'series' : 'movie';
    return `
      <button class="poster is-wishlist-watching" type="button"
        data-wishlist-watching-id="${escapeHtml(String(item.wishlistId || item.id))}"
        data-trailer-tmdb-type="${escapeHtml(mediaType)}"
        data-trailer-tmdb-id="${escapeHtml(String(item.tmdbId || ''))}"
        data-trailer-title="${escapeHtml(title)}"
        data-trailer-year="${escapeHtml(String(item.year || ''))}"
        data-trailer-poster="${escapeHtml(item.posterUrl || '')}"
        tabindex="0" title="Waiting for a download of ${escapeHtml(title)}">
        <div class="poster-frame">
          <span class="poster-download-badge is-watching">Finding…</span>
          ${posterMarkup(item)}
        </div>
        <div class="poster-caption">
          <strong class="poster-caption-title">${escapeHtml(title)}</strong>
          <span>${escapeHtml(subtitle)}</span>
        </div>
      </button>`;
  }

  if (item.isStreaming) {
    const yearLabel = item.year ? String(item.year) : '';
    const mediaType = item.mediaType === 'series' ? 'series' : 'movie';
    return `
      <button class="poster is-streaming" type="button"
        data-streaming-provider="${escapeHtml(item.providerKey || '')}"
        data-trailer-tmdb-type="${escapeHtml(mediaType)}"
        data-trailer-tmdb-id="${escapeHtml(String(item.tmdbId || ''))}"
        data-trailer-title="${escapeHtml(title)}"
        data-trailer-year="${escapeHtml(yearLabel)}"
        data-trailer-poster="${escapeHtml(item.posterUrl || '')}"
        data-trailer-overview="${escapeHtml(item.overview || '')}"
        tabindex="0" title="${escapeHtml(item.providerName || 'Streaming')} · ${escapeHtml(title)}">
        <div class="poster-frame">
          <span class="poster-streaming-badge">${escapeHtml(item.rank ? `#${item.rank}` : item.providerName || 'Stream')}</span>
          ${posterMarkup(item)}
        </div>
        <div class="poster-caption">
          <strong class="poster-caption-title">${escapeHtml(title)}</strong>
          ${yearLabel ? `<span>${escapeHtml(yearLabel)}</span>` : '<span>&nbsp;</span>'}
        </div>
      </button>`;
  }

  if (item.isCinema) {
    const yearLabel = item.year ? String(item.year) : '';
    const synopsis = truncateHeroOverview(item.overview || '', 92);
    const badge = item.railKey === 'soon' ? 'Soon' : '';
    return `
      <button class="poster is-cinema" type="button"
        data-trailer-tmdb-type="movie"
        data-trailer-tmdb-id="${escapeHtml(String(item.tmdbId || ''))}"
        data-trailer-title="${escapeHtml(title)}"
        data-trailer-year="${escapeHtml(yearLabel)}"
        data-trailer-poster="${escapeHtml(item.posterUrl || '')}"
        data-trailer-overview="${escapeHtml(item.overview || '')}"
        tabindex="0" title="${escapeHtml(item.railName || 'Cinema')} · ${escapeHtml(title)}">
        <div class="poster-frame">
          ${badge ? `<span class="poster-cinema-badge">${escapeHtml(badge)}</span>` : ''}
          ${posterMarkup(item)}
        </div>
        <div class="poster-caption">
          <strong class="poster-caption-title">${escapeHtml(title)}</strong>
          ${yearLabel ? `<span>${escapeHtml(yearLabel)}</span>` : '<span>&nbsp;</span>'}
          ${synopsis ? `<span class="poster-caption-overview">${escapeHtml(synopsis)}</span>` : ''}
        </div>
      </button>`;
  }

  const downloading = Boolean(item.isDownloading);
  const isStopped = downloading && item.status === 'stopped';
  const subtitle = downloading
    ? item.subtitle || (isStopped ? 'Stopped' : item.status === 'finalizing' ? 'Almost ready' : 'Downloading')
    : item.type === 'series'
      ? (item.year ? `Series · ${item.year}` : 'Series')
      : item.type === 'episode'
        ? item.subtitle ||
          `S${String(item.season).padStart(2, '0')}E${String(item.episode).padStart(2, '0')}`
        : [item.year, item.runtimeMinutes ? `${item.runtimeMinutes} min` : null].filter(Boolean).join(' · ');
  const resume = resumeLabel(item);
  const captionExtra = downloading
    ? subtitle
    : [subtitle, resume].filter(Boolean).join(' · ');
  const progressUnknown =
    Boolean(item.progressUnknown) || String(item.subtitle || '').includes('so far');
  const percent = Math.max(0, Math.min(100, Math.round(Number(item.progressPercent) || 0)));
  const badgeText = isStopped ? 'STOPPED' : item.status === 'finalizing' ? 'Almost ready' : 'Downloading';
  // Keep badges low-clutter: reserve corner highlight for standout NEW EPISODE, WATCHED, or active downloads.
  const showEpisodeBadge = !downloading && !item.watched && item.type === 'series' && Boolean(item.isNew);
  const showExplicitNew = !downloading && !item.watched && showNewBadge && Boolean(item.isNew) && item.type !== 'series';
  const badge = downloading
    ? `<span class="poster-download-badge ${isStopped ? 'is-stopped' : ''}">${badgeText}</span>`
    : item.watched
      ? `<span class="poster-watched-badge" title="Watched" aria-label="Watched"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7"/></svg></span>`
      : showEpisodeBadge
        ? `<span class="poster-new-badge">New episode</span>`
        : showExplicitNew
          ? `<span class="poster-new-badge">New</span>`
          : '';
  const progressLabel = isStopped
    ? progressUnknown
      ? 'STOPPED'
      : `STOPPED · ${percent}%`
    : progressUnknown
      ? 'Downloading…'
      : `${percent}%`;
  const progress = downloading
    ? `<div class="poster-download-bar${progressUnknown ? ' is-indeterminate' : ''}" role="progressbar" aria-valuemin="0" aria-valuemax="100" ${progressUnknown ? '' : `aria-valuenow="${percent}"`} aria-label="${isStopped ? 'Download stopped' : progressUnknown ? 'Download in progress' : `Download ${percent} percent`}">
         <div class="poster-download-bar-track">
           <div class="poster-download-bar-fill" style="width:${progressUnknown ? 35 : percent}%"></div>
         </div>
         <div class="poster-download-bar-label">${progressLabel}</div>
       </div>`
    : '';

  if (downloading) {
    return `
      <button class="poster is-downloading ${isStopped ? 'is-stopped' : ''}" type="button" data-download-id="${escapeHtml(String(item.id))}" tabindex="0" title="${isStopped ? 'STOPPED' : progressUnknown ? 'Downloading…' : `Downloading ${percent}%`}">
        <div class="poster-frame">
          ${badge}
          ${posterMarkup(item)}
          ${progress}
        </div>
                <div class="poster-caption">
                  <strong class="poster-caption-title">${escapeHtml(title)}</strong>
                  <span>${escapeHtml(captionExtra)}</span>
                </div>
              </button>`;
          }

          return `
            <button class="poster ${item.watched ? 'is-watched' : ''}" type="button" data-open-type="${escapeHtml(item.type)}" data-open-id="${item.id}" tabindex="0">
              <div class="poster-frame">
                ${badge}
                ${posterMarkup(item)}
              </div>
              <div class="poster-caption">
                <strong class="poster-caption-title">${escapeHtml(title)}</strong>
                <span>${escapeHtml(captionExtra)}</span>
              </div>
            </button>`;
}

function collectDecades(items) {
  const seen = new Set();
  for (const item of items || []) {
    if (item.isDownloading) continue;
    const y = Number(item.year);
    if (!Number.isFinite(y) || y <= 0) continue;
    if (y >= 2020) seen.add('2020s');
    else if (y >= 2010) seen.add('2010s');
    else if (y >= 2000) seen.add('2000s');
    else if (y >= 1990) seen.add('1990s');
    else if (y >= 1980) seen.add('1980s');
    else seen.add('classic');
  }
  const order = ['2020s', '2010s', '2000s', '1990s', '1980s', 'classic'];
  return order.filter((d) => seen.has(d));
}

function matchesCategoryDecade(year, decade) {
  if (!decade || decade === 'all') return true;
  const y = Number(year);
  if (!Number.isFinite(y) || y <= 0) return false;
  if (decade === 'classic') return y < 1980;
  const start = Number(String(decade).replace(/s$/i, ''));
  if (!Number.isFinite(start)) return true;
  return y >= start && y < start + 10;
}

function buildCategoryCountLabel({
  totalCount = null,
  unfilteredCount = null,
  unwatchedCount = null,
  showMovieFilters = false,
  watch = 'all',
} = {}) {
  if (typeof totalCount !== 'number' || totalCount <= 0) return '';
  if (showMovieFilters) {
    const noun = totalCount === 1 ? 'movie' : 'movies';
    const isSubset = typeof unfilteredCount === 'number' && unfilteredCount > totalCount;
    const baseText = isSubset
      ? `${totalCount.toLocaleString()} of ${unfilteredCount.toLocaleString()} movies`
      : `${totalCount.toLocaleString()} ${noun}`;
    const unwatchedPart =
      typeof unwatchedCount === 'number' && watch !== 'watched'
        ? ` · ${unwatchedCount.toLocaleString()} unwatched`
        : '';
    return `${baseText}${unwatchedPart}`;
  }
  return `${totalCount.toLocaleString()} ${totalCount === 1 ? 'title' : 'titles'}`;
}

function categoryBarMarkup(title, genres, selectedGenre = 'all', options = {}) {
  const {
    totalCount = null,
    unfilteredCount = null,
    unwatchedCount = null,
    sort = null,
    showSearchJump = false,
    showMovieFilters = false,
    hideCountChip = false,
    filters = {},
    decades = [],
  } = options;
  const watch = filters.watch || 'all';
  const decade = filters.decade || 'all';
  const maxRuntime = Number(filters.maxRuntime) || 0;
  const activeExtraFilters =
    (watch === 'watched' ? 1 : 0) +
    (decade !== 'all' ? 1 : 0) +
    (maxRuntime > 0 ? 1 : 0);

  const activeLabel = selectedGenre && selectedGenre !== 'all' ? selectedGenre : 'Genres';
  const hasGenres = genres.length > 0;
  const allOptions = [
    `<button class="genre-option${selectedGenre === 'all' ? ' is-active' : ''}" type="button" data-genre-value="all" tabindex="0">All Genres</button>`,
    ...genres.map(
      (genre) =>
        `<button class="genre-option${selectedGenre === genre ? ' is-active' : ''}" type="button" data-genre-value="${escapeHtml(genre)}" tabindex="0">${escapeHtml(genre)}</button>`,
    ),
  ].join('');

  const overlay = Boolean(options.overlay);
  const controlClass = overlay ? 'category-overlay-control' : 'category-pill';
  const selectClass = overlay ? 'category-overlay-control' : 'genre-select';

  const unwatchedQuickBtn = showMovieFilters
    ? `<button id="category-unwatched-toggle" class="${controlClass}${watch === 'unwatched' ? ' is-active' : ''}${overlay ? ' category-overlay-toggle' : ''}" type="button" aria-pressed="${watch === 'unwatched' ? 'true' : 'false'}" tabindex="0">${overlay ? '<span class="category-overlay-dot" aria-hidden="true"></span>' : ''}<span>Unwatched</span></button>`
    : '';

  const filterModalMarkup = showMovieFilters
    ? `<div class="genre-picker">
         <button
           id="category-filter-trigger"
           class="${selectClass}${activeExtraFilters > 0 || watch !== 'all' ? ' is-filtered' : ''}"
           type="button"
           aria-haspopup="dialog"
           aria-expanded="false"
           tabindex="0"
         >
           <span>${activeExtraFilters > 0 ? `Filters (${activeExtraFilters})` : 'Filters'}</span>
           <span class="genre-caret" aria-hidden="true">▾</span>
         </button>
         <div id="filter-menu" class="genre-menu-backdrop" role="dialog" aria-modal="true" aria-label="Filter movies" hidden>
           <div class="genre-menu-panel filter-menu-panel">
             <div class="genre-menu-head">
               <h2 class="genre-menu-title">Filter Movies</h2>
               <div class="filter-menu-head-actions">
                 <button id="filter-menu-reset" class="genre-menu-close" type="button" tabindex="0">Reset</button>
                 <button id="filter-menu-close" class="genre-menu-close" type="button" tabindex="0">Done</button>
               </div>
             </div>
             <div class="filter-menu-section">
               <div class="filter-menu-label">Watch Status</div>
               <div class="filter-menu-chips">
                 <button class="genre-option${watch === 'all' ? ' is-active' : ''}" type="button" data-filter-watch="all" tabindex="0">All</button>
                 <button class="genre-option${watch === 'unwatched' ? ' is-active' : ''}" type="button" data-filter-watch="unwatched" tabindex="0">Unwatched</button>
                 <button class="genre-option${watch === 'watched' ? ' is-active' : ''}" type="button" data-filter-watch="watched" tabindex="0">Watched</button>
               </div>
             </div>
             ${
               decades.length
                 ? `<div class="filter-menu-section">
                      <div class="filter-menu-label">Era</div>
                      <div class="filter-menu-chips">
                        <button class="genre-option${decade === 'all' ? ' is-active' : ''}" type="button" data-filter-decade="all" tabindex="0">Any Era</button>
                        ${decades
                          .map(
                            (d) =>
                              `<button class="genre-option${decade === d ? ' is-active' : ''}" type="button" data-filter-decade="${d}" tabindex="0">${d === 'classic' ? 'Pre-1980' : d}</button>`,
                          )
                          .join('')}
                      </div>
                    </div>`
                 : ''
             }
             <div class="filter-menu-section">
               <div class="filter-menu-label">Length</div>
               <div class="filter-menu-chips">
                 <button class="genre-option${maxRuntime === 0 ? ' is-active' : ''}" type="button" data-filter-runtime="0" tabindex="0">Any Length</button>
                 <button class="genre-option${maxRuntime === 100 ? ' is-active' : ''}" type="button" data-filter-runtime="100" tabindex="0">Under 100m</button>
                 <button class="genre-option${maxRuntime === 120 ? ' is-active' : ''}" type="button" data-filter-runtime="120" tabindex="0">Under 2h</button>
               </div>
             </div>
           </div>
         </div>
       </div>`
    : '';

  const contentSort = sort === 'random' ? 'alpha' : sort;
  const sortControls = sort
    ? `<div class="category-sort-group">
         <div class="genre-picker category-sort-picker">
           <button
             id="category-sort-trigger"
             class="${selectClass}${sort && sort !== 'random' ? ' is-filtered' : ''}"
             type="button"
             aria-haspopup="menu"
             aria-expanded="false"
             tabindex="0"
           >
             <span>Sort: ${escapeHtml(sortModeLabel(contentSort))}</span>
             <span class="genre-caret" aria-hidden="true">▾</span>
           </button>
           <div id="sort-menu" class="category-sort-menu" role="menu" aria-label="Sort movies" hidden>
             <button class="genre-option${contentSort === 'alpha' ? ' is-active' : ''}" type="button" role="menuitemradio" aria-checked="${contentSort === 'alpha' ? 'true' : 'false'}" data-sort="alpha" tabindex="0">A–Z</button>
             <button class="genre-option${contentSort === 'recent' ? ' is-active' : ''}" type="button" role="menuitemradio" aria-checked="${contentSort === 'recent' ? 'true' : 'false'}" data-sort="recent" tabindex="0">Newest</button>
             <button class="genre-option${contentSort === 'rating' ? ' is-active' : ''}" type="button" role="menuitemradio" aria-checked="${contentSort === 'rating' ? 'true' : 'false'}" data-sort="rating" tabindex="0">Top Rated</button>
             <button class="genre-option${contentSort === 'year' ? ' is-active' : ''}" type="button" role="menuitemradio" aria-checked="${contentSort === 'year' ? 'true' : 'false'}" data-sort="year" tabindex="0">Year</button>
           </div>
         </div>
         <button
           class="${controlClass} category-shuffle-btn${sort === 'random' ? ' is-active' : ''}"
           type="button"
           data-sort="random"
           title="Shuffle"
           aria-label="Shuffle"
           tabindex="0"
         >
           <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zm4.58-5.01L17.17 6.2l-2.88 2.88 1.41 1.41L18.6 7.6l2.04 2.04V4.16h-5.47zM14.5 14.5l-1.41 1.41 3.13 3.13L14.5 20.8H20v-5.5l-2.04 2.04-3.46-3.84zM5.41 18.59 4 20l5.17-5.17 1.41 1.41L5.41 18.59z"/></svg>
         </button>
       </div>`
    : '';

  const countLabel = buildCategoryCountLabel({
    totalCount,
    unfilteredCount,
    unwatchedCount,
    showMovieFilters,
    watch,
  });
  // When a hero is present the count sits in the overlay right cluster.
  const countChip =
    countLabel && !hideCountChip ? `<span class="category-count">${escapeHtml(countLabel)}</span>` : '';

  const searchJump = showSearchJump
    ? `<button id="category-search-jump" class="${controlClass} category-pill--search" type="button" tabindex="0">
         <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M20 20l-3.5-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
         <span>Search</span>
       </button>`
    : '';

  const genresControl = hasGenres
    ? `<div class="genre-picker">
        <button
          id="genre-filter"
          class="${selectClass}${selectedGenre !== 'all' ? ' is-filtered' : ''}"
          type="button"
          aria-haspopup="dialog"
          aria-expanded="false"
          tabindex="0"
        >
          <span>${escapeHtml(activeLabel === 'Genres' ? 'Genres' : activeLabel)}</span>
          <span class="genre-caret" aria-hidden="true">▾</span>
        </button>
        <div id="genre-menu" class="genre-menu-backdrop" role="dialog" aria-modal="true" aria-label="Filter by genre" hidden>
          <div class="genre-menu-panel">
            <div class="genre-menu-head">
              <h2 class="genre-menu-title">Filter by Genre</h2>
              <button id="genre-menu-close" class="genre-menu-close" type="button" tabindex="0">Close</button>
            </div>
            <div class="genre-menu-grid">${allOptions}</div>
          </div>
        </div>
      </div>`
    : '';

  if (overlay) {
    return `
      <div class="category-overlay-bar">
        <div class="category-overlay-left">
          <h1>${escapeHtml(title)}</h1>
          ${genresControl}
          ${unwatchedQuickBtn}
          ${filterModalMarkup}
          ${sortControls}
          ${searchJump}
        </div>
        <div class="category-overlay-right">
          ${countChip}
        </div>
      </div>`;
  }

  return `
    <div class="category-bar">
      <h1>${escapeHtml(title)}</h1>
      ${genresControl}
      ${unwatchedQuickBtn}
      ${filterModalMarkup}
      ${sortControls}
      ${searchJump}
      ${countChip}
    </div>`;
}

function isFilterMenuOpen() {
  const menu = document.getElementById('filter-menu');
  return Boolean(menu && !menu.hidden);
}

function closeFilterMenu({ restoreFocus = true } = {}) {
  const menu = document.getElementById('filter-menu');
  const trigger = document.getElementById('category-filter-trigger');
  if (menu) menu.hidden = true;
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  }
}

function bindFilterPicker(currentFilters, onChange) {
  const trigger = document.getElementById('category-filter-trigger');
  const menu = document.getElementById('filter-menu');
  const closeBtn = document.getElementById('filter-menu-close');
  const resetBtn = document.getElementById('filter-menu-reset');
  if (!trigger || !menu) return;

  let openedAt = 0;

  const openMenu = () => {
    openedAt = performance.now();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    window.setTimeout(() => {
      if (menu.hidden) return;
      const activeOpt = menu.querySelector('.genre-option.is-active') || menu.querySelector('.genre-option');
      activeOpt?.focus();
    }, 60);
  };

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!menu.hidden) {
      if (performance.now() - openedAt < 320) return;
      closeFilterMenu({ restoreFocus: true });
      return;
    }
    openMenu();
  });

  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (menu.hidden) {
        openMenu();
      } else if (performance.now() - openedAt >= 320) {
        closeFilterMenu({ restoreFocus: true });
      }
    }
  });

  closeBtn?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (performance.now() - openedAt < 280) return;
    closeFilterMenu({ restoreFocus: true });
  });

  resetBtn?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (performance.now() - openedAt < 280) return;
    closeFilterMenu({ restoreFocus: false });
    onChange({ watch: 'all', decade: 'all', maxRuntime: 0 });
  });

  menu.addEventListener('click', (event) => {
    if (performance.now() - openedAt < 280) return;
    if (event.target === menu) closeFilterMenu({ restoreFocus: true });
  });

  menu.querySelectorAll('[data-filter-watch]').forEach((opt) => {
    opt.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (performance.now() - openedAt < 280) return;
      closeFilterMenu({ restoreFocus: false });
      onChange({ ...currentFilters, watch: opt.dataset.filterWatch || 'all' });
    });
  });

  menu.querySelectorAll('[data-filter-decade]').forEach((opt) => {
    opt.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (performance.now() - openedAt < 280) return;
      closeFilterMenu({ restoreFocus: false });
      onChange({ ...currentFilters, decade: opt.dataset.filterDecade || 'all' });
    });
  });

  menu.querySelectorAll('[data-filter-runtime]').forEach((opt) => {
    opt.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (performance.now() - openedAt < 280) return;
      closeFilterMenu({ restoreFocus: false });
      onChange({ ...currentFilters, maxRuntime: Number(opt.dataset.filterRuntime) || 0 });
    });
  });
}

function isGenreMenuOpen() {
  const menu = document.getElementById('genre-menu');
  return Boolean(menu && !menu.hidden);
}

function closeGenreMenu({ restoreFocus = true } = {}) {
  const menu = document.getElementById('genre-menu');
  const trigger = document.getElementById('genre-filter');
  if (menu) menu.hidden = true;
  if (trigger) {
    trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) trigger.focus();
  }
}

function bindGenrePicker(onSelect) {
  const trigger = document.getElementById('genre-filter');
  const menu = document.getElementById('genre-menu');
  const closeBtn = document.getElementById('genre-menu-close');
  if (!trigger || !menu) return;

  let openedAt = 0;

  const openMenu = () => {
    openedAt = performance.now();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    // Defer focus until after the triggering click/Enter/DPAD_CENTER keyup finishes,
    // so Fire TV & keyboard Enter never bleed a second click onto the first option.
    window.setTimeout(() => {
      if (menu.hidden) return;
      const activeOpt = menu.querySelector('.genre-option.is-active') || menu.querySelector('.genre-option');
      activeOpt?.focus();
    }, 60);
  };

  trigger.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!menu.hidden) {
      if (performance.now() - openedAt < 320) return;
      closeGenreMenu({ restoreFocus: true });
      return;
    }
    openMenu();
  });

  // Prevent keydown Enter/Space on trigger from also triggering a second click after focus moves.
  trigger.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      if (menu.hidden) {
        openMenu();
      } else if (performance.now() - openedAt >= 320) {
        closeGenreMenu({ restoreFocus: true });
      }
    }
  });

  closeBtn?.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (performance.now() - openedAt < 280) return;
    closeGenreMenu({ restoreFocus: true });
  });

  menu.addEventListener('click', (event) => {
    if (performance.now() - openedAt < 280) return;
    if (event.target === menu) {
      closeGenreMenu({ restoreFocus: true });
    }
  });

  menu.querySelectorAll('.genre-option').forEach((opt) => {
    opt.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (performance.now() - openedAt < 280) return;
      const val = opt.dataset.genreValue || 'all';
      closeGenreMenu({ restoreFocus: false });
      onSelect(val);
    });
  });
}

function setActiveNav(name) {
  currentNav = name;
  document.querySelectorAll('.menu-item').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.nav === name);
  });
}

function tvHeaders(extra = {}) {
  const headers = { ...extra };
  if (activeProfile && activeProfile.id) {
    headers['X-Profile-Id'] = String(activeProfile.id);
  }
  return headers;
}

async function fetchJson(url, { cache = 'default' } = {}) {
  const response = await fetch(url, { headers: tvHeaders(), cache });
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  return response.json();
}

/** POST/DELETE helper that surfaces `{ error }` from JSON API responses. */
async function tvMutatingFetch(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: tvHeaders(options.headers || {}),
  });
  const text = await response.text().catch(() => '');
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) {
    throw new Error(
      (data && typeof data.error === 'string' && data.error) ||
        text ||
        `Request failed (${response.status})`,
    );
  }
  return data || {};
}

function isProfileGateOpen() {
  return Boolean(profileGate && !profileGate.classList.contains('hidden'));
}

function profileVisualHtml(profile) {
  const initial = String(profile?.name || '?').trim().charAt(0).toUpperCase() || '?';
  if (profile?.avatarUrl) {
    return `<img src="${escapeHtml(profile.avatarUrl)}" alt="${escapeHtml(profile.name)}" class="${profile.isPhotoAvatar ? 'is-photo' : ''}" />`;
  }
  return escapeHtml(initial);
}

function updateProfileNavButton() {
  if (!profileBtn) return;
  if (!activeProfile) {
    profileBtn.hidden = true;
    return;
  }
  const hasAvatar = Boolean(activeProfile.avatarUrl);
  if (profileBtnChip) {
    profileBtnChip.innerHTML = profileVisualHtml(activeProfile);
    profileBtnChip.style.background = activeProfile.color || '#e50914';
  }
  if (profileBtnName) {
    profileBtnName.textContent = activeProfile.name;
  }
  profileBtn.classList.toggle('is-avatar-only', hasAvatar);
  const profileLabel = `Switch profile (${activeProfile.name})`;
  profileBtn.setAttribute('data-tooltip', profileLabel);
  profileBtn.setAttribute('aria-label', profileLabel);
  profileBtn.removeAttribute('title');
  profileBtn.hidden = false;
}

async function loadProfiles() {
  const res = await fetch('/api/tv/profiles');
  if (!res.ok) throw new Error(`Could not load profiles (${res.status})`);
  const data = await res.json();
  profilesList = Array.isArray(data.items) ? data.items : [];
  return profilesList;
}

async function selectProfile(profile, { loadHome = true } = {}) {
  activeProfile = profile;
  profileSelectionPending = false;
  try {
    localStorage.setItem(PROFILE_PREF_KEY, String(profile.id));
  } catch {
    /* ignore storage restrictions */
  }
  updateProfileNavButton();
  closeProfileGate();
  appRoot?.classList.add('is-ready');
  // Notify server so native Fire TV ExoPlayer also reports watch progress under this profile.
  void fetch('/api/tv/profiles/active', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId: profile.id }),
  }).catch(() => {});

  if (loadHome) {
    await showHome();
  }
}

function closeProfileGate() {
  if (!profileGate) return;
  profileGate.classList.add('hidden');
  profileGate.setAttribute('aria-hidden', 'true');
  if (profileGateAddForm) profileGateAddForm.hidden = true;
  if (profileGateAddError) profileGateAddError.textContent = '';
}

function renderProfileGateTiles() {
  if (!profileGateGrid) return;
  const savedId = Number(activeProfile?.id || localStorage.getItem(PROFILE_PREF_KEY) || 0);
  const tiles = profilesList
    .map((p) => {
      const isCurrent = p.id === savedId;
      return `
        <button
          type="button"
          class="profile-tile ${isCurrent ? 'is-current' : ''}"
          data-profile-id="${p.id}"
          tabindex="0"
        >
          <span class="profile-tile-box" style="background:${escapeHtml(p.color || '#e50914')}">${profileVisualHtml(p)}</span>
          <span class="profile-tile-label">${escapeHtml(p.name)}</span>
        </button>
      `;
    })
    .join('');

  profileGateGrid.innerHTML =
    tiles +
    `
      <button type="button" class="profile-tile profile-tile-add" data-add-profile="true" tabindex="0">
        <span class="profile-tile-box">+</span>
        <span class="profile-tile-label">Add Profile</span>
      </button>
    `;

  profileGateGrid.querySelectorAll('[data-profile-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.profileId);
      const picked = profilesList.find((p) => p.id === id);
      if (picked) void selectProfile(picked, { loadHome: true });
    });
  });

  profileGateGrid.querySelector('[data-add-profile]')?.addEventListener('click', () => {
    if (profileGateAddForm) {
      profileGateAddForm.hidden = false;
      if (profileGateAddError) profileGateAddError.textContent = '';
      if (profileGateAddInput) {
        profileGateAddInput.value = '';
        profileGateAddInput.focus();
      }
    }
  });

  const preferred =
    profileGateGrid.querySelector(`.profile-tile[data-profile-id="${savedId}"]`) ||
    profileGateGrid.querySelector('.profile-tile');
  if (preferred) {
    window.setTimeout(() => preferred.focus(), 40);
  }
}

async function openProfileGate({ allowCancel = false, skipReload = false } = {}) {
  if (!profileGate) return;
  stopDownloadRefresh();
  profileGateAllowCancel = allowCancel;
  if (!skipReload) {
    try {
      await loadProfiles();
    } catch {
      /* keep cached list if offline */
    }
  }
  if (profileGateAddForm) profileGateAddForm.hidden = true;
  if (profileGateAddError) profileGateAddError.textContent = '';
  if (profileGateBack) profileGateBack.hidden = !allowCancel;
  profileGate.classList.remove('hidden');
  profileGate.setAttribute('aria-hidden', 'false');
  renderProfileGateTiles();
}

function openMediaDetails(type, id) {
  if (type === 'movie') {
    void showMovie(id).catch((error) => {
      console.error('See More movie failed', error);
    });
    return;
  }
  if (type === 'series') {
    void showSeries(id).catch((error) => {
      console.error('See More series failed', error);
    });
  }
}

/** Exposed for Fire TV native player → WebView "See More". */
window.__picseeSeeMore = (type, id) => {
  const kind = type === 'series' ? 'series' : 'movie';
  const mediaId = Number(id);
  if (!Number.isFinite(mediaId) || mediaId <= 0) return;
  openMediaDetails(kind, mediaId);
};

/**
 * Fire TV Back: dismiss overlays / leave detail before the native layer asks to exit.
 * Returns true when handled in-app (app must NOT quit).
 */
window.__picseeHandleBack = () => {
  const toast = holidayToastEl();
  if (toast && !toast.classList.contains('hidden') && !toast.hidden) {
    dismissHolidayToast();
    return true;
  }
  if (isHolidaysPopoverOpen()) {
    closeHolidaysPopover({ restoreFocus: true });
    return true;
  }
  if (typeof window.isPicSeeWeatherOpen === 'function' && window.isPicSeeWeatherOpen()) {
    window.closePicSeeWeather?.();
    return true;
  }
  if (isTrailerOpen()) {
    if (trailerIsFullscreen) {
      trailerIsFullscreen = false;
      syncTrailerControlLabels();
      trailerFullscreenToggle?.focus();
    } else {
      closeTrailer();
    }
    return true;
  }
  if (!playerShell.classList.contains('hidden')) {
    closePlayer();
    return true;
  }
  if (isPickForMeOpen()) {
    closePickForMeModal({ restoreFocus: true });
    return true;
  }
  if (isFilterMenuOpen()) {
    closeFilterMenu({ restoreFocus: true });
    return true;
  }
  if (isGenreMenuOpen()) {
    closeGenreMenu({ restoreFocus: true });
    return true;
  }
  if (isProfileGateOpen() && profileGateAllowCancel) {
    closeProfileGate();
    return true;
  }
  if (screen?.querySelector('.detail')) {
    const backBtn = document.getElementById('detail-back');
    if (backBtn) {
      backBtn.click();
      return true;
    }
    void showHome();
    return true;
  }
  if (currentNav && currentNav !== 'home') {
    void showHome();
    return true;
  }
  return false;
};

async function startReadyWishlistDownload(wishlistId, button) {
  const id = Number(wishlistId);
  if (!Number.isFinite(id) || id <= 0) return;
  if (button) {
    button.disabled = true;
    const caption = button.querySelector('.poster-caption span');
    if (caption) caption.textContent = 'Starting download…';
  }
  try {
    await tvMutatingFetch(`/api/tv/download-wishlist/${id}/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    if (currentNav === 'home') {
      await showHome();
    } else {
      const next = await fetchJson('/api/tv/downloads');
      updateNavDownloadAlert(next.items || []);
    }
  } catch (error) {
    if (button) {
      const caption = button.querySelector('.poster-caption span');
      if (caption) {
        caption.textContent = error instanceof Error ? error.message : 'Download failed';
      }
      window.setTimeout(() => {
        button.disabled = false;
        if (caption) caption.textContent = 'Ready to download';
      }, 2200);
    }
  }
}

function bindPosterClicks(root) {
  if (!root) return;
  root.querySelectorAll('[data-open-type]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const type = button.dataset.openType;
      const id = Number(button.dataset.openId);
      if (!type || !Number.isFinite(id) || id <= 0) return;
      // Movies & episodes: play immediately. Series still opens the detail page.
      if (type === 'movie') {
        void playMovie(id).catch((error) => {
          console.error('Play movie failed', error);
        });
        return;
      }
      if (type === 'series') {
        void showSeries(id).catch((error) => {
          console.error('Open series failed', error);
        });
        return;
      }
      if (type === 'episode') {
        void resumeEpisode(id).catch((error) => {
          console.error('Play episode failed', error);
        });
      }
    });
  });

  root.querySelectorAll('[data-download-id]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', () => {
      button.classList.add('is-nudge');
      window.setTimeout(() => button.classList.remove('is-nudge'), 450);
    });
  });

  root.querySelectorAll('[data-wishlist-ready-id]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void startReadyWishlistDownload(button.dataset.wishlistReadyId, button);
    });
  });

  root.querySelectorAll('[data-trailer-tmdb-id]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      // Streaming posters: open the Fire Stick app when available; otherwise trailer.
      const providerKey = button.dataset.streamingProvider || '';
      if (providerKey && button.classList.contains('is-streaming')) {
        const title = button.dataset.trailerTitle || '';
        const tmdbId = Number(button.dataset.trailerTmdbId) || null;
        const year = Number(button.dataset.trailerYear) || null;
        void (async () => {
          const opened = await launchStreamingApp(providerKey, title, { tmdbId, year });
          if (opened) return;
          if (isFireTvClient()) {
            showToast('Update the PicSee Fire TV app to open streaming apps');
            return;
          }
          void playTrailerForTmdbCard(button);
        })();
        return;
      }
      void playTrailerForTmdbCard(button);
    });
  });
}

function bindContinueWatchingRemove(root) {
  root?.querySelectorAll('[data-continue-dismiss-id]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      void dismissContinueWatchingCard(button);
    });
  });
}

async function dismissContinueWatchingCard(button) {
  if (!(button instanceof HTMLElement) || button.disabled) return;
  const mediaType = button.dataset.continueDismissType === 'episode' ? 'episode' : 'movie';
  const mediaId = Number(button.dataset.continueDismissId);
  if (!Number.isFinite(mediaId) || mediaId <= 0) return;

  const wrap = button.closest('.billboard-continue');
  const rail = button.closest('.rail');
  const wraps = rail ? [...rail.querySelectorAll('.billboard-continue')] : [];
  const idx = wrap ? wraps.indexOf(wrap) : -1;
  const focusId =
    wraps[idx + 1]?.querySelector('.billboard')?.dataset.openId ||
    wraps[idx - 1]?.querySelector('.billboard')?.dataset.openId ||
    '';

  button.disabled = true;
  try {
    await tvMutatingFetch('/api/tv/continue-watching/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaType, mediaId }),
    });
    await showHome();
    const next =
      (focusId &&
        screen.querySelector(`.row .billboard[data-open-id="${CSS.escape(String(focusId))}"]`)) ||
      screen.querySelector('.row-next-watch .billboard') ||
      screen.querySelector('.home-hero-slide-host .btn-primary');
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
    showToast('Removed from Continue Watching');
  } catch (error) {
    button.disabled = false;
    showToast(error instanceof Error ? error.message : 'Could not remove');
  }
}

let downloadRefreshTimer = null;

function stopDownloadRefresh() {
  if (downloadRefreshTimer) {
    window.clearInterval(downloadRefreshTimer);
    downloadRefreshTimer = null;
  }
}

function startDownloadRefresh(refreshFn) {
  stopDownloadRefresh();
  // Rare refresh only — live download progress must not hammer the server on Fire TV.
  downloadRefreshTimer = window.setInterval(() => {
    if (document.hidden) return;
    void refreshFn();
  }, 60000);
}

let activeHeroPreviewCleanup = null;

function teardownHeroPreview() {
  try {
    activeHeroPreviewCleanup?.();
  } catch {
    /* ignore */
  }
  activeHeroPreviewCleanup = null;
  teardownTrailerHeroBillboard();
}

/**
 * Play the 5-second hero preview clip first (once ready), then crossfade
 * smoothly back to the gently panning backdrop photo underneath.
 * Audio follows the remembered speaker preference (hero mute button).
 */
function initHeroPreview(root) {
  teardownHeroPreview();
  if (!root || prefersReducedMotion()) return;

  const video = root.querySelector('.hero-preview-video');
  const art = root.querySelector('.hero-art');
  const previewUrl = video?.dataset?.heroPreviewUrl;
  if (!video || !previewUrl) return;

  let disposed = false;
  let started = false;
  let finished = false;
  let playAttempts = 0;
  let stopTimer = null;
  let releaseTimer = null;
  let retryTimer = null;
  let playRetryTimer = null;
  const abortCtrl = new AbortController();
  const MAX_READY_ATTEMPTS = 20;
  const MAX_PLAY_ATTEMPTS = 6;

  const ensureBackdropPanRunning = () => {
    if (art) {
      art.style.animationPlayState = 'running';
    }
  };

  const releaseVideo = () => {
    try {
      video.pause();
      video.removeAttribute('src');
      video.removeAttribute('autoplay');
      video.load();
    } catch {
      /* ignore */
    }
  };

  const fadeBackToBackdrop = ({ immediate = false } = {}) => {
    if (finished) return;
    finished = true;
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
    if (playRetryTimer) {
      clearTimeout(playRetryTimer);
      playRetryTimer = null;
    }
    video.classList.remove('is-visible');
    ensureBackdropPanRunning();
    if (immediate) {
      releaseVideo();
    } else {
      releaseTimer = window.setTimeout(releaseVideo, 650);
    }
  };

  const onVisibilityChange = () => {
    if (document.hidden) {
      fadeBackToBackdrop({ immediate: true });
    }
  };

  const applyMuteFromPref = () => {
    const wantSound = isIntroSoundEnabled();
    video.muted = !wantSound;
    video.defaultMuted = !wantSound;
    if (wantSound) video.removeAttribute('muted');
    else video.setAttribute('muted', '');
  };

  const markPlaying = () => {
    if (disposed || finished || !video.isConnected) {
      releaseVideo();
      return;
    }
    video.classList.add('is-visible');
    applyMuteFromPref();
    if (!stopTimer) {
      stopTimer = window.setTimeout(() => fadeBackToBackdrop(), 5000);
    }
  };

  const tryPlay = () => {
    if (disposed || started || finished || document.hidden || !video.isConnected) return;
    if (video.readyState < 2) return;

    started = true;
    // Start muted so autoplay policies allow playback, then unmute if preferred.
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.autoplay = true;
    try {
      video.currentTime = 0;
    } catch {
      /* ignore seek errors before metadata */
    }

    const playPromise = video.play();
    if (playPromise && typeof playPromise.then === 'function') {
      playPromise
        .then(() => {
          markPlaying();
          if (isIntroSoundEnabled()) {
            video.muted = false;
            video.removeAttribute('muted');
            const unmutePlay = video.play();
            if (unmutePlay && typeof unmutePlay.catch === 'function') {
              unmutePlay.catch(() => {
                // Stay muted until the next user gesture if the browser blocks audio.
                video.muted = true;
              });
            }
          }
        })
        .catch(() => {
          started = false;
          playAttempts += 1;
          if (disposed || finished) return;
          if (playAttempts >= MAX_PLAY_ATTEMPTS) {
            fadeBackToBackdrop({ immediate: true });
            return;
          }
          // Autoplay can be blocked until a later remote/keyboard gesture on TV WebViews.
          playRetryTimer = window.setTimeout(() => tryPlay(), 700 * playAttempts);
        });
    } else {
      markPlaying();
    }
  };

  const onReadyToPlay = () => tryPlay();
  const onEnded = () => fadeBackToBackdrop();
  const onError = () => fadeBackToBackdrop({ immediate: true });
  const onUserGesture = () => {
    if (disposed || finished) return;
    if (!started) {
      tryPlay();
      return;
    }
    // Unmute a playing clip after the first gesture when sound is enabled.
    if (isIntroSoundEnabled() && video.muted && !video.paused) {
      video.muted = false;
      video.removeAttribute('muted');
    }
  };

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    abortCtrl.abort();
    if (stopTimer) clearTimeout(stopTimer);
    if (releaseTimer) clearTimeout(releaseTimer);
    if (retryTimer) clearTimeout(retryTimer);
    if (playRetryTimer) clearTimeout(playRetryTimer);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('keydown', onUserGesture, true);
    document.removeEventListener('pointerdown', onUserGesture, true);
    video.removeEventListener('loadeddata', onReadyToPlay);
    video.removeEventListener('canplay', onReadyToPlay);
    video.removeEventListener('ended', onEnded);
    video.removeEventListener('error', onError);
    video.classList.remove('is-visible');
    releaseVideo();
    ensureBackdropPanRunning();
  };

  activeHeroPreviewCleanup = cleanup;
  document.addEventListener('visibilitychange', onVisibilityChange);
  document.addEventListener('keydown', onUserGesture, true);
  document.addEventListener('pointerdown', onUserGesture, true);
  video.addEventListener('loadeddata', onReadyToPlay);
  video.addEventListener('canplay', onReadyToPlay);
  video.addEventListener('ended', onEnded, { once: true });
  video.addEventListener('error', onError, { once: true });

  const startLoadingWhenReady = async (attempt = 0) => {
    if (disposed || finished || document.hidden || !video.isConnected) return;
    try {
      const res = await fetch(`${previewUrl}?check=1`, { signal: abortCtrl.signal });
      if (!res.ok || disposed) return;
      const info = await res.json();
      if (disposed || finished || document.hidden || !video.isConnected) return;
      if (info.ready) {
        // Begin muted for autoplay; applyMuteFromPref / tryPlay will unmute when allowed.
        video.muted = true;
        video.defaultMuted = true;
        video.playsInline = true;
        video.autoplay = true;
        video.setAttribute('muted', '');
        video.setAttribute('autoplay', '');
        video.setAttribute('playsinline', '');
        video.src = previewUrl;
        video.load();
        // Some WebViews fire ready events before listeners settle; nudge playback.
        if (video.readyState >= 2) tryPlay();
        return;
      }
      if (info.status === 'generating' && attempt < MAX_READY_ATTEMPTS) {
        retryTimer = window.setTimeout(() => {
          void startLoadingWhenReady(attempt + 1);
        }, 2000);
      }
    } catch {
      /* never block hero UI if preview check fails or is aborted */
    }
  };

  void startLoadingWhenReady(0);
}

function bindHeroActions(root) {
  initHeroPreview(root);
  bindWatchlistButtons(root);

  root.querySelectorAll('.hero-mute').forEach((button) => {
    button.addEventListener('click', () => {
      setIntroSoundEnabled(!isIntroSoundEnabled());
    });
  });

  root.querySelectorAll('[data-play-type]').forEach((button) => {
    button.addEventListener('click', () => {
      const type = button.dataset.playType;
      const id = Number(button.dataset.playId);
      const fromStart = button.dataset.playFromStart === '1';
      if (type === 'movie') void playMovie(id, null, { fromStart });
      if (type === 'series') void playSeries(id, { fromStart });
      if (type === 'episode') void resumeEpisode(id);
    });
  });

  root.querySelectorAll('[data-trailer-type]').forEach((button) => {
    button.addEventListener('click', () => {
      const kind = button.dataset.trailerType === 'series' ? 'series' : 'movie';
      const id = Number(button.dataset.trailerId);
      const title = button.dataset.trailerTitle || 'Trailer';
      void playTrailerForMedia(kind, id, title, button);
    });
  });

  root.querySelectorAll('[data-pick-for-me]').forEach((button) => {
    button.addEventListener('click', () => {
      void openPickForMeModal({ triggerEl: button });
    });
  });

  // More Info always opens the detail page; it must never share the poster `data-open-*`
  // attributes, because bindPosterClicks plays movies straight away.
  root.querySelectorAll('[data-info-type]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const type = button.dataset.infoType;
      const id = Number(button.dataset.infoId);
      if (!type || !Number.isFinite(id) || id <= 0) return;
      openMediaDetails(type, id);
    });
  });

  bindPosterClicks(root);
  syncSoundToggle();
}

const pickForMeState = {
  mood: 'any',
  lastIds: [],
  triggerEl: null,
};

function isPickForMeOpen() {
  const modal = document.getElementById('pick-for-me-modal');
  return Boolean(modal && !modal.hidden);
}

function closePickForMeModal({ restoreFocus = true } = {}) {
  const modal = document.getElementById('pick-for-me-modal');
  if (modal) modal.hidden = true;
  if (restoreFocus && pickForMeState.triggerEl && document.contains(pickForMeState.triggerEl)) {
    pickForMeState.triggerEl.focus();
  }
}

async function loadPickForMeCards(modal) {
  const grid = modal.querySelector('#pick-for-me-grid');
  const sub = modal.querySelector('#pick-for-me-sub');
  if (!grid) return;

  grid.innerHTML = `<div class="pick-loading">Picking tonight's movies…</div>`;

  const params = new URLSearchParams({ count: '3' });
  if (pickForMeState.mood === 'short') params.set('maxRuntime', '100');
  if (pickForMeState.mood === 'top') params.set('minRating', '7');
  if (pickForMeState.lastIds.length) params.set('exclude', pickForMeState.lastIds.join(','));

  try {
    const data = await fetchJson(`/api/tv/pick-for-me?${params.toString()}`);
    const items = data.items || [];
    pickForMeState.lastIds = items.map((i) => i.id);

    if (sub) {
      const poolText = data.usedFallback
        ? `Showing picks from your ${Number(data.totalMovies || 0).toLocaleString()} movies`
        : `${Number(data.unwatchedTotal || 0).toLocaleString()} unwatched of ${Number(data.totalMovies || 0).toLocaleString()} movies`;
      sub.textContent = poolText;
    }

    if (!items.length) {
      grid.innerHTML = `<div class="pick-empty">No movies match this filter yet — try Any Unwatched.</div>`;
      return;
    }

    grid.innerHTML = items
      .map((item) => {
        const title = displayTitle(item.title);
        const art = item.backdropUrl || item.posterUrl || '';
        const meta = [
          item.year,
          item.runtimeMinutes ? `${item.runtimeMinutes} min` : null,
          item.rating ? `★ ${Number(item.rating).toFixed(1)}` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        const genreTag =
          String(item.genres || '')
            .split(',')
            .map((g) => g.trim())
            .find(Boolean) || '';
        const overview = item.overview
          ? item.overview.length > 135
            ? `${item.overview.slice(0, 132).trim()}…`
            : item.overview
          : '';
        return `
          <article class="pick-card">
            <div class="pick-card-art">
              ${
                art
                  ? `<img src="${escapeHtml(art)}" alt="" />`
                  : `<div class="pick-card-art-fallback"></div>`
              }
              <div class="pick-card-shade"></div>
              ${genreTag ? `<span class="pick-card-genre">${escapeHtml(genreTag)}</span>` : ''}
            </div>
            <div class="pick-card-body">
              <h3 class="pick-card-title">${escapeHtml(title)}</h3>
              ${meta ? `<div class="pick-card-meta">${escapeHtml(meta)}</div>` : ''}
              ${overview ? `<p class="pick-card-overview">${escapeHtml(overview)}</p>` : ''}
              <div class="pick-card-actions">
                <button class="btn btn-primary pick-play-btn" type="button" data-pick-play="${item.id}" tabindex="0">
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                  Play
                </button>
                <button class="btn btn-secondary pick-detail-btn" type="button" data-pick-detail="${item.id}" tabindex="0">
                  Details
                </button>
              </div>
            </div>
          </article>`;
      })
      .join('');

    grid.querySelectorAll('[data-pick-play]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.pickPlay);
        closePickForMeModal({ restoreFocus: false });
        void playMovie(id);
      });
    });

    grid.querySelectorAll('[data-pick-detail]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = Number(btn.dataset.pickDetail);
        closePickForMeModal({ restoreFocus: false });
        void showMovie(id);
      });
    });

    const firstPlay = grid.querySelector('.pick-play-btn');
    if (firstPlay) firstPlay.focus({ preventScroll: true });
  } catch (error) {
    grid.innerHTML = `<div class="pick-empty">Could not load picks: ${escapeHtml(error.message)}</div>`;
  }
}

async function openPickForMeModal({ triggerEl = null } = {}) {
  pickForMeState.triggerEl = triggerEl || document.activeElement;
  let modal = document.getElementById('pick-for-me-modal');
  if (!modal) {
    modal = document.createElement('div');
    modal.id = 'pick-for-me-modal';
    modal.className = 'pick-modal-backdrop';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Pick for Me');
    modal.innerHTML = `
      <div class="pick-modal-panel">
        <div class="pick-modal-head">
          <div>
            <h2 class="pick-modal-title">Tonight's Picks</h2>
            <p class="pick-modal-sub" id="pick-for-me-sub">Random unwatched picks from your library</p>
          </div>
          <div class="pick-modal-controls">
            <div class="pick-mood-pills" role="group" aria-label="Pick mood">
              <button class="category-pill is-active" type="button" data-pick-mood="any" tabindex="0">Any Unwatched</button>
              <button class="category-pill" type="button" data-pick-mood="short" tabindex="0">Under 100m</button>
              <button class="category-pill" type="button" data-pick-mood="top" tabindex="0">Top Rated</button>
            </div>
            <button id="pick-for-me-shuffle" class="btn btn-secondary pick-shuffle-btn" type="button" tabindex="0">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z"/></svg>
              Shuffle Again
            </button>
            <button id="pick-for-me-close" class="genre-menu-close" type="button" tabindex="0">Close</button>
          </div>
        </div>
        <div class="pick-modal-grid" id="pick-for-me-grid"></div>
      </div>`;
    document.body.appendChild(modal);

    modal.addEventListener('click', (event) => {
      if (event.target === modal) closePickForMeModal({ restoreFocus: true });
    });
    modal.querySelector('#pick-for-me-close')?.addEventListener('click', () => {
      closePickForMeModal({ restoreFocus: true });
    });
    modal.querySelector('#pick-for-me-shuffle')?.addEventListener('click', () => {
      void loadPickForMeCards(modal);
    });
    modal.querySelectorAll('[data-pick-mood]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mood = btn.dataset.pickMood || 'any';
        if (mood === pickForMeState.mood) return;
        pickForMeState.mood = mood;
        pickForMeState.lastIds = [];
        modal.querySelectorAll('[data-pick-mood]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.pickMood === mood);
        });
        void loadPickForMeCards(modal);
      });
    });
  }

  modal.hidden = false;
  await loadPickForMeCards(modal);
}

function pickFeaturedItem(items) {
  const ready = items.filter((item) => !item.isDownloading);
  return ready.find((item) => item.backdropUrl) || ready[0] || null;
}

let categoryScrollObserver = null;

function sortCategoryItems(items, sort = 'alpha') {
  const downloading = items.filter((item) => item.isDownloading);
  const rest = items.filter((item) => !item.isDownloading);
  if (sort === 'recent') {
    rest.sort((a, b) => {
      const aTime = Date.parse(String(a.dateAdded || '').replace(' ', 'T') + 'Z') || 0;
      const bTime = Date.parse(String(b.dateAdded || '').replace(' ', 'T') + 'Z') || 0;
      return bTime - aTime || displayTitle(a.title).localeCompare(displayTitle(b.title));
    });
  } else if (sort === 'rating') {
    rest.sort(
      (a, b) =>
        (Number(b.rating) || 0) - (Number(a.rating) || 0) ||
        displayTitle(a.title).localeCompare(displayTitle(b.title)),
    );
  } else if (sort === 'year') {
    rest.sort(
      (a, b) =>
        (Number(b.year) || 0) - (Number(a.year) || 0) ||
        displayTitle(a.title).localeCompare(displayTitle(b.title)),
    );
  } else if (sort === 'random') {
    for (let i = rest.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
  } else {
    rest.sort((a, b) =>
      displayTitle(a.title).replace(/^(The|A|An)\s+/i, '').localeCompare(
        displayTitle(b.title).replace(/^(The|A|An)\s+/i, ''),
      ),
    );
  }
  return [...downloading, ...rest];
}

function applyCategoryFilters(items, filters = {}) {
  const watch = filters.watch || 'all';
  const decade = filters.decade || 'all';
  const maxRuntime = Number(filters.maxRuntime) || 0;
  return items.filter((item) => {
    if (item.isDownloading) return true;
    if (watch === 'unwatched' && item.watched) return false;
    if (watch === 'watched' && !item.watched) return false;
    if (decade !== 'all' && !matchesCategoryDecade(item.year, decade)) return false;
    if (maxRuntime > 0 && (!item.runtimeMinutes || Number(item.runtimeMinutes) > maxRuntime)) {
      return false;
    }
    return true;
  });
}

function renderCategoryPage({
  nav,
  title,
  items,
  selectedGenre = 'all',
  sort = null,
  filters = { watch: 'all', decade: 'all', maxRuntime: 0 },
  emptyText,
}) {
  if (categoryScrollObserver) {
    categoryScrollObserver.disconnect();
    categoryScrollObserver = null;
  }
  const isMovies = nav === 'movies';
  const genres = collectGenres(items);
  const decades = isMovies ? collectDecades(items) : [];
  const sorted = sort ? sortCategoryItems(items, sort) : items;
  const genreFiltered = filterByGenre(sorted, selectedGenre);
  const filtered = isMovies ? applyCategoryFilters(genreFiltered, filters) : genreFiltered;

  const readyAll = items.filter((item) => !item.isDownloading);
  const readyFiltered = filtered.filter((item) => !item.isDownloading);
  const unwatchedFilteredCount = readyFiltered.filter((item) => !item.watched).length;

  const featured = pickFeaturedItem(filtered);
  const gridItems = filtered.filter((item) => !(featured && item.type === featured.type && item.id === featured.id));
  // Movies page: Recently Added only on the default view (no genre / filters / sort).
  const moviesBrowseActive =
    isMovies &&
    (selectedGenre !== 'all' ||
      Boolean(sort) ||
      (filters.watch && filters.watch !== 'all') ||
      (filters.decade && filters.decade !== 'all') ||
      Number(filters.maxRuntime) > 0);
  const recentRailItems =
    isMovies && !moviesBrowseActive
      ? [...readyAll]
          .sort((a, b) => {
            const aTime = Date.parse(String(a.dateAdded || '').replace(' ', 'T') + 'Z') || 0;
            const bTime = Date.parse(String(b.dateAdded || '').replace(' ', 'T') + 'Z') || 0;
            return bTime - aTime || displayTitle(a.title).localeCompare(displayTitle(b.title));
          })
          .slice(0, 16)
      : [];
  const libraryCount = buildCategoryCountLabel({
    totalCount: readyFiltered.length,
    unfilteredCount: readyAll.length,
    unwatchedCount: unwatchedFilteredCount,
    showMovieFilters: isMovies,
    watch: filters.watch || 'all',
  });

  const CHUNK_SIZE = 72;
  let renderedCount = Math.min(CHUNK_SIZE, gridItems.length);
  const useOverlayHero = Boolean(featured) && (nav === 'movies' || nav === 'series');
  const categoryBar = categoryBarMarkup(title, genres, selectedGenre, {
    totalCount: readyFiltered.length,
    unfilteredCount: readyAll.length,
    unwatchedCount: unwatchedFilteredCount,
    sort,
    showSearchJump: nav === 'movies' || nav === 'series',
    showMovieFilters: isMovies,
    hideCountChip: useOverlayHero,
    overlay: useOverlayHero,
    filters,
    decades,
  });
  const heroBlock = featured
    ? useOverlayHero
      ? `<div class="category-hero-stage">
           ${categoryBar}
           ${renderHero(featured)}
         </div>`
      : `${categoryBar}${renderHero(featured, { libraryCount })}`
    : categoryBar;
  const recentRailHtml =
    isMovies && recentRailItems.length
      ? `<section class="row row-recent-movies">
           <div class="row-heading">
             <h2 class="row-title">Recently Added Movies</h2>
             <span class="row-pill row-pill-soft">New</span>
           </div>
           <div class="rail rail-emphasis">
             ${recentRailItems.map((item) => posterButton(item, { showNewBadge: true })).join('')}
           </div>
         </section>`
      : '';

  screen.innerHTML = `
    ${heroBlock}
    ${recentRailHtml}
    <div class="grid" id="category-grid">
      ${
        renderedCount > 0
          ? gridItems.slice(0, renderedCount).map((item) => posterButton(item)).join('')
          : filtered.length
            ? ''
            : `<div class="empty">${escapeHtml(
                selectedGenre !== 'all' ||
                  filters.watch !== 'all' ||
                  filters.decade !== 'all' ||
                  Number(filters.maxRuntime) > 0
                  ? 'No movies match your current filters.'
                  : emptyText,
              )}</div>`
      }
    </div>
    <div id="category-load-more-wrap" class="category-load-more" ${renderedCount < gridItems.length ? '' : 'hidden'}>
      <button id="category-load-more-btn" class="btn btn-secondary" type="button" tabindex="0">
        Show more (${renderedCount.toLocaleString()} of ${gridItems.length.toLocaleString()})
      </button>
    </div>`;

  const gridEl = document.getElementById('category-grid');
  const loadWrap = document.getElementById('category-load-more-wrap');
  const loadBtn = document.getElementById('category-load-more-btn');

  const appendNextChunk = () => {
    if (!gridEl || renderedCount >= gridItems.length) return;
    const nextEnd = Math.min(gridItems.length, renderedCount + CHUNK_SIZE);
    const slice = gridItems.slice(renderedCount, nextEnd);
    gridEl.insertAdjacentHTML('beforeend', slice.map((item) => posterButton(item)).join(''));
    bindPosterClicks(gridEl);
    renderedCount = nextEnd;
    if (loadBtn) {
      loadBtn.textContent = `Show more (${renderedCount.toLocaleString()} of ${gridItems.length.toLocaleString()})`;
    }
    if (renderedCount >= gridItems.length) {
      if (loadWrap) loadWrap.hidden = true;
      if (categoryScrollObserver) {
        categoryScrollObserver.disconnect();
        categoryScrollObserver = null;
      }
    }
  };

  loadBtn?.addEventListener('click', appendNextChunk);
  if (loadWrap && renderedCount < gridItems.length && 'IntersectionObserver' in window) {
    categoryScrollObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) appendNextChunk();
      },
      { rootMargin: '420px 0px' },
    );
    categoryScrollObserver.observe(loadWrap);
  }

  bindHeroActions(screen);
  if (featured) {
    const heroHost = screen.querySelector('.category-hero-stage') || screen;
    void enrichHeroBranding(featured, heroHost, {
      isStillCurrent: () =>
        Boolean(screen.querySelector('.category-hero-stage .hero, .hero')) &&
        screen.contains(heroHost),
    });
  }
  bindGenrePicker((selected) => {
    renderCategoryPage({
      nav,
      title,
      items,
      selectedGenre: selected,
      sort,
      filters,
      emptyText,
    });
  });

  if (isMovies) {
    document.getElementById('category-unwatched-toggle')?.addEventListener('click', () => {
      const nextWatch = filters.watch === 'unwatched' ? 'all' : 'unwatched';
      renderCategoryPage({
        nav,
        title,
        items,
        selectedGenre,
        sort,
        filters: { ...filters, watch: nextWatch },
        emptyText,
      });
    });

    bindFilterPicker(filters, (nextFilters) => {
      renderCategoryPage({
        nav,
        title,
        items,
        selectedGenre,
        sort,
        filters: nextFilters,
        emptyText,
      });
    });
  }

  const applySort = (nextSort) => {
    if (nextSort === sort && nextSort !== 'random') return;
    renderCategoryPage({
      nav,
      title,
      items,
      selectedGenre,
      sort: nextSort,
      filters,
      emptyText,
    });
  };

  const sortTrigger = document.getElementById('category-sort-trigger');
  const sortMenu = document.getElementById('sort-menu');
  if (sortTrigger && sortMenu) {
    sortTrigger.addEventListener('click', (event) => {
      event.stopPropagation();
      const open = sortMenu.hidden;
      sortMenu.hidden = !open;
      sortTrigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
    sortMenu.querySelectorAll('[data-sort]').forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        sortMenu.hidden = true;
        sortTrigger.setAttribute('aria-expanded', 'false');
        applySort(btn.dataset.sort || 'alpha');
      });
    });
    screen.addEventListener('click', () => {
      if (sortMenu.hidden) return;
      sortMenu.hidden = true;
      sortTrigger.setAttribute('aria-expanded', 'false');
    });
  }
  screen.querySelectorAll('.category-shuffle-btn[data-sort]').forEach((btn) => {
    btn.addEventListener('click', () => applySort(btn.dataset.sort || 'random'));
  });

  document.getElementById('category-search-jump')?.addEventListener('click', () => {
    searchState.type = nav === 'series' ? 'series' : nav === 'movies' ? 'movie' : 'all';
    void showSearch();
  });

  setActiveNav(nav);
  focusFirst();
}

function renderRows(rows) {
  return (rows || [])
    .map((row) => {
      const isNewRow =
        row.id === 'new' ||
        row.id === 'new-movies' ||
        row.id === 'new-tv' ||
        (row.emphasis && row.id !== 'downloading');
      const isDownloadingRow = row.id === 'downloading';
      const isLandscape = row.layout === 'landscape' || row.id === 'continue' || row.id === 'next';
      const title = row.title;
      const newPill =
        row.id === 'new-movies' || row.id === 'new-tv'
          ? ''
          : isNewRow
            ? 'Just added'
            : '';
      const downloadingPill = isDownloadingRow
        ? (row.items || []).every((item) => item.isWishlistReady)
          ? 'Ready'
          : 'In progress'
        : '';
      return `
      <section class="row ${isNewRow ? 'row-new-releases' : ''} ${isDownloadingRow ? 'row-downloading' : ''} ${isLandscape ? 'row-next-watch' : ''}">
        <div class="row-heading">
          <h2 class="row-title">${escapeHtml(title)}</h2>
          ${newPill ? `<span class="row-pill">${escapeHtml(newPill)}</span>` : ''}
          ${downloadingPill ? `<span class="row-pill row-pill-soft">${escapeHtml(downloadingPill)}</span>` : ''}
        </div>
        <div class="rail ${isLandscape ? 'rail-landscape' : ''} ${isNewRow || isDownloadingRow ? 'rail-emphasis' : ''}">
          ${
            row.items.length
              ? row.items
                  .map((item) =>
                    posterButton(item, {
                      showNewBadge: false,
                      layout: isLandscape ? 'landscape' : 'poster',
                      continueWatching: row.id === 'continue',
                    }),
                  )
                  .join('')
              : '<div class="empty">Nothing here yet</div>'
          }
        </div>
      </section>`;
    })
    .join('');
}

function updateNavDownloadAlert(items = []) {
  if (!navDownloadsAlert || !navDownloadsLabel) return;
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    navDownloadsAlert.hidden = true;
    navDownloadsAlert.classList.remove('is-stopped');
    navDownloadsAlert.removeAttribute('aria-label');
    return;
  }

  const ready = list.filter((i) => i.isWishlistReady);
  const downloads = list.filter((i) => !i.isWishlistReady);
  const active = downloads.filter((i) => i.status !== 'stopped');
  const allStopped = downloads.length > 0 && active.length === 0;
  // Count show/movie cards (matches the Downloading rail), not raw episode files.
  const shownDownloads = allStopped ? downloads : active.length ? active : downloads;
  const cardCount = ready.length + shownDownloads.length;
  navDownloadsAlert.classList.toggle('is-stopped', allStopped && !ready.length);
  navDownloadsLabel.textContent = String(cardCount);
  const parts = [];
  if (ready.length) parts.push(`${ready.length} ready`);
  if (shownDownloads.length) {
    parts.push(
      allStopped
        ? `${shownDownloads.length} stopped`
        : `${shownDownloads.length} downloading`,
    );
  }
  const summary = parts.join(' · ') || `${cardCount} downloads`;
  navDownloadsAlert.setAttribute('aria-label', summary);
  navDownloadsAlert.title = `${summary} — jump to downloads`;

  navDownloadsAlert.hidden = false;
}

function formatNavClock(date = new Date()) {
  return date.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function updateNavClock() {
  const el = document.getElementById('nav-clock');
  if (el) el.textContent = formatNavClock();
}

function holidaysPopoverEl() {
  return document.getElementById('holidays-popover');
}

function holidaysPopoverBody() {
  return document.getElementById('holidays-popover-body');
}

function isHolidaysPopoverOpen() {
  const pop = holidaysPopoverEl();
  return Boolean(pop && !pop.classList.contains('hidden') && !pop.hidden);
}

function formatHolidayDate(isoDate) {
  const parts = String(isoDate || '').split('-').map(Number);
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return isoDate || '—';
  const [y, m, d] = parts;
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
}

function formatDaysAway(daysAway) {
  const n = Number(daysAway);
  if (!Number.isFinite(n)) return '';
  if (n <= 0) return 'today';
  if (n === 1) return 'in 1 day';
  return `in ${n} days`;
}

function formatHolidayScope(row) {
  const scope = String(row?.scope || 'National');
  if (scope === 'Local' && row?.municipality) {
    return `Local · ${row.municipality}`;
  }
  if (scope === 'Observance') return 'Optional · Regional';
  if (scope === 'Regional') {
    const label = row?.regionLabel ? String(row.regionLabel) : '';
    if (!label) return 'Regional';
    // AU / US style short codes read better as State · WA
    if (/^[A-Z]{2,3}$/.test(label)) return `State · ${label}`;
    return `Regional · ${label}`;
  }
  return scope;
}

const HOLIDAY_TOAST_KEY = 'picsee.holidayToastDay';
let holidayToastTimer = 0;
let holidayReminderCache = null;
let holidayReminderFetchedAt = 0;

function holidayToastEl() {
  return document.getElementById('holiday-toast');
}

function holidayDotEl() {
  return document.getElementById('nav-clock-holiday-dot');
}

function isVideoPlaybackActive() {
  if (playerShell && !playerShell.classList.contains('hidden')) return true;
  if (typeof isTrailerOpen === 'function' && isTrailerOpen()) return true;
  return false;
}

function localDayKey(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dismissHolidayToast() {
  window.clearTimeout(holidayToastTimer);
  holidayToastTimer = 0;
  holidayToastEl()?.classList.remove('is-pinned');
}

function setHolidayUnderClockChip(data) {
  const toast = holidayToastEl();
  if (!toast) return;
  const holidays = Array.isArray(data?.holidays) ? data.holidays : [];
  const today = holidays.find((row) => Number(row?.daysAway) === 0) || null;
  const next = holidays[0] || null;

  if (!holidays.length) {
    toast.classList.remove('is-enabled', 'is-pinned');
    toast.classList.add('hidden');
    toast.hidden = true;
    toast.setAttribute('aria-hidden', 'true');
    toast.textContent = '';
    toast.removeAttribute('tabindex');
    return;
  }

  if (today) {
    const name = today.localName || today.name || 'Holiday';
    toast.textContent = `Today · ${name}`;
  } else if (next) {
    const name = next.localName || next.name || 'Holiday';
    toast.textContent = `Holidays · ${name}`;
  } else {
    toast.textContent = 'Holidays';
  }
  toast.classList.add('is-enabled');
  toast.classList.remove('hidden');
  toast.hidden = false;
  toast.setAttribute('aria-hidden', 'false');
  toast.setAttribute('role', 'button');
  toast.setAttribute('tabindex', '0');
  toast.setAttribute('aria-label', toast.textContent);
}

function setHolidayClockDot(on) {
  const dot = holidayDotEl();
  if (!dot) return;
  if (on) {
    dot.hidden = false;
    dot.removeAttribute('hidden');
  } else {
    dot.hidden = true;
    dot.setAttribute('hidden', '');
  }
}

async function syncTodayHolidayReminder({ force = false } = {}) {
  const now = Date.now();
  if (!force && holidayReminderCache && now - holidayReminderFetchedAt < 15 * 60 * 1000) {
    applyTodayHolidayReminder(holidayReminderCache);
    return;
  }
  try {
    const data = await fetchJson('/api/holidays?v=3', { cache: 'no-store' });
    holidayReminderCache = data;
    holidayReminderFetchedAt = now;
    applyTodayHolidayReminder(data);
  } catch {
    setHolidayClockDot(false);
    setHolidayUnderClockChip(null);
  }
}

function applyTodayHolidayReminder(data) {
  const holidays = Array.isArray(data?.holidays) ? data.holidays : [];
  const today = holidays.find((row) => Number(row?.daysAway) === 0) || null;
  setHolidayClockDot(Boolean(today));
  setHolidayUnderClockChip(data);
  if (!today) return;

  const day = localDayKey();
  let seen = '';
  try {
    seen = localStorage.getItem(HOLIDAY_TOAST_KEY) || '';
  } catch {
    seen = '';
  }
  if (seen === day) return;
  if (isVideoPlaybackActive()) return;
  if (document.hidden) return;

  try {
    localStorage.setItem(HOLIDAY_TOAST_KEY, day);
  } catch {
    /* private mode */
  }
  const toast = holidayToastEl();
  if (!toast) return;
  toast.classList.add('is-pinned');
  window.clearTimeout(holidayToastTimer);
  holidayToastTimer = window.setTimeout(() => dismissHolidayToast(), 8000);
}

let sportsTickerCache = null;
let sportsTickerFetchedAt = 0;
let sportsTickerModalOpen = false;

function sportsTickerPillEl() {
  return document.getElementById('sports-ticker-pill');
}

function sportsTickerModalEl() {
  return document.getElementById('sports-ticker-modal');
}

function formatSportsCountdown(iso) {
  if (!iso) return '';
  const target = new Date(iso).getTime();
  if (Number.isNaN(target)) return '';
  const diff = target - Date.now();
  if (diff <= 0) return 'Now';
  const totalHours = Math.floor(diff / (60 * 60 * 1000));
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (days >= 2) return `${days}d`;
  if (days === 1) return hours ? `1d ${hours}h` : '1d';
  if (totalHours >= 1) return `${totalHours}h`;
  return `${Math.max(1, Math.floor(diff / (60 * 1000)))}m`;
}

function formatSportsWhen(iso, { countdown = false } = {}) {
  if (!iso) return 'TBD';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'TBD';
  if (countdown) {
    const left = formatSportsCountdown(iso);
    if (left) return left;
  }
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function hideSportsTickerPill() {
  const pill = sportsTickerPillEl();
  const liveDot = document.getElementById('sports-ticker-live-dot');
  if (!pill) return;
  pill.classList.add('hidden');
  pill.classList.remove('is-enabled', 'is-open', 'is-live', 'is-race-week');
  pill.hidden = true;
  pill.setAttribute('aria-hidden', 'true');
  if (liveDot) {
    liveDot.hidden = true;
    liveDot.setAttribute('hidden', '');
  }
}

function renderSportsTickerPill(payload) {
  const pill = sportsTickerPillEl();
  const label = document.getElementById('sports-ticker-label');
  const liveDot = document.getElementById('sports-ticker-live-dot');
  if (!pill || !label) return;

  if (!payload?.visible || !payload?.pill?.label) {
    hideSportsTickerPill();
    return;
  }

  label.textContent = payload.pill.label;
  pill.title = payload.pill.label;
  pill.setAttribute('aria-label', payload.pill.label);
  pill.classList.toggle('is-live', Boolean(payload.pill.live));
  pill.classList.toggle('is-race-week', Boolean(payload.pill.raceWeek) && !payload.pill.live);
  pill.classList.toggle('is-open', sportsTickerModalOpen);
  if (liveDot) {
    if (payload.pill.live || payload.pill.raceWeek) {
      liveDot.hidden = false;
      liveDot.removeAttribute('hidden');
    } else {
      liveDot.hidden = true;
      liveDot.setAttribute('hidden', '');
    }
  }
  // Keep in DOM for hover reveal under the clock; CSS hides until clock hover/focus.
  pill.classList.add('is-enabled');
  pill.classList.remove('hidden');
  pill.hidden = false;
  pill.setAttribute('aria-hidden', 'false');
}

function sportsTeamIconHtml(iconUrl, { forceSlot = false } = {}) {
  if (iconUrl) {
    return `<img class="sports-ticker-team-icon" src="${escapeAttr(iconUrl)}" alt="" loading="lazy" decoding="async" />`;
  }
  if (!forceSlot) return '';
  return '<span class="sports-ticker-team-icon-fallback" aria-hidden="true"></span>';
}

function sportsEventBadgeHtml(event) {
  if (event?.iconUrl) {
    return sportsTeamIconHtml(event.iconUrl);
  }
  const title = String(event?.title || '');
  if (/pre-season testing|testing/i.test(title)) {
    return '<span class="sports-ticker-event-badge is-testing" aria-hidden="true">Test</span>';
  }
  if (/grand prix|\bgp\b/i.test(title)) {
    return '<span class="sports-ticker-event-badge is-gp" aria-hidden="true">GP</span>';
  }
  return '';
}

function shortenSportsNote(note, { compact = false } = {}) {
  const raw = String(note || '').trim();
  if (!raw) return '';
  if (!compact) return raw;
  if (/off-season/i.test(raw)) return 'Off-season · local session times';
  if (/local timezone|local time/i.test(raw)) return 'Local session times';
  return raw.length > 72 ? `${raw.slice(0, 69).trim()}…` : raw;
}

function formatSportsSessionDay(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(date);
}

function formatSportsSessionTime(iso) {
  if (!iso) return 'TBC';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'TBC';
  // Always browser/device local time (not track timezone).
  return new Intl.DateTimeFormat(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function sportsSessionsHtml(sessions) {
  const list = Array.isArray(sessions) ? sessions.filter((row) => row?.label) : [];
  if (!list.length) return '';
  return `
    <div class="sports-ticker-sessions">
      <div class="sports-ticker-sessions-note">Local time</div>
      ${list
        .map(
          (row) => `
        <div class="sports-ticker-session">
          <span class="sports-ticker-session-label">${escapeHtml(row.label)}</span>
          <span class="sports-ticker-session-day">${escapeHtml(
            formatSportsSessionDay(row.startsAt || null) || row.day || '',
          )}</span>
          <span class="sports-ticker-session-time">${escapeHtml(formatSportsSessionTime(row.startsAt || null))}</span>
        </div>`,
        )
        .join('')}
    </div>`;
}

function sportsMatchupRowHtml(event, { favorite = '', countdown = false } = {}) {
  const home = event?.home || null;
  const away = event?.away || null;
  if (!home || !away) return '';
  const title = String(event?.title || `${away.name} @ ${home.name}`);
  const highlighted =
    favorite &&
    `${title} ${away.name} ${home.name} ${event?.subtitle || ''}`
      .toLowerCase()
      .includes(String(favorite).toLowerCase());
  const useCountdown =
    countdown || /countdown/i.test(String(event?.status || ''));
  const status = String(event?.status || '').trim();
  const metaParts = [
    event?.broadcast || null,
    event?.subtitle || null,
    status && !/countdown/i.test(status) ? status : null,
  ].filter(Boolean);
  const hasRealScore =
    (home.score != null && String(home.score) !== '' && String(home.score) !== '0') ||
    (away.score != null && String(away.score) !== '' && String(away.score) !== '0');
  const showScores = Boolean(event?.live || event?.result || hasRealScore);
  const awayScore = showScores && away.score != null ? escapeHtml(String(away.score)) : '';
  const homeScore = showScores && home.score != null ? escapeHtml(String(home.score)) : '';
  const side = escapeHtml(formatSportsWhen(event?.startsAt || null, { countdown: useCountdown }));
  return `
    <div class="sports-ticker-row sports-ticker-matchup${highlighted ? ' is-favorite' : ''}${
      event?.live ? ' is-live' : ''
    }">
      <div class="sports-ticker-matchup-teams">
        <div class="sports-ticker-matchup-team${away.winner ? ' is-winner' : ''}">
          ${sportsTeamIconHtml(away.logoUrl, { forceSlot: true })}
          <span class="sports-ticker-matchup-name">${escapeHtml(away.name)}</span>
          <span class="sports-ticker-matchup-score">${awayScore}</span>
        </div>
        <div class="sports-ticker-matchup-team${home.winner ? ' is-winner' : ''}">
          ${sportsTeamIconHtml(home.logoUrl, { forceSlot: true })}
          <span class="sports-ticker-matchup-name">${escapeHtml(home.name)}</span>
          <span class="sports-ticker-matchup-score">${homeScore}</span>
        </div>
      </div>
      <div class="sports-ticker-row-main sports-ticker-matchup-meta">
        <div class="sports-ticker-row-meta">${escapeHtml(metaParts.join(' · ') || ' ')}</div>
      </div>
      <div class="sports-ticker-row-side">${side}</div>
    </div>`;
}

function sportsEventRowHtml(event, { favorite = '', showIcons = false, countdown = false, accordion = false, open = false, layout = 'schedule' } = {}) {
  if (layout === 'matchup' && event?.home && event?.away) {
    return sportsMatchupRowHtml(event, { favorite, countdown });
  }
  const title = String(event?.title || 'Event');
  const highlighted =
    favorite &&
    `${title} ${event?.subtitle || ''} ${event?.result || ''} ${event?.home?.name || ''} ${event?.away?.name || ''}`
      .toLowerCase()
      .includes(String(favorite).toLowerCase());
  const useCountdown =
    countdown ||
    /countdown/i.test(String(event?.status || '')) ||
    /pre-season testing/i.test(title);
  // Drop countdown from meta when the right-side value already shows days remaining.
  const status = String(event?.status || '').trim();
  const statusForMeta =
    useCountdown && /countdown/i.test(status)
      ? null
      : status || null;
  const metaParts = [
    event?.broadcast || null,
    event?.subtitle || null,
    statusForMeta,
    event?.result || null,
  ].filter(Boolean);
  const icon =
    layout === 'race' && showIcons
      ? sportsEventBadgeHtml(event)
      : sportsTeamIconHtml(event?.iconUrl, { forceSlot: showIcons && layout !== 'race' });
  const hasSessions = Array.isArray(event?.sessions) && event.sessions.length > 0;
  const sessions = sportsSessionsHtml(event?.sessions);
  const side = escapeHtml(formatSportsWhen(event?.startsAt || null, { countdown: useCountdown }));
  const rowClass = `sports-ticker-row${highlighted ? ' is-favorite' : ''}${icon ? ' has-icon' : ''}${
    hasSessions ? ' has-sessions' : ''
  }`;
  const head = `
      ${icon}
      <div class="sports-ticker-row-main">
        <div class="sports-ticker-row-title">${escapeHtml(title)}</div>
        <div class="sports-ticker-row-meta">${escapeHtml(metaParts.join(' · ') || ' ')}</div>
      </div>
      <div class="sports-ticker-row-side">${side}</div>`;

  if (accordion && hasSessions) {
    return `
    <details class="sports-ticker-accordion${highlighted ? ' is-favorite' : ''}${icon ? ' has-icon' : ''}"${
      open ? ' open' : ''
    }>
      <summary class="${rowClass}" aria-label="${escapeAttr(`${title} sessions`)}">
        ${head}
        <span class="sports-ticker-accordion-hint">Sessions</span>
      </summary>
      ${sessions}
    </details>`;
  }

  return `
    <div class="${rowClass}">
      ${icon}
      <div class="sports-ticker-row-main">
        <div class="sports-ticker-row-title">${escapeHtml(title)}</div>
        <div class="sports-ticker-row-meta">${escapeHtml(metaParts.join(' · ') || ' ')}</div>
        ${!accordion ? sessions : ''}
      </div>
      <div class="sports-ticker-row-side">${side}</div>
    </div>`;
}

function sportsStandingRowHtml(row, { showIcons = false } = {}) {
  const icon = sportsTeamIconHtml(row?.iconUrl, { forceSlot: showIcons });
  const side =
    row?.sideText != null && String(row.sideText).trim()
      ? String(row.sideText)
      : row?.points != null
        ? `${row.points} pts`
        : '';
  return `
    <div class="sports-ticker-row${row?.highlighted ? ' is-favorite' : ''}${icon ? ' has-icon' : ''}">
      ${icon}
      <div>
        <div class="sports-ticker-row-title">${escapeHtml(`${row?.rank || ''}. ${row?.name || ''}`)}</div>
        <div class="sports-ticker-row-meta">${escapeHtml(row?.detail || ' ')}</div>
      </div>
      <div class="sports-ticker-row-side">${escapeHtml(side)}</div>
    </div>`;
}

let sportsTickerStandingsTab = '';

function sportsChampionshipSectionHtml(details, { showIcons = false } = {}) {
  const season = details.championshipSeason || null;
  const drivers = Array.isArray(details.driverStandings) ? details.driverStandings : [];
  const constructors = Array.isArray(details.constructorStandings)
    ? details.constructorStandings
    : [];
  const groups = Array.isArray(details.standingGroups) ? details.standingGroups.filter((g) => g?.rows?.length) : [];

  if (drivers.length || constructors.length) {
    const tabs = [
      { id: 'drivers', label: 'Drivers', rows: drivers },
      { id: 'constructors', label: 'Constructors', rows: constructors },
    ].filter((tab) => tab.rows.length);
    const active =
      tabs.find((tab) => tab.id === sportsTickerStandingsTab)?.id || tabs[0]?.id || 'drivers';
    const current = tabs.find((tab) => tab.id === active) || tabs[0];
    const heading = season
      ? `${season} ${current?.label || ''} Championship`
      : `${current?.label || 'Championship'} Championship`;
    return `
    <section class="sports-ticker-championship">
      <div class="sports-ticker-champ-head">
        <h3 class="sports-ticker-section-title">${escapeHtml(heading)}</h3>
        <div class="sports-ticker-champ-tabs" role="tablist" aria-label="Championship standings">
          ${tabs
            .map(
              (tab) => `
          <button
            type="button"
            class="sports-ticker-champ-tab${tab.id === active ? ' is-active' : ''}"
            data-sports-champ-tab="${escapeAttr(tab.id)}"
            role="tab"
            aria-selected="${tab.id === active ? 'true' : 'false'}"
            tabindex="0"
          >${escapeHtml(tab.label)}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="sports-ticker-list" role="tabpanel">
        ${
          current?.rows?.length
            ? current.rows.map((row) => sportsStandingRowHtml(row, { showIcons })).join('')
            : '<p class="sports-ticker-empty">Standings unavailable for this championship.</p>'
        }
      </div>
    </section>`;
  }

  if (groups.length > 1) {
    const active =
      groups.find((group) => group.id === sportsTickerStandingsTab)?.id || groups[0].id;
    const current = groups.find((group) => group.id === active) || groups[0];
    return `
    <section class="sports-ticker-championship">
      <div class="sports-ticker-champ-head">
        <h3 class="sports-ticker-section-title">${escapeHtml(current.title || details.standingsTitle || 'Standings')}</h3>
        <div class="sports-ticker-champ-tabs" role="tablist" aria-label="Standings">
          ${groups
            .map(
              (group) => `
          <button
            type="button"
            class="sports-ticker-champ-tab${group.id === active ? ' is-active' : ''}"
            data-sports-champ-tab="${escapeAttr(group.id)}"
            role="tab"
            aria-selected="${group.id === active ? 'true' : 'false'}"
            tabindex="0"
          >${escapeHtml(group.label || group.title || 'Group')}</button>`,
            )
            .join('')}
        </div>
      </div>
      <div class="sports-ticker-list" role="tabpanel">
        ${current.rows.map((row) => sportsStandingRowHtml(row, { showIcons: true })).join('')}
      </div>
    </section>`;
  }

  const standings = groups[0]?.rows || (Array.isArray(details.standings) ? details.standings : []);
  return `
    <section>
      <h3 class="sports-ticker-section-title">${escapeHtml(
        groups[0]?.title || details.standingsTitle || 'Standings',
      )}</h3>
      <div class="sports-ticker-list">
        ${
          standings.length
            ? standings.map((row) => sportsStandingRowHtml(row, { showIcons: true })).join('')
            : '<p class="sports-ticker-empty">Standings unavailable for this feed.</p>'
        }
      </div>
    </section>`;
}

function bindSportsChampionshipTabs(root) {
  root?.querySelectorAll?.('[data-sports-champ-tab]')?.forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const next = btn.getAttribute('data-sports-champ-tab') || '';
      if (!next || sportsTickerStandingsTab === next) return;
      sportsTickerStandingsTab = next;
      if (sportsTickerCache) renderSportsTickerModal(sportsTickerCache);
    });
  });
}

function renderSportsTickerModal(payload) {
  const body = document.getElementById('sports-ticker-modal-body');
  const title = document.getElementById('sports-ticker-modal-title');
  const brand = document.getElementById('sports-ticker-brand-logo');
  if (!body) return;
  const details = payload?.details;
  if (!details) {
    body.innerHTML = `<p class="sports-ticker-empty">Sports ticker is unavailable.</p>`;
    if (brand) {
      brand.hidden = true;
      brand.setAttribute('hidden', '');
    }
    return;
  }
  const favoriteLogo = document.getElementById('sports-ticker-favorite-logo');
  const display = details.display || {
    layout: details.sport === 'f1' ? 'race' : 'schedule',
    accent: '#64748b',
    upcomingTitle: details.sport === 'f1' ? 'Next sessions' : 'Upcoming',
    recentTitle: 'Recent results',
  };
  if (title) title.textContent = details.sportLabel || 'Sports';
  const modal = sportsTickerModalEl();
  if (modal) modal.style.setProperty('--sports-accent', display.accent || '#64748b');
  if (brand) {
    if (details.brandLogoUrl) {
      brand.src = details.brandLogoUrl;
      brand.alt = details.sportLabel || 'Sports';
      brand.hidden = false;
      brand.removeAttribute('hidden');
    } else {
      brand.hidden = true;
      brand.setAttribute('hidden', '');
    }
  }
  if (favoriteLogo) {
    if (details.favoriteLogoUrl) {
      favoriteLogo.src = details.favoriteLogoUrl;
      favoriteLogo.alt = details.favorite ? String(details.favorite) : 'Favorite';
      favoriteLogo.hidden = false;
      favoriteLogo.removeAttribute('hidden');
    } else {
      favoriteLogo.removeAttribute('src');
      favoriteLogo.alt = '';
      favoriteLogo.hidden = true;
      favoriteLogo.setAttribute('hidden', '');
    }
  }
  const favorite = details.favorite || '';
  const layout = display.layout || 'schedule';
  const showIcons = layout === 'race' || layout === 'matchup';
  const upcoming = Array.isArray(details.upcoming) ? details.upcoming : [];
  const recent = Array.isArray(details.recent) ? details.recent : [];
  const note = shortenSportsNote(details.note, { compact: layout === 'race' });
  body.innerHTML = `
    ${note ? `<p class="sports-ticker-note">${escapeHtml(note)}</p>` : ''}
    <section>
      <h3 class="sports-ticker-section-title">${escapeHtml(display.upcomingTitle || 'Upcoming')}</h3>
      <div class="sports-ticker-list">
        ${
          upcoming.length
            ? upcoming
                .map((event, index) =>
                  sportsEventRowHtml(event, {
                    favorite,
                    showIcons,
                    layout,
                    accordion: layout === 'race' && Array.isArray(event?.sessions) && event.sessions.length > 0,
                    open: layout === 'race' && index === 0,
                  }),
                )
                .join('')
            : '<p class="sports-ticker-empty">No upcoming events.</p>'
        }
      </div>
    </section>
    <section>
      <h3 class="sports-ticker-section-title">${escapeHtml(display.recentTitle || 'Recent results')}</h3>
      <div class="sports-ticker-list">
        ${
          recent.length
            ? recent
                .map((event) => sportsEventRowHtml(event, { favorite, showIcons, layout }))
                .join('')
            : '<p class="sports-ticker-empty">No recent results.</p>'
        }
      </div>
    </section>
    ${sportsChampionshipSectionHtml(details, { showIcons })}`;
  bindSportsChampionshipTabs(body);
}

function closeSportsTickerModal({ restoreFocus = false } = {}) {
  const modal = sportsTickerModalEl();
  if (!modal) return;
  sportsTickerModalOpen = false;
  modal.classList.add('hidden');
  modal.hidden = true;
  modal.setAttribute('aria-hidden', 'true');
  const pill = sportsTickerPillEl();
  pill?.classList.remove('is-open');
  pill?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) pill?.focus({ preventScroll: true });
}

function openSportsTickerModal() {
  const modal = sportsTickerModalEl();
  if (!modal || !sportsTickerCache?.details) return;
  closeHolidaysPopover({ restoreFocus: false });
  holidayToastEl()?.classList.remove('is-pinned');
  renderSportsTickerModal(sportsTickerCache);
  sportsTickerModalOpen = true;
  modal.classList.remove('hidden');
  modal.hidden = false;
  modal.setAttribute('aria-hidden', 'false');
  const pill = sportsTickerPillEl();
  pill?.classList.add('is-open');
  pill?.setAttribute('aria-expanded', 'true');
  document.getElementById('sports-ticker-modal-close')?.focus({ preventScroll: true });
}

async function syncSportsTicker({ force = false } = {}) {
  const now = Date.now();
  if (!force && sportsTickerCache && now - sportsTickerFetchedAt < 2 * 60 * 1000) {
    renderSportsTickerPill(sportsTickerCache);
    return;
  }
  try {
    const payload = await fetchJson('/api/tv/sports-ticker', { cache: 'no-store' });
    sportsTickerCache = payload;
    sportsTickerFetchedAt = now;
    renderSportsTickerPill(payload);
    if (sportsTickerModalOpen) renderSportsTickerModal(payload);
  } catch {
    if (!sportsTickerCache) hideSportsTickerPill();
  }
}

function namesDiffer(localName, englishName) {
  const local = String(localName || '').trim().toLowerCase();
  const english = String(englishName || '').trim().toLowerCase();
  if (!english || !local) return false;
  return local !== english;
}

function closeHolidaysPopover({ restoreFocus = false } = {}) {
  const pop = holidaysPopoverEl();
  if (!pop) return;
  pop.classList.add('hidden');
  pop.hidden = true;
  pop.setAttribute('aria-hidden', 'true');
  pop.closest('.nav-clock-wrap')?.classList.remove('is-popover-open');
  navMenuBtn?.setAttribute('aria-expanded', 'false');
  if (restoreFocus) navMenuBtn?.focus({ preventScroll: true });
}

function toggleHolidayRowExpanded(item) {
  if (!item) return;
  const body = holidaysPopoverBody();
  const wasExpanded = item.classList.contains('is-expanded');
  body?.querySelectorAll('.holidays-popover-item.is-expanded').forEach((el) => {
    el.classList.remove('is-expanded');
    el.setAttribute('aria-expanded', 'false');
  });
  if (!wasExpanded) {
    item.classList.add('is-expanded');
    item.setAttribute('aria-expanded', 'true');
  }
}

function bindHolidayRowExpand(body) {
  if (!body || body.dataset.expandBound === '1') return;
  body.dataset.expandBound = '1';
  body.addEventListener('click', (event) => {
    const item = event.target?.closest?.('.holidays-popover-item');
    if (!item || !body.contains(item)) return;
    event.preventDefault();
    event.stopPropagation();
    toggleHolidayRowExpanded(item);
  });
  body.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const item = event.target?.closest?.('.holidays-popover-item');
    if (!item || !body.contains(item)) return;
    event.preventDefault();
    event.stopPropagation();
    toggleHolidayRowExpanded(item);
  });
}

async function renderHolidaysPopover() {
  const body = holidaysPopoverBody();
  if (!body) return;
  bindHolidayRowExpand(body);
  body.innerHTML = `<p class="holidays-popover-empty">Loading…</p>`;
  try {
    const data = await fetchJson('/api/holidays?v=3', { cache: 'no-store' });
    holidayReminderCache = data;
    holidayReminderFetchedAt = Date.now();
    applyTodayHolidayReminder(data);
    const holidays = Array.isArray(data?.holidays) ? data.holidays : [];
    if (!holidays.length) {
      const where = data?.countryName || data?.countryCode || 'this area';
      body.innerHTML = `<p class="holidays-popover-empty">No upcoming public holidays for ${escapeHtml(String(where))}.</p>`;
      return;
    }
    body.innerHTML = holidays
      .slice(0, 12)
      .map((row, idx) => {
        const localName = row.localName || row.name || 'Holiday';
        const englishName = row.name || '';
        const showEnglish = namesDiffer(localName, englishName);
        const scopeLabel = formatHolidayScope(row);
        return `<button class="holidays-popover-item" type="button" tabindex="0" data-holiday-idx="${idx}" aria-expanded="false">
          <span class="holidays-popover-date">${escapeHtml(formatHolidayDate(row.date))}</span>
          <span class="holidays-popover-main">
            <span class="holidays-popover-name">${escapeHtml(String(localName))}</span>
            ${
              showEnglish
                ? `<span class="holidays-popover-english">${escapeHtml(String(englishName))}</span>`
                : ''
            }
            <span class="holidays-popover-scope">${escapeHtml(scopeLabel)}</span>
          </span>
          <span class="holidays-popover-away">${escapeHtml(formatDaysAway(row.daysAway))}</span>
        </button>`;
      })
      .join('');
  } catch {
    body.innerHTML = `<p class="holidays-popover-error">Holidays unavailable right now.</p>`;
  }
}

async function openHolidaysPopover() {
  const pop = holidaysPopoverEl();
  if (!pop) return;
  pop.classList.remove('hidden');
  pop.hidden = false;
  pop.setAttribute('aria-hidden', 'false');
  pop.closest('.nav-clock-wrap')?.classList.add('is-popover-open');
  navMenuBtn?.setAttribute('aria-expanded', 'true');
  await renderHolidaysPopover();
  window.setTimeout(() => {
    if (!isHolidaysPopoverOpen()) return;
    const first = pop.querySelector('.holidays-popover-item');
    (first || navMenuBtn)?.focus?.({ preventScroll: true });
  }, 40);
}

function toggleHolidaysPopover() {
  if (isHolidaysPopoverOpen()) {
    closeHolidaysPopover({ restoreFocus: true });
    return;
  }
  void openHolidaysPopover();
}

function jumpToDownloadingRow() {
  const scrollAndFocus = () => {
    const row = screen.querySelector('.row-downloading');
    if (!row) return;
    row.scrollIntoView({ behavior: 'smooth', block: 'start' });
    // Prefer Ready wishlist cards first, then active downloads.
    const card =
      row.querySelector('[data-wishlist-ready-id]') || row.querySelector('[data-download-id]');
    if (card) window.setTimeout(() => card.focus({ preventScroll: true }), 260);
  };

  if (currentNav === 'home' && screen.querySelector('.row-downloading')) {
    scrollAndFocus();
    return;
  }

  void showHome().then(() => {
    scrollAndFocus();
  });
}

function updateDownloadCardsInPlace(downloading = []) {
  updateNavDownloadAlert(downloading);
  const list = Array.isArray(downloading) ? downloading : [];
  const byId = new Map(
    list.filter((item) => !item.isWishlistReady).map((item) => [String(item.id), item]),
  );
  const readyByWishId = new Map(
    list
      .filter((item) => item.isWishlistReady)
      .map((item) => {
        const wishId = item.wishlistId != null ? String(item.wishlistId) : String(item.id).replace(/^wish-/, '');
        return [wishId, item];
      }),
  );
  const cards = [...screen.querySelectorAll('[data-download-id]')];
  let focusWasRemoved = false;

  for (const card of cards) {
    const id = card.getAttribute('data-download-id');
    const item = id ? byId.get(id) : null;
    if (!item) {
      // Download was removed/cancelled before finishing (or finished) — remove its card immediately.
      if (document.activeElement === card || card.contains(document.activeElement)) {
        focusWasRemoved = true;
      }
      card.remove();
      continue;
    }

    const percent = Math.max(0, Math.min(100, Math.round(Number(item.progressPercent) || 0)));
    const isStopped = item.status === 'stopped';
    const isMixed = item.status === 'mixed';
    const progressUnknown =
      Boolean(item.progressUnknown) || String(item.subtitle || '').includes('so far');
    const badgeText = isStopped
      ? 'STOPPED'
      : isMixed
        ? 'Mixed'
        : item.status === 'finalizing'
          ? 'Almost ready'
          : 'Downloading';

    card.classList.toggle('is-stopped', isStopped);
    card.title = isStopped
      ? 'STOPPED'
      : progressUnknown
        ? 'Downloading…'
        : isMixed
          ? `Mixed progress (${percent}%)`
          : `Downloading ${percent}%`;

    const badge = card.querySelector('.poster-download-badge');
    if (badge) {
      badge.textContent = badgeText;
      badge.classList.toggle('is-stopped', isStopped);
    }

    const bar = card.querySelector('.poster-download-bar');
    if (bar) {
      bar.classList.toggle('is-indeterminate', progressUnknown && !isStopped);
      if (progressUnknown) bar.removeAttribute('aria-valuenow');
      else bar.setAttribute('aria-valuenow', String(percent));
      bar.setAttribute(
        'aria-label',
        isStopped
          ? 'Download stopped'
          : progressUnknown
            ? 'Download in progress'
            : `Download ${percent} percent`
      );
    }

    const fill = card.querySelector('.poster-download-bar-fill');
    if (fill) fill.style.width = progressUnknown && !isStopped ? '35%' : `${percent}%`;

    const label = card.querySelector('.poster-download-bar-label');
    if (label) {
      label.textContent = isStopped
        ? 'STOPPED'
        : progressUnknown
          ? 'Downloading…'
          : `${percent}%`;
    }

    const sub = card.querySelector('.poster-caption span');
    if (sub) {
      sub.textContent =
        item.subtitle ||
        (isStopped ? 'Stopped' : progressUnknown ? 'Downloading…' : `${percent}% complete`);
    }
  }

  // Keep Ready wishlist cards in sync without rebuilding Home (avoids stealing D-pad focus).
  for (const card of [...screen.querySelectorAll('[data-wishlist-ready-id]')]) {
    const wishId = card.getAttribute('data-wishlist-ready-id');
    const item = wishId ? readyByWishId.get(wishId) : null;
    if (!item) {
      if (document.activeElement === card || card.contains(document.activeElement)) {
        focusWasRemoved = true;
      }
      card.remove();
      continue;
    }
    const sub = card.querySelector('.poster-caption span');
    if (sub && item.subtitle) sub.textContent = item.subtitle;
    card.title = `Download ${displayTitle(item.title)}`;
  }

  // If the Downloading row has zero cards left, remove the whole row cleanly.
  const dlRow = screen.querySelector('.row-downloading');
  if (
    dlRow &&
    dlRow.querySelectorAll('[data-download-id], [data-wishlist-ready-id]').length === 0
  ) {
    dlRow.remove();
  }

  // Only adjust focus if the focused card itself was removed.
  if (focusWasRemoved) {
    const fallback =
      screen.querySelector('.row-downloading [data-wishlist-ready-id]') ||
      screen.querySelector('.row-downloading [data-download-id]') ||
      screen.querySelector('.hero .btn-primary') ||
      screen.querySelector('.poster');
    if (fallback) fallback.focus({ preventScroll: true });
  }
}

function stopHomeHeroRefresh() {
  if (homeHeroRefreshTimer) {
    clearTimeout(homeHeroRefreshTimer);
    homeHeroRefreshTimer = null;
  }
}

function msUntilNextClockHour() {
  const now = Date.now();
  return Math.max(5_000, 3_600_000 - (now % 3_600_000) + 1_500);
}

function scheduleHomeHeroRefresh() {
  stopHomeHeroRefresh();
  homeHeroRefreshTimer = window.setTimeout(() => {
    homeHeroRefreshTimer = null;
    if (currentNav !== 'home') return;
    if (isProfileGateOpen() || profileSelectionPending) return;
    if (playerShell && !playerShell.classList.contains('hidden')) {
      scheduleHomeHeroRefresh();
      return;
    }
    if (trailerShell && !trailerShell.classList.contains('hidden')) {
      scheduleHomeHeroRefresh();
      return;
    }
    void showHome();
  }, msUntilNextClockHour());
}

/** Home main-hero carousel (up to 10 titles from /api/tv/home heroes). */
let homeHeroItems = [];
let homeHeroIndex = 0;
let homeHeroSwapTimer = 0;
let homeHeroPendingIndex = null;
let lastDpadNavAt = 0;

function renderHomeHeroCarousel(items) {
  if (!items.length) {
    return `<div class="empty">Your TV library is empty. Import a movie or episode to see the poster home screen.</div>`;
  }
  const multi = items.length > 1;
  // The dots strip is its own D-pad row (Left/Right browse titles there only).
  // Individual dots and the chevrons are mouse-only.
  const dots = multi
    ? `<div class="home-hero-dots" role="tablist" tabindex="0" aria-label="Featured titles — Left and Right to browse">
        ${items
          .map(
            (_, i) =>
              `<button type="button" class="home-hero-dot${i === 0 ? ' is-active' : ''}" data-home-hero-index="${i}" role="tab" aria-selected="${i === 0 ? 'true' : 'false'}" tabindex="-1" aria-label="Featured title ${i + 1} of ${items.length}"></button>`,
          )
          .join('')}
      </div>`
    : '';
  const nav = multi
    ? `<button type="button" class="home-hero-nav home-hero-prev" data-home-hero-dir="-1" tabindex="-1" aria-label="Previous featured title">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
       </button>
       <button type="button" class="home-hero-nav home-hero-next" data-home-hero-dir="1" tabindex="-1" aria-label="Next featured title">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
       </button>`
    : '';
  return `
    <div class="home-hero-carousel${multi ? ' is-multi' : ''}" data-home-hero-count="${items.length}">
      <div class="home-hero-slide-host">
        ${renderHero(items[0], { showPickForMe: true })}
      </div>
      ${nav}
      ${dots}
    </div>`;
}

function syncHomeHeroChrome() {
  const carousel = screen?.querySelector('.home-hero-carousel');
  if (!carousel || !homeHeroItems.length) return;
  const displayIdx = homeHeroPendingIndex ?? homeHeroIndex;
  carousel.querySelectorAll('.home-hero-dot').forEach((dot, i) => {
    const active = i === displayIdx;
    dot.classList.toggle('is-active', active);
    dot.setAttribute('aria-selected', active ? 'true' : 'false');
    dot.tabIndex = -1;
  });
  const prev = carousel.querySelector('.home-hero-prev');
  const next = carousel.querySelector('.home-hero-next');
  if (prev) prev.disabled = homeHeroItems.length < 2;
  if (next) next.disabled = homeHeroItems.length < 2;
}

function setHomeHeroIndex(nextIndex, { focusPlay = false } = {}) {
  if (!homeHeroItems.length) return;
  const count = homeHeroItems.length;
  const index = ((Number(nextIndex) % count) + count) % count;
  homeHeroPendingIndex = index;
  syncHomeHeroChrome();

  if (index === homeHeroIndex && screen?.querySelector('.home-hero-slide-host .hero')) {
    if (focusPlay) focusHomeHeroPlay();
    return;
  }

  const host = screen?.querySelector('.home-hero-slide-host');
  if (!host) return;

  host.classList.remove('is-in');
  host.classList.add('is-out');
  window.clearTimeout(homeHeroSwapTimer);

  homeHeroSwapTimer = window.setTimeout(() => {
    const applied = homeHeroPendingIndex ?? index;
    homeHeroIndex = applied;
    const item = homeHeroItems[homeHeroIndex];
    host.innerHTML = renderHero(item, { showPickForMe: true });
    bindHeroActions(host);
    syncHomeHeroChrome();
    host.classList.remove('is-out');
    host.classList.add('is-in');
    if (focusPlay) focusHomeHeroPlay();
    void enrichHeroBranding(item, host, {
      isStillCurrent: () => homeHeroItems[homeHeroIndex] === item,
    });
    // Prewarm the neighboring clips quietly.
    const neighbor = homeHeroItems[(homeHeroIndex + 1) % count];
    if (neighbor?.type && neighbor?.id) {
      void fetch(`/api/tv/hero-preview/${encodeURIComponent(neighbor.type)}/${neighbor.id}?check=1`).catch(
        () => {},
      );
    }
    if (neighbor) {
      void enrichHeroBranding(neighbor, null, {
        isStillCurrent: () => homeHeroItems[homeHeroIndex] === neighbor,
      });
    }
    homeHeroSwapTimer = 0;
  }, 140);
}

function shiftHomeHero(delta, opts) {
  if (homeHeroItems.length < 2) return false;
  const base = homeHeroPendingIndex ?? homeHeroIndex;
  setHomeHeroIndex(base + delta, opts);
  return true;
}

function bindHomeHeroCarousel(root) {
  const carousel = root?.querySelector('.home-hero-carousel');
  if (!carousel || homeHeroItems.length < 2) return;

  carousel.querySelectorAll('[data-home-hero-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      shiftHomeHero(Number(btn.dataset.homeHeroDir) || 1, { focusPlay: false });
    });
  });

  carousel.querySelectorAll('[data-home-hero-index]').forEach((dot) => {
    dot.addEventListener('click', () => {
      setHomeHeroIndex(Number(dot.dataset.homeHeroIndex) || 0, { focusPlay: true });
    });
  });

  // Pointer swipe on the hero stage (mouse / touch) — ignore UI controls.
  let pointerId = null;
  let startX = 0;
  let tracking = false;
  const onDown = (event) => {
    if (event.button != null && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button, a, input')) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    tracking = true;
    try {
      carousel.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  };
  const onUp = (event) => {
    if (!tracking || (pointerId != null && event.pointerId !== pointerId)) return;
    tracking = false;
    const dx = event.clientX - startX;
    if (Math.abs(dx) > 56) shiftHomeHero(dx < 0 ? 1 : -1, { focusPlay: false });
    pointerId = null;
  };
  const onCancel = () => {
    tracking = false;
    pointerId = null;
  };
  carousel.addEventListener('pointerdown', onDown);
  carousel.addEventListener('pointerup', onUp);
  carousel.addEventListener('pointercancel', onCancel);
}

async function showHome() {
  if (isProfileGateOpen() || profileSelectionPending) return;
  setActiveNav('home');
  stopDownloadRefresh();
  const data = await fetchJson('/api/tv/home');
  updateNavDownloadAlert(data.downloading || []);
  homeHeroItems = Array.isArray(data.heroes) && data.heroes.length
    ? data.heroes.slice(0, 10)
    : data.hero
      ? [data.hero]
      : [];
  homeHeroIndex = 0;
  const heroHtml = renderHomeHeroCarousel(homeHeroItems);

  screen.innerHTML = heroHtml + renderRows(data.rows);
  bindHeroActions(screen);
  bindContinueWatchingRemove(screen);
  bindHomeHeroCarousel(screen);
  syncHomeHeroChrome();
  if (homeHeroItems[0]) {
    void enrichHeroBranding(homeHeroItems[0], screen.querySelector('.home-hero-slide-host'), {
      isStillCurrent: () => homeHeroItems[homeHeroIndex] === homeHeroItems[0],
    });
    if (homeHeroItems[1]) {
      void enrichHeroBranding(homeHeroItems[1], null, {
        isStillCurrent: () => homeHeroItems[homeHeroIndex] === homeHeroItems[1],
      });
    }
  }
  window.scrollTo(0, 0);
  const homeNav = document.querySelector('.menu-item[data-nav="home"]');
  if (homeNav instanceof HTMLElement) {
    homeNav.focus({ preventScroll: true });
  } else {
    focusFirst();
  }

  if ((data.downloading || []).length) {
    startDownloadRefresh(async () => {
      if (currentNav !== 'home') return;
      try {
        const next = await fetchJson('/api/tv/downloads');
        const items = next.items || [];
        // Update progress bars & remove cancelled/vanished cards in-place without stealing focus!
        updateDownloadCardsInPlace(items);
        if (!items.length) {
          stopDownloadRefresh();
          return;
        }
      } catch {
        /* ignore transient refresh errors */
      }
    });
  }

  scheduleHomeHeroRefresh();
}

let activeTrailerClips = [];
let activeTrailerIndex = 0;
let activeTrailerTitle = '';
let activeTrailerPlaylist = null; // Array of LatestTrailerItem when playing from Latest Trailers
let activeTrailerPlaylistIndex = 0;
let trailerReturnFocus = null;
let activeTrailerMeta = null;
let activeTrailerWishlist = null;
let trailerWishlistBusy = false;
let cachedLatestTrailers = [];
let trailerIsPaused = false;
let trailerIsMuted = false;
let trailerIsFullscreen = false;
let trailerAutoNext = true;
let trailerEndedGuardTs = 0;

function isTrailerOpen() {
  return Boolean(trailerShell && !trailerShell.classList.contains('hidden'));
}

function sendTrailerPlayerCommand(func, args = []) {
  try {
    trailerFrame?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func, args }),
      '*',
    );
  } catch {
    /* ignore cross-origin postMessage errors */
  }
}

function subscribeTrailerEvents() {
  try {
    trailerFrame?.contentWindow?.postMessage(
      JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }),
      '*',
    );
  } catch {
    /* ignore */
  }
}

function buildCleanTrailerEmbedUrl(clip) {
  if (clip?.key) {
    const origin = encodeURIComponent(window.location.origin);
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(clip.key)}?autoplay=1&controls=0&fs=0&iv_load_policy=3&rel=0&modestbranding=1&playsinline=1&enablejsapi=1&origin=${origin}`;
  }
  return clip?.embedUrl || 'about:blank';
}

/** Trailer hero billboard — longer than Home clips to allow YouTube load time. */
const TRAILER_HERO_PREVIEW_MS = 10000;

/** Muted autoplay billboard for Latest Trailers hero (unmutes if speaker pref is on). */
function buildTrailerHeroBillboardUrl(clip) {
  if (!clip?.key) return '';
  const origin = encodeURIComponent(window.location.origin);
  const key = encodeURIComponent(clip.key);
  return (
    `https://www.youtube-nocookie.com/embed/${key}` +
    `?autoplay=1&mute=1&controls=0&fs=0&iv_load_policy=3&rel=0&modestbranding=1` +
    `&playsinline=1&enablejsapi=1&origin=${origin}`
  );
}

let trailerHeroBillboardTimer = null;
let trailerHeroBillboardEndTimer = null;
let trailerHeroBillboardRevealed = false;

function teardownTrailerHeroBillboard() {
  if (trailerHeroBillboardTimer) {
    window.clearTimeout(trailerHeroBillboardTimer);
    trailerHeroBillboardTimer = null;
  }
  if (trailerHeroBillboardEndTimer) {
    window.clearTimeout(trailerHeroBillboardEndTimer);
    trailerHeroBillboardEndTimer = null;
  }
  trailerHeroBillboardRevealed = false;
  sendTrailerHeroCommand('pauseVideo');
  const host = document.getElementById('hero-trailer-billboard');
  const frame = document.getElementById('hero-trailer-frame');
  if (frame) frame.src = 'about:blank';
  host?.classList.remove('is-visible');
}

function heroBillboardNavActive() {
  return currentNav === 'trailers' || currentNav === 'streaming' || currentNav === 'cinema';
}

function mountTrailerHeroBillboard(clip) {
  teardownTrailerHeroBillboard();
  if (prefersReducedMotion()) return;
  const host = document.getElementById('hero-trailer-billboard');
  const frame = document.getElementById('hero-trailer-frame');
  const url = buildTrailerHeroBillboardUrl(clip);
  if (!host || !frame || !url) return;

  // Defer iframe load so the trailers page paints first (backdrop + UI stay snappy).
  trailerHeroBillboardTimer = window.setTimeout(() => {
    trailerHeroBillboardTimer = null;
    if (!host.isConnected || !heroBillboardNavActive()) return;
    frame.src = url;
    const reveal = () => {
      if (trailerHeroBillboardRevealed || !host.isConnected || !heroBillboardNavActive()) return;
      trailerHeroBillboardRevealed = true;
      host.classList.add('is-visible');
      // Apply remembered speaker setting after YouTube accepts the player.
      window.setTimeout(() => applyHeroPreviewSoundPref(), 700);
      // Match Home/Movies hero preview length — then fade back to the still.
      trailerHeroBillboardEndTimer = window.setTimeout(() => {
        trailerHeroBillboardEndTimer = null;
        if (!host.isConnected || !heroBillboardNavActive()) return;
        sendTrailerHeroCommand('mute');
        sendTrailerHeroCommand('pauseVideo');
        host.classList.remove('is-visible');
        window.setTimeout(() => {
          if (frame.isConnected) frame.src = 'about:blank';
        }, 750);
      }, TRAILER_HERO_PREVIEW_MS);
    };
    frame.addEventListener('load', reveal, { once: true });
    // Fallback reveal if load event is flaky on some WebViews.
    window.setTimeout(reveal, 1800);
  }, 450);
}

const TRAILER_ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>',
  expand: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>',
  compress: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z"/></svg>',
  mute: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a3.5 3.5 0 0 0-1.5-2.9v5.8A3.5 3.5 0 0 0 15.5 12z"/></svg>',
  unmute: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm12.5 3l2.1-2.1 1.4 1.4-2.1 2.1 2.1 2.1-1.4 1.4-2.1-2.1-2.1 2.1-1.4-1.4 2.1-2.1-2.1-2.1 1.4-1.4 2.1 2.1z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M6 18l8.5-6L6 6v12zm9-12v12h2V6h-2z"/></svg>',
};

function syncTrailerControlLabels() {
  if (trailerPlayToggle) {
    const playLabel = trailerIsPaused ? 'Play' : 'Pause';
    trailerPlayToggle.innerHTML = trailerIsPaused
      ? `${TRAILER_ICONS.play}<span>Play</span>`
      : `${TRAILER_ICONS.pause}<span>Pause</span>`;
    trailerPlayToggle.setAttribute('aria-label', playLabel);
    trailerPlayToggle.title = playLabel;
  }
  if (trailerMuteToggle) {
    const muteLabel = trailerIsMuted ? 'Unmute' : 'Mute';
    trailerMuteToggle.innerHTML = trailerIsMuted ? TRAILER_ICONS.unmute : TRAILER_ICONS.mute;
    trailerMuteToggle.setAttribute('aria-label', muteLabel);
    trailerMuteToggle.title = muteLabel;
  }
  if (trailerFullscreenToggle) {
    const fsLabel = trailerIsFullscreen ? 'Exit Full Screen' : 'Full Screen';
    trailerFullscreenToggle.innerHTML = trailerIsFullscreen
      ? TRAILER_ICONS.compress
      : TRAILER_ICONS.expand;
    trailerFullscreenToggle.setAttribute('aria-label', fsLabel);
    trailerFullscreenToggle.title = fsLabel;
  }
  if (trailerShell) {
    trailerShell.classList.toggle('is-fullscreen', trailerIsFullscreen);
  }
}

function applyTrailerMeta(title, meta = {}) {
  activeTrailerTitle = title || 'Trailer';
  activeTrailerMeta = {
    mediaType: meta.mediaType === 'series' ? 'series' : 'movie',
    tmdbId: Number(meta.tmdbId) || null,
    libraryId: Number(meta.libraryId) || null,
    title: title || 'Trailer',
    year: meta.year != null && Number.isFinite(Number(meta.year)) ? Number(meta.year) : null,
    posterUrl: meta.posterUrl || null,
    overview: meta.overview || null,
  };
  if (trailerKindPill) {
    const kindText =
      meta.mediaType === 'series'
        ? 'TV Series Trailer'
        : meta.mediaType === 'movie'
          ? 'Movie Trailer'
          : 'Official Trailer';
    trailerKindPill.textContent = kindText;
  }
  if (trailerPoster) {
    if (meta.posterUrl) {
      trailerPoster.src = meta.posterUrl;
      trailerPoster.alt = activeTrailerTitle;
      trailerPoster.hidden = false;
    } else {
      trailerPoster.hidden = true;
      trailerPoster.removeAttribute('src');
    }
  }
  if (trailerMeta) {
    const bits = [
      meta.year,
      meta.releaseDate && !meta.year ? meta.releaseDate : null,
      meta.genres,
      meta.runtimeMinutes ? `${meta.runtimeMinutes} min` : null,
      meta.rating != null ? `★ ${meta.rating}` : null,
      trailerStarringLine({ starring: meta.starring }),
    ].filter(Boolean);
    trailerMeta.textContent = bits.join(' · ');
  }
  if (trailerOverview) {
    trailerOverview.textContent = meta.overview || 'No synopsis available for this title yet.';
  }
  if (trailerCast) {
    const names = (Array.isArray(meta.cast) ? meta.cast : [])
      .map((c) => (c && c.name ? String(c.name).trim() : ''))
      .filter(Boolean)
      .slice(0, 3);
    if (names.length) {
      trailerCast.textContent = `Starring ${names.join(', ')}`;
      trailerCast.hidden = false;
    } else {
      trailerCast.textContent = '';
      trailerCast.hidden = true;
    }
  }
  void syncTrailerWishlistButton();
}

function setTrailerWishlistButtonState(state, { label, title } = {}) {
  if (!trailerWishlistBtn) return;
  trailerWishlistBtn.classList.remove('is-watching', 'is-ready', 'is-library');
  trailerWishlistBtn.disabled = false;
  trailerWishlistBtn.hidden = false;
  if (state) trailerWishlistBtn.classList.add(state);
  if (state === 'is-library') trailerWishlistBtn.disabled = true;
  trailerWishlistBtn.textContent = label || 'Add to Downloads';
  trailerWishlistBtn.setAttribute('aria-label', title || label || 'Add to download wishlist');
  trailerWishlistBtn.title = title || label || 'Add to download wishlist';
}

function hideTrailerWishlistButton() {
  if (!trailerWishlistBtn) return;
  const hadFocus = document.activeElement === trailerWishlistBtn;
  trailerWishlistBtn.hidden = true;
  trailerWishlistBtn.disabled = true;
  trailerWishlistBtn.classList.remove('is-watching', 'is-ready', 'is-library');
  // Keep remote focus on a live control when the wishlist button disappears mid-trailer.
  if (hadFocus) {
    (trailerMuteToggle || trailerPlayToggle || trailerFullscreenToggle || trailerBack)?.focus();
  }
}

async function syncTrailerWishlistButton() {
  if (!trailerWishlistBtn) return;
  const meta = activeTrailerMeta;
  activeTrailerWishlist = null;
  if (!meta?.tmdbId) {
    hideTrailerWishlistButton();
    return;
  }
  // Library titles: hide entirely so D-pad never lands on a dead control.
  if (meta.libraryId) {
    hideTrailerWishlistButton();
    return;
  }
  try {
    const data = await fetchJson(
      `/api/tv/download-wishlist/status?mediaType=${encodeURIComponent(meta.mediaType)}&tmdbId=${meta.tmdbId}`,
    );
    // Trailer may have advanced while the status request was in flight.
    if (activeTrailerMeta !== meta) return;
    const item = data.item || null;
    activeTrailerWishlist = item;
    if (item?.inLibrary) {
      hideTrailerWishlistButton();
      return;
    }
    if (item?.status === 'ready') {
      setTrailerWishlistButtonState('is-ready', {
        label: 'Ready — Download',
        title: item.matchName
          ? `Download ${item.matchName}`
          : 'A proper release is ready — download now',
      });
      return;
    }
    if (item?.status === 'watching' || item?.status === 'queued') {
      setTrailerWishlistButtonState('is-watching', {
        label: 'On wishlist',
        title: 'Watching for a WEB-DL / WEBRip / BluRay release — select to remove',
      });
      return;
    }
    setTrailerWishlistButtonState('', {
      label: 'Add to Downloads',
      title: 'Add to download wishlist',
    });
  } catch {
    if (activeTrailerMeta !== meta) return;
    setTrailerWishlistButtonState('', {
      label: 'Add to Downloads',
      title: 'Add to download wishlist',
    });
  }
}

async function handleTrailerWishlistAction() {
  if (!trailerWishlistBtn || trailerWishlistBusy || trailerWishlistBtn.hidden) return;
  const meta = activeTrailerMeta;
  if (!meta?.tmdbId || meta.libraryId) return;
  if (trailerWishlistBtn.classList.contains('is-library')) return;

  trailerWishlistBusy = true;
  trailerWishlistBtn.disabled = true;
  try {
    if (activeTrailerWishlist?.status === 'ready') {
      trailerWishlistBtn.textContent = 'Starting…';
      await tvMutatingFetch(`/api/tv/download-wishlist/${activeTrailerWishlist.id}/download`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      setTrailerWishlistButtonState('is-watching', {
        label: 'Queued',
        title: 'Download started — check the Downloading row on Home',
      });
      // Refresh Home download chip if visible.
      try {
        const next = await fetchJson('/api/tv/downloads');
        updateNavDownloadAlert(next.items || []);
      } catch {
        /* ignore */
      }
      return;
    }

    if (activeTrailerWishlist?.status === 'watching' || activeTrailerWishlist?.status === 'queued') {
      trailerWishlistBtn.textContent = 'Removing…';
      await tvMutatingFetch(`/api/tv/download-wishlist/${activeTrailerWishlist.id}`, {
        method: 'DELETE',
      });
      activeTrailerWishlist = null;
      setTrailerWishlistButtonState('', {
        label: 'Add to Downloads',
        title: 'Add to download wishlist',
      });
      return;
    }

    trailerWishlistBtn.textContent = 'Adding…';
    const data = await tvMutatingFetch('/api/tv/download-wishlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaType: meta.mediaType,
        tmdbId: meta.tmdbId,
        title: meta.title,
        year: meta.year,
        posterUrl: meta.posterUrl,
        libraryId: meta.libraryId,
      }),
    });
    activeTrailerWishlist = data.item || null;
    if (activeTrailerWishlist?.status === 'ready') {
      setTrailerWishlistButtonState('is-ready', {
        label: 'Ready — Download',
        title: 'A proper release is ready — download now',
      });
    } else {
      setTrailerWishlistButtonState('is-watching', {
        label: 'On wishlist',
        title: 'Watching for a WEB-DL / WEBRip / BluRay release — select to remove',
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Wishlist update failed';
    trailerWishlistBtn.textContent = message.slice(0, 28);
    window.setTimeout(() => {
      void syncTrailerWishlistButton();
    }, 1800);
  } finally {
    trailerWishlistBusy = false;
    if (
      trailerWishlistBtn &&
      !trailerWishlistBtn.hidden &&
      !trailerWishlistBtn.classList.contains('is-library') &&
      trailerWishlistBtn.textContent !== 'Queued'
    ) {
      trailerWishlistBtn.disabled = false;
    }
  }
}

function hasNextTrailerTarget() {
  if (activeTrailerPlaylist && activeTrailerPlaylist.length > 1) return true;
  return activeTrailerClips.length > 1;
}

function renderActiveTrailerClip() {
  const clip = activeTrailerClips[activeTrailerIndex];
  if (!clip || !trailerFrame) return;
  trailerIsPaused = false;
  syncTrailerControlLabels();
  if (trailerTitle) {
    trailerTitle.textContent = activeTrailerTitle;
  }
  if (trailerClipLabel) {
    if (activeTrailerPlaylist && activeTrailerPlaylist.length > 1) {
      trailerClipLabel.textContent = `${clip.name || 'Official Trailer'} · Trailer ${activeTrailerPlaylistIndex + 1} of ${activeTrailerPlaylist.length} · Auto-Next ON`;
    } else {
      const counter =
        activeTrailerClips.length > 1
          ? ` (${activeTrailerIndex + 1} of ${activeTrailerClips.length}) · Auto-Next ON`
          : '';
      trailerClipLabel.textContent = `${clip.name || 'Official Trailer'}${counter}`;
    }
  }
  if (trailerNext) {
    const canNext = hasNextTrailerTarget();
    trailerNext.hidden = !canNext;
    const nextLabel =
      activeTrailerPlaylist && activeTrailerPlaylist.length > 1 ? 'Next Trailer' : 'Next Clip';
    trailerNext.innerHTML = TRAILER_ICONS.next;
    trailerNext.setAttribute('aria-label', nextLabel);
    trailerNext.title = nextLabel;
  }
  trailerFrame.src = buildCleanTrailerEmbedUrl(clip);
}

function advanceToNextTrailer() {
  if (activeTrailerPlaylist && activeTrailerPlaylist.length > 1) {
    activeTrailerPlaylistIndex = (activeTrailerPlaylistIndex + 1) % activeTrailerPlaylist.length;
    const item = activeTrailerPlaylist[activeTrailerPlaylistIndex];
    if (!item) return;
    const clips = item.clips && item.clips.length ? item.clips : [item.trailer];
    activeTrailerClips = clips;
    activeTrailerIndex = 0;
    applyTrailerMeta(item.title, {
      mediaType: item.mediaType,
      tmdbId: item.tmdbId,
      libraryId: item.libraryId,
      posterUrl: item.posterUrl,
      year: item.year,
      releaseDate: item.releaseDate,
      overview: item.overview,
      cast: item.cast,
      starring:
        item.starring ||
        (Array.isArray(item.cast)
          ? item.cast.map((c) => (c && c.name ? String(c.name).trim() : '')).filter(Boolean)
          : undefined),
    });
    renderActiveTrailerClip();
    return;
  }

  if (activeTrailerClips.length > 1) {
    activeTrailerIndex = (activeTrailerIndex + 1) % activeTrailerClips.length;
    renderActiveTrailerClip();
  }
}

function openTrailerClips(title, clips, meta = {}, playlist = null, playlistIndex = 0) {
  if (!trailerShell || !trailerFrame || !Array.isArray(clips) || !clips.length) return;
  trailerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  activeTrailerPlaylist = Array.isArray(playlist) && playlist.length > 1 ? playlist : null;
  activeTrailerPlaylistIndex = playlistIndex || 0;
  activeTrailerClips = clips;
  activeTrailerIndex = 0;
  trailerIsFullscreen = false;
  trailerIsMuted = false;

  applyTrailerMeta(title, meta);

  trailerShell.classList.remove('hidden');
  trailerShell.setAttribute('aria-hidden', 'false');
  renderActiveTrailerClip();
  (trailerPlayToggle || trailerBack)?.focus();
}

function closeTrailer() {
  if (!trailerShell || !trailerFrame) return;
  trailerFrame.src = 'about:blank';
  trailerIsFullscreen = false;
  trailerShell.classList.remove('is-fullscreen');
  trailerShell.classList.add('hidden');
  trailerShell.setAttribute('aria-hidden', 'true');
  activeTrailerClips = [];
  activeTrailerPlaylist = null;
  activeTrailerMeta = null;
  activeTrailerWishlist = null;
  hideTrailerWishlistButton();
  if (trailerReturnFocus && document.contains(trailerReturnFocus)) {
    trailerReturnFocus.focus();
  }
  trailerReturnFocus = null;
}

async function playTrailerForMedia(kind, id, title, triggerBtn = null, itemMeta = null) {
  teardownHeroPreview();
  const originalHtml = triggerBtn ? triggerBtn.innerHTML : null;
  if (triggerBtn) {
    triggerBtn.disabled = true;
    triggerBtn.textContent = 'Loading trailer…';
  }
  try {
    const trailerEndpoint =
      kind === 'series' ? `/api/tv/series/${id}/trailers` : `/api/tv/movies/${id}/trailers`;
    const detailEndpoint = kind === 'series' ? `/api/tv/series/${id}` : `/api/tv/movies/${id}`;
    const [trailerData, fetchedDetail] = await Promise.all([
      fetchJson(trailerEndpoint),
      itemMeta ? Promise.resolve(itemMeta) : fetchJson(detailEndpoint).catch(() => null),
    ]);
    const clips = trailerData.items || [];
    if (!clips.length) {
      if (triggerBtn) {
        triggerBtn.textContent = 'No trailer found';
        window.setTimeout(() => {
          if (originalHtml !== null) triggerBtn.innerHTML = originalHtml;
          triggerBtn.disabled = false;
        }, 2200);
      }
      return;
    }
    if (triggerBtn) {
      if (originalHtml !== null) triggerBtn.innerHTML = originalHtml;
      triggerBtn.disabled = false;
    }
    openTrailerClips(title, clips, {
      mediaType: kind,
      tmdbId: fetchedDetail?.tmdbId || null,
      libraryId: id,
      posterUrl: fetchedDetail?.posterUrl || null,
      year: fetchedDetail?.year || null,
      genres: fetchedDetail?.genres || null,
      runtimeMinutes: fetchedDetail?.runtimeMinutes || null,
      rating: fetchedDetail?.rating ?? null,
      overview: fetchedDetail?.overview || null,
    });
  } catch {
    if (triggerBtn) {
      triggerBtn.textContent = 'Trailer unavailable';
      window.setTimeout(() => {
        if (originalHtml !== null) triggerBtn.innerHTML = originalHtml;
        triggerBtn.disabled = false;
      }, 2200);
    }
  }
}

function trailerStarringLine(item) {
  const names = Array.isArray(item?.starring)
    ? item.starring.map((n) => String(n || '').trim()).filter(Boolean)
    : [];
  if (!names.length) return '';
  return `Starring ${names.slice(0, 3).join(', ')}`;
}

function trailerCardHtml(item, idx) {
  const art = item.backdropUrl || item.posterUrl || '';
  const kindLabel = item.mediaType === 'series' ? 'TV Series' : 'Movie';
  const badgeLabel = item.trailer?.official ? `Official ${item.trailer.type || 'Trailer'}` : (item.trailer?.type || 'Trailer');
  const subBits = [kindLabel, item.year, item.trailer?.name].filter(Boolean).join(' · ');
  const starring = trailerStarringLine(item);
  return `
    <button class="trailer-card" type="button" data-latest-trailer-idx="${idx}" tabindex="0">
      <div class="trailer-card-frame">
        ${art ? `<img src="${escapeHtml(art)}" alt="${escapeHtml(item.title)}" loading="lazy" />` : ''}
        <div class="trailer-card-shade"></div>
        <span class="trailer-card-badge">${escapeHtml(badgeLabel)}</span>
        <span class="trailer-card-play" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
        </span>
        <div class="trailer-card-title">${escapeHtml(item.title)}</div>
      </div>
      <div class="trailer-card-sub">${escapeHtml(subBits)}</div>
      ${starring ? `<div class="trailer-card-cast">${escapeHtml(starring)}</div>` : ''}
    </button>
  `;
}

function openLatestTrailerItem(items, idx) {
  const item = items[idx];
  if (!item) return;
  const clips = item.clips && item.clips.length ? item.clips : [item.trailer];
  openTrailerClips(
    item.title,
    clips,
    {
      mediaType: item.mediaType,
      tmdbId: item.tmdbId,
      libraryId: item.libraryId,
      posterUrl: item.posterUrl,
      year: item.year,
      releaseDate: item.releaseDate,
      overview: item.overview,
      cast: item.cast,
      starring:
        item.starring ||
        (Array.isArray(item.cast)
          ? item.cast.map((c) => (c && c.name ? String(c.name).trim() : '')).filter(Boolean)
          : undefined),
    },
    items,
    idx,
  );
}

async function playTrailerForTmdbCard(button) {
  if (!(button instanceof HTMLElement)) return;
  const tmdbId = Number(button.dataset.trailerTmdbId);
  const mediaType = button.dataset.trailerTmdbType === 'series' ? 'series' : 'movie';
  const title = button.dataset.trailerTitle || 'Trailer';
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return;

  const caption = button.querySelector('.poster-caption span');
  const originalCaption = caption?.textContent || '';
  button.disabled = true;
  if (caption) caption.textContent = 'Loading trailer…';
  try {
    const data = await fetchJson(`/api/tv/trailers/tmdb/${mediaType}/${tmdbId}`);
    const clips = data.items || [];
    if (!clips.length) {
      if (caption) caption.textContent = 'No trailer found';
      window.setTimeout(() => {
        button.disabled = false;
        if (caption) caption.textContent = originalCaption;
      }, 1800);
      return;
    }
    button.disabled = false;
    if (caption) caption.textContent = originalCaption;
    const yearRaw = Number(button.dataset.trailerYear);
    const catalogItem = findTmdbCatalogItem(tmdbId, mediaType);
    openTrailerClips(title, clips, {
      mediaType,
      tmdbId,
      libraryId: null,
      posterUrl: button.dataset.trailerPoster || catalogItem?.posterUrl || null,
      year: Number.isFinite(yearRaw) && yearRaw > 0 ? yearRaw : catalogItem?.year || null,
      overview: button.dataset.trailerOverview || catalogItem?.overview || null,
      cast: catalogItem?.cast,
    });
  } catch {
    if (caption) caption.textContent = 'Trailer unavailable';
    window.setTimeout(() => {
      button.disabled = false;
      if (caption) caption.textContent = originalCaption;
    }, 1800);
  }
}

function bindLatestTrailerCards(root, items) {
  root.querySelectorAll('[data-latest-trailer-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.latestTrailerIdx);
      if (!Number.isFinite(idx)) return;
      openLatestTrailerItem(items, idx);
    });
  });
  // More Info fallback when the title is not in the local library — opens the trailer
  // modal (synopsis + play) instead of a dead catalogue detail page.
  root.querySelectorAll('[data-latest-trailer-info-idx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.latestTrailerInfoIdx);
      if (!Number.isFinite(idx)) return;
      openLatestTrailerItem(items, idx);
    });
  });
}

let cachedStreaming = { region: '', rails: [] };
/** Default service on the Streaming page — Netflix when available. */
let streamingFocusProvider = 'netflix';
let streamingHeroItems = [];
let streamingHeroIndex = 0;
let streamingHeroPendingIndex = null;
let streamingHeroSwapTimer = 0;
let streamingHeroMeta = { providerKey: 'netflix', providerName: 'Netflix' };

const STREAMING_SHORT_NAMES = {
  netflix: 'Netflix',
  prime: 'Prime',
  apple: 'Apple TV+',
  disney: 'Disney+',
  max: 'Max',
};

/** Fire TV package names — verified against common Fire OS builds. */
const STREAMING_FIRE_PACKAGES = {
  netflix: 'com.netflix.ninja',
  prime: 'com.amazon.avod.thirdpartyclient',
  disney: 'com.disney.disneyplus',
  apple: 'com.apple.atve.amazon.appletv',
  max: 'com.wbd.stream',
};

async function ensureStreamingCache({ force = false } = {}) {
  if (!force && cachedStreaming.rails.length) return cachedStreaming;
  const data = await fetchJson('/api/tv/streaming');
  cachedStreaming = {
    region: String(data.region || 'US'),
    rails: Array.isArray(data.rails) ? data.rails : [],
  };
  return cachedStreaming;
}

function streamingShortName(railOrKey) {
  if (typeof railOrKey === 'string') {
    return STREAMING_SHORT_NAMES[railOrKey] || railOrKey || 'Service';
  }
  const key = String(railOrKey?.providerKey || '');
  return STREAMING_SHORT_NAMES[key] || railOrKey?.providerName || key || 'Service';
}

function resolveStreamingFocus(rails, requested) {
  const keys = (rails || []).map((rail) => rail.providerKey);
  if (requested === 'all') return 'all';
  if (requested && keys.includes(requested)) return requested;
  if (keys.includes('netflix')) return 'netflix';
  return keys[0] || 'all';
}

function pickStreamingHeroRail(rails, focus) {
  if (!rails?.length) return null;
  if (focus === 'all') {
    return rails.find((rail) => rail.providerKey === 'netflix') || rails[0];
  }
  return rails.find((rail) => rail.providerKey === focus) || rails[0];
}

function canLaunchStreamingNative() {
  return Boolean(
    window.NewflixNative && typeof window.NewflixNative.launchStreamingApp === 'function',
  );
}

async function resolveStreamingDeepLink(providerKey, title, { tmdbId = null, year = null } = {}) {
  const params = new URLSearchParams();
  params.set('provider', String(providerKey || ''));
  params.set('title', String(title || ''));
  if (tmdbId) params.set('tmdbId', String(tmdbId));
  if (year) params.set('year', String(year));
  try {
    const data = await fetchJson(`/api/tv/streaming/deep-link?${params.toString()}`);
    return typeof data?.deepLink === 'string' ? data.deepLink.trim() : '';
  } catch {
    return '';
  }
}

function invokeStreamingNative(providerKey, deepLink) {
  const pkg = STREAMING_FIRE_PACKAGES[providerKey] || '';
  try {
    window.NewflixNative.launchStreamingApp(String(providerKey), deepLink || '');
    return true;
  } catch {
    try {
      if (pkg) {
        window.NewflixNative.launchStreamingApp(pkg, deepLink || '');
        return true;
      }
    } catch {
      /* native missing or rejected */
    }
    return false;
  }
}

/** Open Netflix/Prime on Fire TV. Resolves a play deep link when possible; never uses web search URLs. */
async function launchStreamingApp(providerKey, title, meta = {}) {
  if (!providerKey || !canLaunchStreamingNative()) return false;
  const tmdbId = Number(meta.tmdbId) || null;
  const year = Number(meta.year) || null;
  let deepLink = '';
  try {
    deepLink = await resolveStreamingDeepLink(providerKey, title, { tmdbId, year });
  } catch {
    deepLink = '';
  }
  return invokeStreamingNative(providerKey, deepLink);
}

function streamingServicePillHtml(rail, { active = false } = {}) {
  const key = String(rail.providerKey || '');
  const name = streamingShortName(rail);
  return `
    <button class="category-overlay-control category-overlay-toggle${active ? ' is-active' : ''}" type="button"
      data-streaming-focus="${escapeHtml(key)}" tabindex="0"
      aria-pressed="${active ? 'true' : 'false'}"
      title="${escapeHtml(name)} Top 10">
      <span class="category-overlay-dot" aria-hidden="true"></span>
      <span>${escapeHtml(name)}</span>
    </button>`;
}

function streamingAllServicesPillHtml({ active = false } = {}) {
  return `
    <button class="category-overlay-control category-overlay-toggle${active ? ' is-active' : ''}" type="button"
      data-streaming-focus="all" tabindex="0"
      aria-pressed="${active ? 'true' : 'false'}"
      title="All streaming Top 10 rails">
      <span class="category-overlay-dot" aria-hidden="true"></span>
      <span>All Services</span>
    </button>`;
}

function bindStreamingServiceCards(root) {
  root?.querySelectorAll('[data-streaming-focus]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', () => {
      const focus = button.dataset.streamingFocus || 'netflix';
      void showStreamingHub({ focusProvider: focus, restoreFocusKey: focus });
    });
  });
}

function renderStreamingTop10Rows(rails) {
  return (rails || [])
    .filter((rail) => rail?.items?.length)
    .map((rail) => {
      const providerSlug = String(rail.providerKey || 'service').replace(/[^a-z0-9-]/gi, '');
      const shortName = streamingShortName(rail);
      return `
        <section class="row row-streaming row-streaming-${providerSlug}" data-streaming-rail="${escapeHtml(rail.providerKey || '')}">
          <div class="row-heading">
            <h2 class="row-title">${escapeHtml(shortName)} Top 10</h2>
            <span class="row-pill row-pill-soft">Top 10</span>
          </div>
          <div class="rail rail-streaming-top10">
            ${rail.items.map((item) => posterButton(item)).join('')}
          </div>
        </section>`;
    })
    .join('');
}

function renderStreamingHero(item, providerKey, providerName) {
  if (!item) return '';
  const heroArtUrl = item.backdropUrl
    ? String(item.backdropUrl).replace('/t/p/w780/', '/t/p/w1280/')
    : null;
  const soundOn = isIntroSoundEnabled();
  const watchLabel = `Watch on ${providerName}`;
  const title = displayTitle(item.title);
  return `
    <section class="hero ${heroArtUrl ? 'has-backdrop' : 'poster-only'} streaming-hero">
      ${
        heroArtUrl
          ? `<div class="hero-art" style="background-image:url('${escapeHtml(heroArtUrl)}')"></div>`
          : `<div class="hero-art hero-art-fallback"></div>
             <div class="hero-side-poster">${posterMarkup(item)}</div>`
      }
      <div id="hero-trailer-billboard" class="hero-trailer-billboard" aria-hidden="true">
        <iframe id="hero-trailer-frame" title="Trailer preview" allow="autoplay; encrypted-media" allowfullscreen tabindex="-1"></iframe>
      </div>
      <div class="hero-copy">
        ${heroBrandMarkup(item, title)}
        <div class="hero-cast-slot">${heroCastMarkup(item.cast)}</div>
        ${
          item.overview
            ? `<p class="hero-overview">${escapeHtml(truncateHeroOverview(item.overview))}</p>`
            : '<p class="hero-overview">No plot summary available yet.</p>'
        }
        <div class="hero-actions">
          <button class="btn btn-primary" type="button"
            data-streaming-launch="${escapeHtml(providerKey)}"
            data-streaming-title="${escapeHtml(title)}"
            data-streaming-tmdb="${escapeHtml(String(item.tmdbId || ''))}"
            data-streaming-year="${escapeHtml(String(item.year || ''))}"
            tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
            ${escapeHtml(watchLabel)}
          </button>
          <button class="btn btn-secondary" type="button"
            data-trailer-tmdb-type="movie"
            data-trailer-tmdb-id="${escapeHtml(String(item.tmdbId || ''))}"
            data-trailer-title="${escapeHtml(title)}"
            data-trailer-year="${escapeHtml(String(item.year || ''))}"
            data-trailer-poster="${escapeHtml(item.posterUrl || '')}"
            data-trailer-overview="${escapeHtml(item.overview || '')}"
            tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/></svg>
            Trailer
          </button>
          <button class="btn btn-secondary" type="button"
            data-streaming-wishlist-tmdb="${escapeHtml(String(item.tmdbId || ''))}"
            data-streaming-wishlist-title="${escapeHtml(title)}"
            data-streaming-wishlist-year="${escapeHtml(String(item.year || ''))}"
            data-streaming-wishlist-poster="${escapeHtml(item.posterUrl || '')}"
            tabindex="0">
            Add to Downloads
          </button>
          ${heroMuteButtonHtml(soundOn)}
        </div>
      </div>
    </section>`;
}

function renderStreamingHeroCarousel(items, providerKey, providerName, startIndex = 0) {
  if (!items.length) return '';
  const multi = items.length > 1;
  const safeIndex = Math.max(0, Math.min(startIndex, items.length - 1));
  const dots = multi
    ? `<div class="streaming-hero-dots" role="tablist" tabindex="0" aria-label="Streaming titles — Left and Right to browse">
        ${items
          .map(
            (_, i) =>
              `<button type="button" class="streaming-hero-dot${i === safeIndex ? ' is-active' : ''}" data-streaming-hero-index="${i}" role="tab" aria-selected="${i === safeIndex ? 'true' : 'false'}" tabindex="-1" aria-label="Title ${i + 1} of ${items.length}"></button>`,
          )
          .join('')}
      </div>`
    : '';
  const nav = multi
    ? `<button type="button" class="streaming-hero-nav streaming-hero-prev" data-streaming-hero-dir="-1" tabindex="-1" aria-label="Previous streaming title">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
       </button>
       <button type="button" class="streaming-hero-nav streaming-hero-next" data-streaming-hero-dir="1" tabindex="-1" aria-label="Next streaming title">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
       </button>`
    : '';
  return `
    <div class="streaming-hero-carousel${multi ? ' is-multi' : ''}" data-streaming-hero-count="${items.length}">
      <div class="streaming-hero-slide-host">
        ${renderStreamingHero(items[safeIndex], providerKey, providerName)}
      </div>
      ${nav}
      ${dots}
    </div>`;
}

function syncStreamingHeroChrome() {
  const carousel = screen?.querySelector('.streaming-hero-carousel');
  if (!carousel || !streamingHeroItems.length) return;
  const displayIdx = streamingHeroPendingIndex ?? streamingHeroIndex;
  carousel.querySelectorAll('.streaming-hero-dot').forEach((dot, i) => {
    const active = i === displayIdx;
    dot.classList.toggle('is-active', active);
    dot.setAttribute('aria-selected', active ? 'true' : 'false');
    dot.tabIndex = -1;
  });
  const prev = carousel.querySelector('.streaming-hero-prev');
  const next = carousel.querySelector('.streaming-hero-next');
  if (prev) prev.disabled = streamingHeroItems.length < 2;
  if (next) next.disabled = streamingHeroItems.length < 2;
}

function focusStreamingHeroPlay() {
  const play = screen?.querySelector('.streaming-hero-slide-host .hero .btn-primary');
  if (play instanceof HTMLElement) play.focus({ preventScroll: true });
}

function setStreamingHeroIndex(nextIndex, { focusPlay = false } = {}) {
  if (!streamingHeroItems.length) return;
  const count = streamingHeroItems.length;
  const index = ((Number(nextIndex) % count) + count) % count;
  streamingHeroPendingIndex = index;
  syncStreamingHeroChrome();

  if (index === streamingHeroIndex && screen?.querySelector('.streaming-hero-slide-host .hero')) {
    if (focusPlay) focusStreamingHeroPlay();
    return;
  }

  const host = screen?.querySelector('.streaming-hero-slide-host');
  if (!host) return;

  host.classList.remove('is-in');
  host.classList.add('is-out');
  window.clearTimeout(streamingHeroSwapTimer);

  streamingHeroSwapTimer = window.setTimeout(() => {
    const applied = streamingHeroPendingIndex ?? index;
    streamingHeroIndex = applied;
    const item = streamingHeroItems[streamingHeroIndex];
    const { providerKey, providerName } = streamingHeroMeta;
    host.innerHTML = renderStreamingHero(item, providerKey, providerName);
    bindStreamingHeroActions(host);
    bindHeroActions(host);
    bindPosterClicks(host);
    syncSoundToggle();
    syncStreamingHeroChrome();
    host.classList.remove('is-out');
    host.classList.add('is-in');
    if (focusPlay) focusStreamingHeroPlay();
    void enrichTmdbHeroBranding(item, host, {
      mediaType: item?.mediaType === 'series' ? 'series' : 'movie',
      isStillCurrent: () => streamingHeroItems[streamingHeroIndex] === item,
    });
    const neighbor = streamingHeroItems[(streamingHeroIndex + 1) % count];
    if (neighbor) {
      void enrichTmdbHeroBranding(neighbor, null, {
        mediaType: neighbor.mediaType === 'series' ? 'series' : 'movie',
        isStillCurrent: () => streamingHeroItems[streamingHeroIndex] === neighbor,
      });
    }
    streamingHeroSwapTimer = 0;
  }, 140);
}

function shiftStreamingHero(delta, opts) {
  if (streamingHeroItems.length < 2) return false;
  const base = streamingHeroPendingIndex ?? streamingHeroIndex;
  setStreamingHeroIndex(base + delta, opts);
  return true;
}

function bindStreamingHeroCarousel(root) {
  const carousel = root?.querySelector('.streaming-hero-carousel');
  if (!carousel || streamingHeroItems.length < 2) return;

  carousel.querySelectorAll('[data-streaming-hero-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      shiftStreamingHero(Number(btn.dataset.streamingHeroDir) || 1, { focusPlay: false });
    });
  });

  carousel.querySelectorAll('[data-streaming-hero-index]').forEach((dot) => {
    dot.addEventListener('click', () => {
      setStreamingHeroIndex(Number(dot.dataset.streamingHeroIndex) || 0, { focusPlay: true });
    });
  });

  const pager = carousel.querySelector('.streaming-hero-dots');
  if (pager instanceof HTMLElement) {
    pager.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      shiftStreamingHero(event.key === 'ArrowRight' ? 1 : -1, { focusPlay: false });
      pager.focus({ preventScroll: true });
    });
  }

  let pointerId = null;
  let startX = 0;
  let tracking = false;
  const onDown = (event) => {
    if (event.button != null && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button, a, input')) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    tracking = true;
    try {
      carousel.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  };
  const onUp = (event) => {
    if (!tracking || (pointerId != null && event.pointerId !== pointerId)) return;
    tracking = false;
    const dx = event.clientX - startX;
    if (Math.abs(dx) > 56) shiftStreamingHero(dx < 0 ? 1 : -1, { focusPlay: false });
    pointerId = null;
  };
  const onCancel = () => {
    tracking = false;
    pointerId = null;
  };
  carousel.addEventListener('pointerdown', onDown);
  carousel.addEventListener('pointerup', onUp);
  carousel.addEventListener('pointercancel', onCancel);
}

function bindStreamingHeroActions(root) {
  root?.querySelectorAll('[data-streaming-launch]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', () => {
      const providerKey = button.dataset.streamingLaunch || '';
      const title = button.dataset.streamingTitle || '';
      const tmdbId = Number(button.dataset.streamingTmdb) || null;
      const year = Number(button.dataset.streamingYear) || null;
      void (async () => {
        const opened = await launchStreamingApp(providerKey, title, { tmdbId, year });
        if (opened) return;
        // Fire TV without an updated APK: don't pretend "Watch on …" is a trailer.
        if (isFireTvClient()) {
          showToast('Update the PicSee Fire TV app to open streaming apps');
          return;
        }
        // Browser preview: open trailer so the control never feels dead.
        const trailerBtn = root.querySelector('[data-trailer-tmdb-id]');
        if (trailerBtn) void playTrailerForTmdbCard(trailerBtn);
      })();
    });
  });

  root?.querySelectorAll('[data-streaming-wishlist-tmdb]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', () => {
      void addStreamingTitleToWishlist(button);
    });
  });
}

async function addStreamingTitleToWishlist(button) {
  const tmdbId = Number(button.dataset.streamingWishlistTmdb);
  const title = button.dataset.streamingWishlistTitle || 'Title';
  const yearRaw = Number(button.dataset.streamingWishlistYear);
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return;
  const original = button.textContent;
  button.disabled = true;
  button.textContent = 'Adding…';
  try {
    await tvMutatingFetch('/api/tv/download-wishlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mediaType: 'movie',
        tmdbId,
        title,
        year: Number.isFinite(yearRaw) && yearRaw > 0 ? yearRaw : null,
        posterUrl: button.dataset.streamingWishlistPoster || null,
      }),
    });
    button.textContent = 'On wishlist';
  } catch (error) {
    button.textContent =
      error instanceof Error ? error.message.slice(0, 22) : 'Failed';
    window.setTimeout(() => {
      button.disabled = false;
      button.textContent = original || 'Add to Downloads';
    }, 1800);
  }
}

function renderStreamingHubScreen(rails, focusProvider) {
  const focus = resolveStreamingFocus(rails, focusProvider);
  const visible =
    focus === 'all' ? rails : rails.filter((rail) => rail.providerKey === focus);
  const heroRail = pickStreamingHeroRail(rails, focus);
  const providerKey = heroRail?.providerKey || focus || 'netflix';
  const providerName = streamingShortName(heroRail || providerKey);
  streamingHeroItems = Array.isArray(heroRail?.items) ? heroRail.items.slice(0, 10) : [];
  streamingHeroIndex = 0;
  streamingHeroPendingIndex = null;
  streamingHeroMeta = { providerKey, providerName };
  const overlayBar = `
    <div class="category-overlay-bar streaming-overlay-bar">
      <div class="category-overlay-left" role="tablist" aria-label="Streaming services">
        <h1>Streaming</h1>
        ${streamingAllServicesPillHtml({ active: focus === 'all' })}
        ${rails.map((rail) => streamingServicePillHtml(rail, { active: focus === rail.providerKey })).join('')}
      </div>
    </div>`;

  return `
    <div class="streaming-hub">
      <div class="category-hero-stage">
        ${overlayBar}
        ${
          streamingHeroItems.length
            ? renderStreamingHeroCarousel(streamingHeroItems, providerKey, providerName, 0)
            : `<section class="hero poster-only"><div class="hero-copy"><h1>Streaming</h1><p class="hero-overview">No titles for this service right now.</p></div></section>`
        }
      </div>
      ${
        visible.length
          ? renderStreamingTop10Rows(visible)
          : `<div class="empty">No titles for this service right now.</div>`
      }
    </div>`;
}

async function showStreamingHub(options = {}) {
  stopDownloadRefresh();
  teardownHeroPreview();
  setActiveNav('streaming');

  try {
    const { rails } = await ensureStreamingCache();
    if (!rails.length) {
      screen.innerHTML = `
        <div class="streaming-hub">
          <div class="category-bar streaming-hub-bar">
            <h1>Streaming</h1>
          </div>
          <div class="empty">No streaming catalogs available for your region yet. Check your TMDB API key and weather home country in Admin.</div>
        </div>`;
      return;
    }

    const focusProvider = resolveStreamingFocus(
      rails,
      options.focusProvider || streamingFocusProvider || 'netflix',
    );
    streamingFocusProvider = focusProvider;

    screen.innerHTML = renderStreamingHubScreen(rails, focusProvider);
    bindStreamingServiceCards(screen);
    bindStreamingHeroActions(screen);
    bindStreamingHeroCarousel(screen);
    syncStreamingHeroChrome();
    bindPosterClicks(screen);
    bindHeroActions(screen);
    syncSoundToggle();
    window.scrollTo(0, 0);
    const streamingLead = streamingHeroItems[0];
    if (streamingLead) {
      void enrichTmdbHeroBranding(
        streamingLead,
        screen.querySelector('.streaming-hero-slide-host'),
        {
          mediaType: streamingLead.mediaType === 'series' ? 'series' : 'movie',
          isStillCurrent: () => streamingHeroItems[streamingHeroIndex] === streamingLead,
        },
      );
      if (streamingHeroItems[1]) {
        void enrichTmdbHeroBranding(streamingHeroItems[1], null, {
          mediaType: streamingHeroItems[1].mediaType === 'series' ? 'series' : 'movie',
          isStillCurrent: () => streamingHeroItems[streamingHeroIndex] === streamingHeroItems[1],
        });
      }
    }

    const focusKey = options.restoreFocusKey || focusProvider;
    const preferHero = !options.restoreFocusKey;
    if (preferHero) {
      const heroPlay = screen.querySelector('.streaming-hero-slide-host .hero .btn-primary');
      if (heroPlay instanceof HTMLElement) {
        heroPlay.focus({ preventScroll: true });
      } else {
        focusFirst();
      }
    } else {
      const serviceBtn =
        screen.querySelector(`[data-streaming-focus="${focusKey}"]`) ||
        screen.querySelector('[data-streaming-focus="netflix"]');
      if (serviceBtn instanceof HTMLElement) {
        serviceBtn.focus({ preventScroll: true });
      } else {
        focusFirst();
      }
    }

    // YouTube billboard for #1 — same pattern as Latest Trailers / Movies hero energy.
    const heroRail = pickStreamingHeroRail(rails, focusProvider);
    const lead = heroRail?.items?.[0];
    if (lead?.tmdbId) {
      void fetchJson(`/api/tv/trailers/tmdb/movie/${lead.tmdbId}`)
        .then((data) => {
          if (currentNav !== 'streaming') return;
          const clip = (data.items || [])[0];
          if (clip?.key) mountTrailerHeroBillboard(clip);
        })
        .catch(() => {});
    }
  } catch {
    screen.innerHTML = `
      <div class="streaming-hub">
        <div class="category-bar streaming-hub-bar">
          <h1>Streaming</h1>
        </div>
        <div class="empty">Could not load streaming catalogs right now.</div>
      </div>`;
  }
}

let cachedCinema = { region: '', rails: [] };
let cinemaFocusRail = 'now';
let cinemaHeroItems = [];
let cinemaHeroIndex = 0;
let cinemaHeroPendingIndex = null;
let cinemaHeroSwapTimer = 0;
let cinemaHeroMeta = { railKey: 'now', railName: 'Now in Cinemas' };

async function ensureCinemaCache({ force = false } = {}) {
  if (!force && cachedCinema.rails.length) return cachedCinema;
  const data = await fetchJson('/api/tv/cinema');
  cachedCinema = {
    region: String(data.region || 'US'),
    rails: Array.isArray(data.rails) ? data.rails : [],
  };
  return cachedCinema;
}

function resolveCinemaFocus(rails, requested) {
  const keys = (rails || []).map((rail) => rail.railKey);
  if (requested === 'all') return 'all';
  if (requested && keys.includes(requested)) return requested;
  if (keys.includes('now')) return 'now';
  return keys[0] || 'all';
}

function pickCinemaHeroRail(rails, focus) {
  if (!rails?.length) return null;
  if (focus === 'all') {
    return rails.find((rail) => rail.railKey === 'now') || rails[0];
  }
  return rails.find((rail) => rail.railKey === focus) || rails[0];
}

function cinemaRailPillHtml(rail, { active = false } = {}) {
  const key = String(rail.railKey || '');
  const name = String(rail.railName || key || 'Cinema');
  return `
    <button class="category-overlay-control category-overlay-toggle${active ? ' is-active' : ''}" type="button"
      data-cinema-focus="${escapeHtml(key)}" tabindex="0"
      aria-pressed="${active ? 'true' : 'false'}"
      title="${escapeHtml(name)}">
      <span class="category-overlay-dot" aria-hidden="true"></span>
      <span>${escapeHtml(name)}</span>
    </button>`;
}

function cinemaAllRailsPillHtml({ active = false } = {}) {
  return `
    <button class="category-overlay-control category-overlay-toggle${active ? ' is-active' : ''}" type="button"
      data-cinema-focus="all" tabindex="0"
      aria-pressed="${active ? 'true' : 'false'}"
      title="Now in Cinemas and Coming Soon">
      <span class="category-overlay-dot" aria-hidden="true"></span>
      <span>All Cinema</span>
    </button>`;
}

function bindCinemaRailCards(root) {
  root?.querySelectorAll('[data-cinema-focus]').forEach((button) => {
    if (button.dataset.clickBound) return;
    button.dataset.clickBound = '1';
    button.addEventListener('click', () => {
      const focus = button.dataset.cinemaFocus || 'now';
      void showCinemaHub({ focusRail: focus, restoreFocusKey: focus });
    });
  });
}

function renderCinemaRows(rails) {
  return (rails || [])
    .filter((rail) => rail?.items?.length)
    .map((rail) => {
      const slug = String(rail.railKey || 'cinema').replace(/[^a-z0-9-]/gi, '');
      return `
        <section class="row row-streaming row-cinema-${slug}" data-cinema-rail="${escapeHtml(rail.railKey || '')}">
          <div class="row-heading">
            <h2 class="row-title">${escapeHtml(rail.railName || 'Cinema')}</h2>
            <span class="row-pill row-pill-soft">${escapeHtml(String(rail.items.length))}</span>
          </div>
          <div class="rail rail-streaming-top10">
            ${rail.items.map((item) => posterButton(item)).join('')}
          </div>
        </section>`;
    })
    .join('');
}

function renderCinemaHero(item, railName) {
  if (!item) return '';
  const heroArtUrl = item.backdropUrl
    ? String(item.backdropUrl).replace('/t/p/w780/', '/t/p/w1280/')
    : null;
  const soundOn = isIntroSoundEnabled();
  const title = displayTitle(item.title);
  return `
    <section class="hero ${heroArtUrl ? 'has-backdrop' : 'poster-only'} streaming-hero cinema-hero">
      ${
        heroArtUrl
          ? `<div class="hero-art" style="background-image:url('${escapeHtml(heroArtUrl)}')"></div>`
          : `<div class="hero-art hero-art-fallback"></div>
             <div class="hero-side-poster">${posterMarkup(item)}</div>`
      }
      <div id="hero-trailer-billboard" class="hero-trailer-billboard" aria-hidden="true">
        <iframe id="hero-trailer-frame" title="Trailer preview" allow="autoplay; encrypted-media" allowfullscreen tabindex="-1"></iframe>
      </div>
      <div class="hero-copy">
        ${heroBrandMarkup(item, title)}
        <div class="hero-cast-slot">${heroCastMarkup(item.cast)}</div>
        ${
          item.overview
            ? `<p class="hero-overview">${escapeHtml(truncateHeroOverview(item.overview))}</p>`
            : '<p class="hero-overview">No plot summary available yet.</p>'
        }
        <div class="hero-actions">
          <button class="btn btn-primary" type="button"
            data-trailer-tmdb-type="movie"
            data-trailer-tmdb-id="${escapeHtml(String(item.tmdbId || ''))}"
            data-trailer-title="${escapeHtml(title)}"
            data-trailer-year="${escapeHtml(String(item.year || ''))}"
            data-trailer-poster="${escapeHtml(item.posterUrl || '')}"
            data-trailer-overview="${escapeHtml(item.overview || '')}"
            tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/></svg>
            Trailer
          </button>
          <button class="btn btn-secondary" type="button"
            data-streaming-wishlist-tmdb="${escapeHtml(String(item.tmdbId || ''))}"
            data-streaming-wishlist-title="${escapeHtml(title)}"
            data-streaming-wishlist-year="${escapeHtml(String(item.year || ''))}"
            data-streaming-wishlist-poster="${escapeHtml(item.posterUrl || '')}"
            tabindex="0">
            Add to Downloads
          </button>
          ${heroMuteButtonHtml(soundOn)}
        </div>
      </div>
    </section>`;
}

function renderCinemaHeroCarousel(items, railName, startIndex = 0) {
  if (!items.length) return '';
  const multi = items.length > 1;
  const safeIndex = Math.max(0, Math.min(startIndex, items.length - 1));
  const dots = multi
    ? `<div class="streaming-hero-dots" role="tablist" tabindex="0" aria-label="Cinema titles — Left and Right to browse">
        ${items
          .map(
            (_, i) =>
              `<button type="button" class="streaming-hero-dot${i === safeIndex ? ' is-active' : ''}" data-cinema-hero-index="${i}" role="tab" aria-selected="${i === safeIndex ? 'true' : 'false'}" tabindex="-1" aria-label="Title ${i + 1} of ${items.length}"></button>`,
          )
          .join('')}
      </div>`
    : '';
  const nav = multi
    ? `<button type="button" class="streaming-hero-nav streaming-hero-prev" data-cinema-hero-dir="-1" tabindex="-1" aria-label="Previous cinema title">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
       </button>
       <button type="button" class="streaming-hero-nav streaming-hero-next" data-cinema-hero-dir="1" tabindex="-1" aria-label="Next cinema title">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
       </button>`
    : '';
  return `
    <div class="streaming-hero-carousel${multi ? ' is-multi' : ''}" data-cinema-hero-count="${items.length}">
      <div class="streaming-hero-slide-host">
        ${renderCinemaHero(items[safeIndex], railName)}
      </div>
      ${nav}
      ${dots}
    </div>`;
}

function syncCinemaHeroChrome() {
  const carousel = screen?.querySelector('.streaming-hero-carousel');
  if (!carousel || !cinemaHeroItems.length) return;
  const displayIdx = cinemaHeroPendingIndex ?? cinemaHeroIndex;
  carousel.querySelectorAll('.streaming-hero-dot').forEach((dot, i) => {
    const active = i === displayIdx;
    dot.classList.toggle('is-active', active);
    dot.setAttribute('aria-selected', active ? 'true' : 'false');
    dot.tabIndex = -1;
  });
  const prev = carousel.querySelector('.streaming-hero-prev');
  const next = carousel.querySelector('.streaming-hero-next');
  if (prev) prev.disabled = cinemaHeroItems.length < 2;
  if (next) next.disabled = cinemaHeroItems.length < 2;
}

function focusCinemaHeroPlay() {
  const play = screen?.querySelector('.streaming-hero-slide-host .hero .btn-primary');
  if (play instanceof HTMLElement) play.focus({ preventScroll: true });
}

async function enrichCinemaHeroBranding(item, host) {
  if (!item?.tmdbId) return;
  const apply = (target) => {
    if (!target?.isConnected) return;
    applyHeroLogoSlot(target, item.logoUrl);
    const slot = target.querySelector('.hero-cast-slot');
    if (slot) slot.innerHTML = heroCastMarkup(item.cast);
  };
  if (Object.prototype.hasOwnProperty.call(item, 'logoUrl')) {
    apply(host);
    return;
  }
  try {
    const data = await fetchJson(`/api/tv/cinema/${item.tmdbId}/branding`);
    item.cast = Array.isArray(data?.cast) ? data.cast.slice(0, 3) : [];
    item.logoUrl = typeof data?.logoUrl === 'string' && data.logoUrl.trim() ? data.logoUrl.trim() : null;
    const liveHost =
      host?.isConnected
        ? host
        : screen?.querySelector('.cinema-hub .streaming-hero-slide-host') || null;
    if (currentNav !== 'cinema') return;
    if (cinemaHeroItems[cinemaHeroIndex] !== item) return;
    apply(liveHost);
  } catch {
    item.cast = item.cast || [];
    item.logoUrl = null;
    if (currentNav !== 'cinema') return;
    if (cinemaHeroItems[cinemaHeroIndex] !== item) return;
    apply(
      host?.isConnected
        ? host
        : screen?.querySelector('.cinema-hub .streaming-hero-slide-host') || null,
    );
  }
}

function bindCinemaHeroSlide(host) {
  bindStreamingHeroActions(host);
  bindHeroActions(host);
  bindPosterClicks(host);
  const item = cinemaHeroItems[cinemaHeroPendingIndex ?? cinemaHeroIndex];
  void enrichCinemaHeroBranding(item, host);
}

function setCinemaHeroIndex(nextIndex, { focusPlay = false } = {}) {
  if (!cinemaHeroItems.length) return;
  const count = cinemaHeroItems.length;
  const index = ((Number(nextIndex) % count) + count) % count;
  cinemaHeroPendingIndex = index;
  syncCinemaHeroChrome();

  if (index === cinemaHeroIndex && screen?.querySelector('.streaming-hero-slide-host .hero')) {
    if (focusPlay) focusCinemaHeroPlay();
    return;
  }

  const host = screen?.querySelector('.streaming-hero-slide-host');
  if (!host) return;

  host.classList.remove('is-in');
  host.classList.add('is-out');
  window.clearTimeout(cinemaHeroSwapTimer);

  cinemaHeroSwapTimer = window.setTimeout(() => {
    const applied = cinemaHeroPendingIndex ?? index;
    cinemaHeroIndex = applied;
    const item = cinemaHeroItems[cinemaHeroIndex];
    host.innerHTML = renderCinemaHero(item, cinemaHeroMeta.railName);
    bindCinemaHeroSlide(host);
    syncSoundToggle();
    syncCinemaHeroChrome();
    host.classList.remove('is-out');
    host.classList.add('is-in');
    if (focusPlay) focusCinemaHeroPlay();
    cinemaHeroSwapTimer = 0;
    if (item?.tmdbId) {
      void fetchJson(`/api/tv/trailers/tmdb/movie/${item.tmdbId}`)
        .then((data) => {
          if (currentNav !== 'cinema') return;
          const clip = (data.items || [])[0];
          if (clip?.key) mountTrailerHeroBillboard(clip);
        })
        .catch(() => {});
    }
  }, 140);
}

function shiftCinemaHero(delta, opts) {
  if (cinemaHeroItems.length < 2) return false;
  const base = cinemaHeroPendingIndex ?? cinemaHeroIndex;
  setCinemaHeroIndex(base + delta, opts);
  return true;
}

function bindCinemaHeroCarousel(root) {
  const carousel = root?.querySelector('.streaming-hero-carousel');
  if (!carousel || cinemaHeroItems.length < 2) return;

  carousel.querySelectorAll('[data-cinema-hero-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      shiftCinemaHero(Number(btn.dataset.cinemaHeroDir) || 1, { focusPlay: false });
    });
  });

  carousel.querySelectorAll('[data-cinema-hero-index]').forEach((dot) => {
    dot.addEventListener('click', () => {
      setCinemaHeroIndex(Number(dot.dataset.cinemaHeroIndex) || 0, { focusPlay: true });
    });
  });

  const pager = carousel.querySelector('.streaming-hero-dots');
  if (pager instanceof HTMLElement) {
    pager.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      shiftCinemaHero(event.key === 'ArrowRight' ? 1 : -1, { focusPlay: false });
      pager.focus({ preventScroll: true });
    });
  }

  let pointerId = null;
  let startX = 0;
  let tracking = false;
  const onDown = (event) => {
    if (event.button != null && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button, a, input')) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    tracking = true;
    try {
      carousel.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  };
  const onUp = (event) => {
    if (!tracking || (pointerId != null && event.pointerId !== pointerId)) return;
    tracking = false;
    const dx = event.clientX - startX;
    if (Math.abs(dx) > 56) shiftCinemaHero(dx < 0 ? 1 : -1, { focusPlay: false });
    pointerId = null;
  };
  const onCancel = () => {
    tracking = false;
    pointerId = null;
  };
  carousel.addEventListener('pointerdown', onDown);
  carousel.addEventListener('pointerup', onUp);
  carousel.addEventListener('pointercancel', onCancel);
}

function renderCinemaHubScreen(rails, focusRail) {
  const focus = resolveCinemaFocus(rails, focusRail);
  const visible = focus === 'all' ? rails : rails.filter((rail) => rail.railKey === focus);
  const heroRail = pickCinemaHeroRail(rails, focus);
  const railName = heroRail?.railName || 'Cinema';
  cinemaHeroItems = Array.isArray(heroRail?.items) ? heroRail.items.slice(0, 10) : [];
  cinemaHeroIndex = 0;
  cinemaHeroPendingIndex = null;
  cinemaHeroMeta = { railKey: heroRail?.railKey || focus || 'now', railName };
  const overlayBar = `
    <div class="category-overlay-bar streaming-overlay-bar">
      <div class="category-overlay-left" role="tablist" aria-label="Cinema lists">
        <h1>Cinema</h1>
        ${cinemaAllRailsPillHtml({ active: focus === 'all' })}
        ${rails.map((rail) => cinemaRailPillHtml(rail, { active: focus === rail.railKey })).join('')}
      </div>
    </div>`;

  return `
    <div class="streaming-hub cinema-hub">
      <div class="category-hero-stage">
        ${overlayBar}
        ${
          cinemaHeroItems.length
            ? renderCinemaHeroCarousel(cinemaHeroItems, railName, 0)
            : `<section class="hero poster-only"><div class="hero-copy"><h1>Cinema</h1><p class="hero-overview">No cinema titles for this country right now.</p></div></section>`
        }
      </div>
      ${
        visible.length
          ? renderCinemaRows(visible)
          : `<div class="empty">No cinema titles for this list right now.</div>`
      }
    </div>`;
}

async function showCinemaHub(options = {}) {
  stopDownloadRefresh();
  teardownHeroPreview();
  setActiveNav('cinema');

  try {
    const { rails } = await ensureCinemaCache();
    if (!rails.length) {
      screen.innerHTML = `
        <div class="streaming-hub cinema-hub">
          <div class="category-bar streaming-hub-bar">
            <h1>Cinema</h1>
          </div>
          <div class="empty">No cinema listings available for your region yet. Check your TMDB API key and weather home country in Admin.</div>
        </div>`;
      return;
    }

    const focusRail = resolveCinemaFocus(rails, options.focusRail || cinemaFocusRail || 'now');
    cinemaFocusRail = focusRail;

    screen.innerHTML = renderCinemaHubScreen(rails, focusRail);
    bindCinemaRailCards(screen);
    bindCinemaHeroCarousel(screen);
    syncCinemaHeroChrome();
    bindPosterClicks(screen);
    bindStreamingHeroActions(screen);
    bindHeroActions(screen);
    syncSoundToggle();
    window.scrollTo(0, 0);
    void enrichCinemaHeroBranding(
      cinemaHeroItems[0],
      screen.querySelector('.cinema-hub .streaming-hero-slide-host'),
    );

    const focusKey = options.restoreFocusKey || focusRail;
    const preferHero = !options.restoreFocusKey;
    if (preferHero) {
      const heroPlay = screen.querySelector('.streaming-hero-slide-host .hero .btn-primary');
      if (heroPlay instanceof HTMLElement) {
        heroPlay.focus({ preventScroll: true });
      } else {
        focusFirst();
      }
    } else {
      const railBtn =
        screen.querySelector(`[data-cinema-focus="${focusKey}"]`) ||
        screen.querySelector('[data-cinema-focus="now"]');
      if (railBtn instanceof HTMLElement) {
        railBtn.focus({ preventScroll: true });
      } else {
        focusFirst();
      }
    }

    const lead = cinemaHeroItems[0];
    if (lead?.tmdbId) {
      void fetchJson(`/api/tv/trailers/tmdb/movie/${lead.tmdbId}`)
        .then((data) => {
          if (currentNav !== 'cinema') return;
          const clip = (data.items || [])[0];
          if (clip?.key) mountTrailerHeroBillboard(clip);
        })
        .catch(() => {});
    }
  } catch {
    screen.innerHTML = `
      <div class="streaming-hub cinema-hub">
        <div class="category-bar streaming-hub-bar">
          <h1>Cinema</h1>
        </div>
        <div class="empty">Could not load cinema listings right now.</div>
      </div>`;
  }
}

/** Latest Trailers hero carousel (same slide UX as Home Movies). */
let trailerHeroItems = [];
let trailerHeroIndex = 0;

function renderLatestTrailerHero(item, index) {
  if (!item) return '';
  const heroArtUrl = item.backdropUrl
    ? item.backdropUrl.replace('/t/p/w780/', '/t/p/w1280/')
    : null;
  const soundOn = isIntroSoundEnabled();
  const libraryId = Number(item.libraryId);
  const hasLibrary = Number.isFinite(libraryId) && libraryId > 0;
  const moreInfoBtn = hasLibrary
    ? `<button class="btn btn-secondary" type="button" data-open-type="${escapeHtml(
        item.mediaType === 'series' ? 'series' : 'movie',
      )}" data-open-id="${libraryId}" tabindex="0">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>
          More Info
        </button>`
    : `<button class="btn btn-secondary" type="button" data-latest-trailer-info-idx="${index}" tabindex="0">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>
          More Info
        </button>`;
  return `
    <section class="hero ${heroArtUrl ? 'has-backdrop' : 'poster-only'}">
      ${
        heroArtUrl
          ? `<div class="hero-art" style="background-image:url('${escapeHtml(heroArtUrl)}')"></div>`
          : `<div class="hero-art hero-art-fallback"></div>
             <div class="hero-side-poster">${posterMarkup(item)}</div>`
      }
      <div id="hero-trailer-billboard" class="hero-trailer-billboard" aria-hidden="true">
        <iframe id="hero-trailer-frame" title="Trailer preview" allow="autoplay; encrypted-media" allowfullscreen tabindex="-1"></iframe>
      </div>
      <div class="hero-copy">
        ${heroBrandMarkup(item, item.title)}
        <div class="hero-cast-slot">${heroCastMarkup(item.cast)}</div>
        ${
          item.overview
            ? `<p class="hero-overview">${escapeHtml(truncateHeroOverview(item.overview))}</p>`
            : '<p class="hero-overview">No plot summary available yet.</p>'
        }
        <div class="hero-actions">
          <button class="btn btn-primary" type="button" data-latest-trailer-idx="${index}" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
            Watch Trailer
          </button>
          ${moreInfoBtn}
          ${heroMuteButtonHtml(soundOn)}
        </div>
      </div>
    </section>`;
}

function renderTrailerHeroCarousel(items, startIndex = 0) {
  if (!items.length) return '';
  const multi = items.length > 1;
  const safeIndex = Math.max(0, Math.min(startIndex, items.length - 1));
  const dots = multi
    ? `<div class="trailer-hero-dots" role="tablist" aria-label="Featured trailers">
        ${items
          .map(
            (_, i) =>
              `<button type="button" class="trailer-hero-dot${i === safeIndex ? ' is-active' : ''}" data-trailer-hero-index="${i}" role="tab" aria-selected="${i === safeIndex ? 'true' : 'false'}" tabindex="${i === safeIndex ? '0' : '-1'}" aria-label="Trailer ${i + 1} of ${items.length}"></button>`,
          )
          .join('')}
      </div>`
    : '';
  const nav = multi
    ? `<button type="button" class="trailer-hero-nav trailer-hero-prev" data-trailer-hero-dir="-1" tabindex="0" aria-label="Previous trailer">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
       </button>
       <button type="button" class="trailer-hero-nav trailer-hero-next" data-trailer-hero-dir="1" tabindex="0" aria-label="Next trailer">
         <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg>
       </button>`
    : '';
  return `
    <div class="trailer-hero-carousel${multi ? ' is-multi' : ''}" data-trailer-hero-count="${items.length}">
      <div class="trailer-hero-slide-host">
        ${renderLatestTrailerHero(items[safeIndex], safeIndex)}
      </div>
      ${nav}
      ${dots}
    </div>`;
}

function syncTrailerHeroChrome() {
  const carousel = screen?.querySelector('.trailer-hero-carousel');
  if (!carousel || !trailerHeroItems.length) return;
  carousel.querySelectorAll('.trailer-hero-dot').forEach((dot, i) => {
    const active = i === trailerHeroIndex;
    dot.classList.toggle('is-active', active);
    dot.setAttribute('aria-selected', active ? 'true' : 'false');
    dot.tabIndex = active ? 0 : -1;
  });
  const prev = carousel.querySelector('.trailer-hero-prev');
  const next = carousel.querySelector('.trailer-hero-next');
  if (prev) prev.disabled = trailerHeroItems.length < 2;
  if (next) next.disabled = trailerHeroItems.length < 2;
}

function setTrailerHeroIndex(nextIndex, { focusPlay = false } = {}) {
  if (!trailerHeroItems.length) return;
  const count = trailerHeroItems.length;
  const index = ((Number(nextIndex) % count) + count) % count;
  if (index === trailerHeroIndex && screen?.querySelector('.trailer-hero-slide-host .hero')) {
    syncTrailerHeroChrome();
    return;
  }
  trailerHeroIndex = index;
  const host = screen?.querySelector('.trailer-hero-slide-host');
  const carousel = screen?.querySelector('.trailer-hero-carousel');
  if (!host || !carousel) return;

  const item = trailerHeroItems[trailerHeroIndex];
  teardownTrailerHeroBillboard();
  host.classList.remove('is-in');
  host.classList.add('is-out');
  window.setTimeout(() => {
    // Indices match the full latest list (carousel uses the first 10).
    host.innerHTML = renderLatestTrailerHero(item, trailerHeroIndex);
    bindHeroActions(host);
    bindLatestTrailerCards(host, cachedLatestTrailers.length ? cachedLatestTrailers : trailerHeroItems);
    syncTrailerHeroChrome();
    host.classList.remove('is-out');
    host.classList.add('is-in');
    if (focusPlay) {
      host.querySelector('.hero .btn-primary')?.focus({ preventScroll: true });
    }
    if (item?.trailer?.key) mountTrailerHeroBillboard(item.trailer);
  }, 140);
}

function shiftTrailerHero(delta, opts) {
  if (trailerHeroItems.length < 2) return false;
  setTrailerHeroIndex(trailerHeroIndex + delta, opts);
  return true;
}

function bindTrailerHeroCarousel(root) {
  const carousel = root?.querySelector('.trailer-hero-carousel');
  if (!carousel || trailerHeroItems.length < 2) return;

  carousel.querySelectorAll('[data-trailer-hero-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      shiftTrailerHero(Number(btn.dataset.trailerHeroDir) || 1, { focusPlay: false });
      btn.focus({ preventScroll: true });
    });
  });

  carousel.querySelectorAll('[data-trailer-hero-index]').forEach((dot) => {
    dot.addEventListener('click', () => {
      setTrailerHeroIndex(Number(dot.dataset.trailerHeroIndex) || 0, { focusPlay: false });
      dot.focus({ preventScroll: true });
    });
  });

  let pointerId = null;
  let startX = 0;
  let tracking = false;
  const onDown = (event) => {
    if (event.button != null && event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest('button, a, input')) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    tracking = true;
    try {
      carousel.setPointerCapture(pointerId);
    } catch {
      /* ignore */
    }
  };
  const onUp = (event) => {
    if (!tracking || (pointerId != null && event.pointerId !== pointerId)) return;
    tracking = false;
    const dx = event.clientX - startX;
    if (Math.abs(dx) > 56) shiftTrailerHero(dx < 0 ? 1 : -1, { focusPlay: false });
    pointerId = null;
  };
  const onCancel = () => {
    tracking = false;
    pointerId = null;
  };
  carousel.addEventListener('pointerdown', onDown);
  carousel.addEventListener('pointerup', onUp);
  carousel.addEventListener('pointercancel', onCancel);
}

async function showLatestTrailers() {
  stopDownloadRefresh();
  setActiveNav('trailers');
  teardownTrailerHeroBillboard();
  screen.innerHTML = `<div class="empty">Loading latest trailers…</div>`;
  try {
    const data = await fetchJson('/api/tv/trailers/latest');
    const items = (data.items || []).slice(0, 20);
    cachedLatestTrailers = items;
    if (!items.length) {
      trailerHeroItems = [];
      trailerHeroIndex = 0;
      screen.innerHTML = `
        <section class="row">
          <div class="row-heading">
            <h1 class="row-title">Latest Trailers</h1>
          </div>
          <div class="empty">No trailers available right now. Check your internet connection or TMDB API key in Admin Settings.</div>
        </section>`;
      return;
    }

    trailerHeroItems = items.slice(0, 10);
    const leadIdx = trailerHeroItems.findIndex((item) => item.backdropUrl);
    trailerHeroIndex = leadIdx >= 0 ? leadIdx : 0;
    const lead = trailerHeroItems[trailerHeroIndex];
    const overlayBar = categoryBarMarkup('Latest Trailers', [], 'all', {
      overlay: true,
      hideCountChip: true,
    });
    screen.innerHTML = `
      <div class="category-hero-stage">
        ${overlayBar}
        ${renderTrailerHeroCarousel(trailerHeroItems, trailerHeroIndex)}
      </div>
      <section class="row row-latest-trailers">
        <div class="row-heading">
          <h2 class="row-title row-title--accent">Browse Trailers</h2>
          <span class="row-count">${items.length}</span>
        </div>
        <div class="trailer-grid">
          ${items.map((item, idx) => trailerCardHtml(item, idx)).join('')}
        </div>
      </section>
    `;

    bindHeroActions(screen);
    bindLatestTrailerCards(screen, items);
    bindTrailerHeroCarousel(screen);
    syncTrailerHeroChrome();
    window.scrollTo(0, 0);
    const firstBtn = screen.querySelector('.hero .btn-primary') || screen.querySelector('.trailer-card');
    firstBtn?.focus({ preventScroll: true });
    if (lead?.trailer?.key) mountTrailerHeroBillboard(lead.trailer);
  } catch (error) {
    trailerHeroItems = [];
    trailerHeroIndex = 0;
    screen.innerHTML = `<div class="empty">Could not load trailers: ${escapeHtml(error.message)}</div>`;
  }
}

async function showMovies() {
  stopDownloadRefresh();
  const data = await fetchJson('/api/tv/movies?sort=alpha');
  const items = [...(data.downloading || []), ...(data.items || [])];
  renderCategoryPage({
    nav: 'movies',
    title: 'Movies',
    items,
    sort: 'alpha',
    emptyText: 'No movies in the catalogue yet.',
  });
  if ((data.downloading || []).length) {
    startDownloadRefresh(async () => {
      if (currentNav !== 'movies') return;
      try {
        const next = await fetchJson('/api/tv/downloads');
        const movieDownloads = (next.items || []).filter((i) => i.type === 'movie');
        updateDownloadCardsInPlace(movieDownloads);
        if (!movieDownloads.length) {
          stopDownloadRefresh();
          return;
        }
      } catch {
        /* ignore transient refresh errors */
      }
    });
  }
}

function mergeUniqueShows(downloading = [], library = []) {
  const seen = new Set();
  const items = [];
  for (const item of [...library, ...downloading]) {
    const key = `${item.type || 'series'}:${String(item.title || '')
      .trim()
      .toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  return items;
}

async function showSeriesList() {
  stopDownloadRefresh();
  const data = await fetchJson('/api/tv/series');
  const library = (data.items || []).map((item) => ({ ...item, type: item.type || 'series' }));
  // Prefer library cards (openable) over download duplicates of the same show.
  const items = mergeUniqueShows(data.downloading || [], library);
  renderCategoryPage({
    nav: 'series',
    title: 'TV Shows',
    items,
    emptyText: 'No series imported yet.',
  });
  if ((data.downloading || []).length) {
    startDownloadRefresh(async () => {
      if (currentNav !== 'series') return;
      try {
        const next = await fetchJson('/api/tv/downloads');
        const showDownloads = (next.items || []).filter((i) => i.type === 'series');
        updateDownloadCardsInPlace(showDownloads);
        if (!showDownloads.length) {
          stopDownloadRefresh();
          return;
        }
      } catch {
        /* ignore transient refresh errors */
      }
    });
  }
}

function renderNewPopularPage(movieItems, tvItems, selectedGenre = 'all') {
  const movies = filterByGenre(movieItems, selectedGenre);
  const series = filterByGenre(tvItems, selectedGenre);
  const all = [...movies, ...series];
  const featured = pickFeaturedItem(all);
  screen.innerHTML = `
    ${categoryBarMarkup('New', collectGenres([...movieItems, ...tvItems]), selectedGenre)}
    ${featured ? renderHero(featured) : all.length ? '<div class="empty">No titles in this genre</div>' : ''}
    <section class="row row-new-releases">
      <div class="row-heading">
        <h2 class="row-title">New Movie Releases</h2>
      </div>
      <div class="rail rail-emphasis">
        ${
          movies.length
            ? movies.map((item) => posterButton(item, { showNewBadge: true })).join('')
            : `<div class="empty">${movieItems.length ? 'Nothing in this genre' : 'No new movie releases yet'}</div>`
        }
      </div>
    </section>
    <section class="row row-new-releases">
      <div class="row-heading">
        <h2 class="row-title">New TV Releases</h2>
      </div>
      <div class="rail rail-emphasis">
        ${
          series.length
            ? series.map((item) => posterButton(item, { showNewBadge: true })).join('')
            : `<div class="empty">${tvItems.length ? 'Nothing in this genre' : 'No new TV releases yet'}</div>`
        }
      </div>
    </section>`;

  bindHeroActions(screen);
  if (featured) {
    void enrichHeroBranding(featured, screen, {
      isStillCurrent: () => Boolean(screen.querySelector('.hero')),
    });
  }
  bindGenrePicker((selected) => {
    renderNewPopularPage(movieItems, tvItems, selected);
  });
  setActiveNav('new');
  focusFirst();
}

async function showNewPopular() {
  const data = await fetchJson('/api/tv/home');
  const movieRow = (data.rows || []).find((row) => row.id === 'new-movies');
  const tvRow = (data.rows || []).find((row) => row.id === 'new-tv');
  renderNewPopularPage(movieRow?.items || [], tvRow?.items || []);
}

const RECENT_SEARCHES_KEY = 'newflix.tv.recentSearches';
const searchState = {
  query: '',
  type: 'all',
  genre: 'all',
  decade: 'all',
};

function loadRecentSearches() {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY) || '[]');
    return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string' && x.trim()).slice(0, 6) : [];
  } catch {
    return [];
  }
}

function saveRecentSearch(term) {
  const clean = String(term || '').trim();
  if (clean.length < 2) return;
  const list = loadRecentSearches().filter((x) => x.toLowerCase() !== clean.toLowerCase());
  list.unshift(clean);
  try {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(list.slice(0, 6)));
  } catch {
    /* ignore storage quota */
  }
}

function decadeLabel(code) {
  if (code === 'classic') return 'Pre-1990';
  return code;
}

const NETFLIX_KBD_KEYS = [
  'a', 'b', 'c', 'd', 'e', 'f',
  'g', 'h', 'i', 'j', 'k', 'l',
  'm', 'n', 'o', 'p', 'q', 'r',
  's', 't', 'u', 'v', 'w', 'x',
  'y', 'z', '1', '2', '3', '4',
  '5', '6', '7', '8', '9', '0',
];

async function showSearch() {
  stopDownloadRefresh();
  setActiveNav('search');

  const kbdKeysHtml = NETFLIX_KBD_KEYS.map(
    (ch) => `<button class="nf-kbd-key" type="button" data-kbd-char="${ch}" tabindex="0">${ch}</button>`,
  ).join('');

  screen.innerHTML = `
    <div class="nf-search-layout">
      <aside class="nf-search-sidebar" aria-label="Search controls">
        <div class="nf-search-input-wrap">
          <svg class="nf-search-icon" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/>
            <path d="M20 20l-3.5-3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          </svg>
          <input
            id="search-input"
            type="text"
            value="${escapeHtml(searchState.query)}"
            placeholder="Title, genre, year…"
            autocomplete="off"
            spellcheck="false"
            tabindex="0"
          />
          <button id="search-clear-btn" class="nf-search-clear" type="button" aria-label="Clear search" tabindex="0"${searchState.query ? '' : ' hidden'}>×</button>
        </div>

        <div class="nf-kbd" role="group" aria-label="On-screen keyboard">
          <div class="nf-kbd-actions">
            <button class="nf-kbd-key nf-kbd-key--wide" type="button" data-kbd-action="space" tabindex="0">Space</button>
            <button class="nf-kbd-key nf-kbd-key--med" type="button" data-kbd-action="backspace" tabindex="0" aria-label="Backspace">⌫</button>
            <button class="nf-kbd-key nf-kbd-key--clear" type="button" data-kbd-action="clear" tabindex="0">Clear</button>
          </div>
          <div class="nf-kbd-grid">${kbdKeysHtml}</div>
        </div>

        <div class="nf-search-types" role="group" aria-label="Filter by type">
          <button class="nf-chip${searchState.type === 'all' ? ' is-active' : ''}" type="button" data-search-type="all" tabindex="0">All</button>
          <button class="nf-chip${searchState.type === 'movie' ? ' is-active' : ''}" type="button" data-search-type="movie" tabindex="0">Movies</button>
          <button class="nf-chip${searchState.type === 'series' ? ' is-active' : ''}" type="button" data-search-type="series" tabindex="0">TV Shows</button>
        </div>

        <div id="nf-recent-wrap" class="nf-recent-wrap" hidden>
          <div class="nf-recent-head">
            <span>Recent searches</span>
            <button id="nf-recent-clear" class="nf-link-btn" type="button" tabindex="0">Clear</button>
          </div>
          <div id="nf-recent-list" class="nf-recent-list"></div>
        </div>
      </aside>

      <section class="nf-search-results-col">
        <div id="nf-search-facets" class="nf-search-facets"></div>
        <div class="nf-search-results-head">
          <h1 id="nf-search-heading" class="nf-search-heading">Search</h1>
          <span id="nf-search-count" class="nf-search-count"></span>
        </div>
        <div id="search-results" class="nf-search-grid"></div>
        <div id="nf-search-suggestions-wrap" hidden>
          <h2 class="nf-suggestions-title">You might also like</h2>
          <div id="nf-search-suggestions" class="nf-search-grid"></div>
        </div>
      </section>
    </div>`;

  const input = document.getElementById('search-input');
  const clearBtn = document.getElementById('search-clear-btn');
  const facetsEl = document.getElementById('nf-search-facets');
  const headingEl = document.getElementById('nf-search-heading');
  const countEl = document.getElementById('nf-search-count');
  const resultsEl = document.getElementById('search-results');
  const suggestionsWrap = document.getElementById('nf-search-suggestions-wrap');
  const suggestionsEl = document.getElementById('nf-search-suggestions');
  const recentWrap = document.getElementById('nf-recent-wrap');
  const recentList = document.getElementById('nf-recent-list');

  let requestSeq = 0;
  let debounceTimer = null;

  const renderRecents = () => {
    const recents = loadRecentSearches();
    if (!recentWrap || !recentList) return;
    if (!recents.length) {
      recentWrap.hidden = true;
      recentList.innerHTML = '';
      return;
    }
    recentWrap.hidden = false;
    recentList.innerHTML = recents
      .map(
        (term) =>
          `<button class="nf-recent-chip" type="button" data-recent-term="${escapeHtml(term)}" tabindex="0">${escapeHtml(term)}</button>`,
      )
      .join('');
    recentList.querySelectorAll('[data-recent-term]').forEach((btn) => {
      btn.addEventListener('click', () => {
        searchState.query = btn.dataset.recentTerm || '';
        if (input) input.value = searchState.query;
        syncClearBtn();
        void executeSearch();
      });
    });
  };

  const syncClearBtn = () => {
    if (clearBtn) clearBtn.hidden = !searchState.query;
  };

  const renderFacets = (genres = [], decades = []) => {
    if (!facetsEl) return;
    const genrePills = [
      `<button class="nf-facet-pill${searchState.genre === 'all' ? ' is-active' : ''}" type="button" data-facet-genre="all" tabindex="0">All Genres</button>`,
      ...genres.map(
        (g) =>
          `<button class="nf-facet-pill${searchState.genre.toLowerCase() === g.name.toLowerCase() ? ' is-active' : ''}" type="button" data-facet-genre="${escapeHtml(g.name)}" tabindex="0">${escapeHtml(g.name)} <span class="nf-facet-count">${g.count}</span></button>`,
      ),
    ].join('');

    const decadePills = decades.length
      ? [
          `<button class="nf-facet-pill nf-facet-pill--era${searchState.decade === 'all' ? ' is-active' : ''}" type="button" data-facet-decade="all" tabindex="0">Any Era</button>`,
          ...decades.map(
            (d) =>
              `<button class="nf-facet-pill nf-facet-pill--era${searchState.decade === d ? ' is-active' : ''}" type="button" data-facet-decade="${escapeHtml(d)}" tabindex="0">${escapeHtml(decadeLabel(d))}</button>`,
          ),
        ].join('')
      : '';

    facetsEl.innerHTML = `
      <div class="nf-facet-row" role="group" aria-label="Browse by genre">${genrePills}</div>
      ${decadePills ? `<div class="nf-facet-row nf-facet-row--era" role="group" aria-label="Browse by decade">${decadePills}</div>` : ''}`;

    facetsEl.querySelectorAll('[data-facet-genre]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.facetGenre || 'all';
        searchState.genre = searchState.genre === next && next !== 'all' ? 'all' : next;
        void executeSearch();
      });
    });
    facetsEl.querySelectorAll('[data-facet-decade]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const next = btn.dataset.facetDecade || 'all';
        searchState.decade = searchState.decade === next && next !== 'all' ? 'all' : next;
        void executeSearch();
      });
    });
  };

  const executeSearch = async ({ saveHistory = false } = {}) => {
    const seq = ++requestSeq;
    const params = new URLSearchParams();
    if (searchState.query.trim()) params.set('q', searchState.query.trim());
    if (searchState.type !== 'all') params.set('type', searchState.type);
    if (searchState.genre !== 'all') params.set('genre', searchState.genre);
    if (searchState.decade !== 'all') params.set('decade', searchState.decade);

    try {
      const data = await fetchJson(`/api/tv/search?${params.toString()}`);
      if (seq !== requestSeq || currentNav !== 'search') return;

      renderFacets(data.genres || [], data.decades || []);

      const hasActiveFilters = Boolean(
        searchState.query.trim() ||
          searchState.type !== 'all' ||
          searchState.genre !== 'all' ||
          searchState.decade !== 'all',
      );

      if (!hasActiveFilters) {
        const movieCount = data.totalLibrary?.movies ?? 0;
        const seriesCount = data.totalLibrary?.series ?? 0;
        if (headingEl) headingEl.textContent = 'Popular & Recently Added';
        if (countEl) {
          countEl.textContent = `${movieCount.toLocaleString()} ${movieCount === 1 ? 'movie' : 'movies'} · ${seriesCount.toLocaleString()} ${seriesCount === 1 ? 'show' : 'shows'}`;
        }
        const picks = data.suggestions || [];
        if (resultsEl) {
          resultsEl.innerHTML = picks.length
            ? picks.map((item) => posterButton(item)).join('')
            : '<div class="empty">Your library is empty.</div>';
          bindPosterClicks(resultsEl);
        }
        if (suggestionsWrap) suggestionsWrap.hidden = true;
        return;
      }

      if (saveHistory && searchState.query.trim().length >= 2) {
        saveRecentSearch(searchState.query.trim());
        renderRecents();
      }

      const labelParts = [];
      if (searchState.query.trim()) labelParts.push(`"${searchState.query.trim()}"`);
      if (searchState.genre !== 'all') labelParts.push(searchState.genre);
      if (searchState.decade !== 'all') labelParts.push(decadeLabel(searchState.decade));
      if (searchState.type === 'movie') labelParts.push('Movies');
      if (searchState.type === 'series') labelParts.push('TV Shows');

      if (headingEl) headingEl.textContent = `Results for ${labelParts.join(' · ')}`;
      const total = data.totalMatches ?? (data.items || []).length;
      if (countEl) {
        const shown = (data.items || []).length;
        countEl.textContent =
          total > shown
            ? `Showing top ${shown} of ${total.toLocaleString()} matches`
            : `${total.toLocaleString()} ${total === 1 ? 'match' : 'matches'}`;
      }

      if ((data.items || []).length > 0) {
        const matchedCols = Array.isArray(data.matchedCollections) ? data.matchedCollections : [];
        const collectionBanner = matchedCols.length
          ? `<div class="nf-search-collection-banner">
               ${matchedCols
                 .map(
                   (col) =>
                     `<span class="nf-collection-chip">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M4 6h16v2H4V6zm2-4h12v2H6V2zm14 8H4a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2zm0 10H4v-8h16v8z"/></svg>
                        <span>${escapeHtml(col.name)} · ${col.count} movies · Release order</span>
                      </span>`,
                 )
                 .join('')}
             </div>`
          : '';
        if (resultsEl) {
          resultsEl.innerHTML = collectionBanner + data.items.map((item) => posterButton(item)).join('');
          bindPosterClicks(resultsEl);
        }
        if (suggestionsWrap) suggestionsWrap.hidden = true;
      } else {
        if (resultsEl) {
          resultsEl.innerHTML = `<div class="nf-search-empty">No matches for ${escapeHtml(labelParts.join(' · '))}. Try a different spelling, year, or genre.</div>`;
        }
        const fallback = data.suggestions || [];
        if (suggestionsWrap && suggestionsEl && fallback.length) {
          suggestionsWrap.hidden = false;
          suggestionsEl.innerHTML = fallback.slice(0, 12).map((item) => posterButton(item)).join('');
          bindPosterClicks(suggestionsEl);
        } else if (suggestionsWrap) {
          suggestionsWrap.hidden = true;
        }
      }
    } catch (error) {
      if (resultsEl) {
        resultsEl.innerHTML = `<div class="empty">Search failed: ${escapeHtml(error.message)}</div>`;
      }
    }
  };

  const scheduleSearch = (saveHistory = false) => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      void executeSearch({ saveHistory });
    }, 140);
  };

  input?.addEventListener('input', () => {
    searchState.query = input.value;
    syncClearBtn();
    scheduleSearch(false);
  });

  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      clearTimeout(debounceTimer);
      void executeSearch({ saveHistory: true });
      const firstResult = resultsEl?.querySelector('.poster');
      if (firstResult) firstResult.focus();
    }
  });

  clearBtn?.addEventListener('click', () => {
    searchState.query = '';
    if (input) {
      input.value = '';
      input.focus();
    }
    syncClearBtn();
    void executeSearch();
  });

  screen.querySelectorAll('[data-kbd-char]').forEach((btn) => {
    btn.addEventListener('click', () => {
      searchState.query = `${searchState.query}${btn.dataset.kbdChar || ''}`;
      if (input) input.value = searchState.query;
      syncClearBtn();
      scheduleSearch(false);
    });
  });

  screen.querySelectorAll('[data-kbd-action]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.kbdAction;
      if (action === 'space') {
        if (searchState.query && !searchState.query.endsWith(' ')) {
          searchState.query = `${searchState.query} `;
        }
      } else if (action === 'backspace') {
        searchState.query = searchState.query.slice(0, -1);
      } else if (action === 'clear') {
        searchState.query = '';
        searchState.genre = 'all';
        searchState.decade = 'all';
      }
      if (input) input.value = searchState.query;
      syncClearBtn();
      scheduleSearch(false);
    });
  });

  screen.querySelectorAll('[data-search-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      searchState.type = btn.dataset.searchType || 'all';
      screen.querySelectorAll('[data-search-type]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.searchType === searchState.type);
      });
      void executeSearch();
    });
  });

  document.getElementById('nf-recent-clear')?.addEventListener('click', () => {
    try {
      localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      /* ignore */
    }
    renderRecents();
  });

  // Save search term into Recent Searches whenever the user opens a search result
  resultsEl?.addEventListener('click', () => {
    if (searchState.query.trim().length >= 2) {
      saveRecentSearch(searchState.query.trim());
    }
  });

  renderRecents();
  await executeSearch();
  if (document.documentElement.classList.contains('firetv')) {
    screen.querySelector('.nf-kbd-key')?.focus({ preventScroll: true });
  } else {
    input?.focus({ preventScroll: true });
  }
}

async function playSeries(id, { fromStart = false } = {}) {
  const series = await fetchJson(`/api/tv/series/${id}`);
  playEpisode(pickSeriesPlayEpisode(series), displayTitle(series.title), {
    fromStart,
    series,
  });
}

function playbackWarning(_item) {
  return '';
}

async function setWatched(kind, id, watched) {
  const path = kind === 'episode' ? `/api/tv/episodes/${id}/watched` : `/api/tv/movies/${id}/watched`;
  await fetch(path, {
    method: 'POST',
    headers: tvHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ watched }),
  });
}

async function setWatchlistOnClient(mediaType, mediaId, onList) {
  const response = await fetch('/api/tv/watchlist', {
    method: 'POST',
    headers: tvHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ mediaType, mediaId, onList }),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(text || `Watchlist update failed (${response.status})`);
  }
  return response.json();
}

function syncWatchlistButton(button, onList) {
  if (!(button instanceof HTMLElement)) return;
  button.dataset.watchlistOn = onList ? '1' : '0';
  button.setAttribute('aria-pressed', onList ? 'true' : 'false');
  button.setAttribute('aria-label', onList ? 'Remove from My List' : 'Add to My List');
  // Keep label text identical so the hero action row does not wrap to a new line.
  const path = onList ? 'M19 13H5v-2h14v2z' : 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z';
  const svg = button.querySelector('svg path');
  if (svg) {
    svg.setAttribute('d', path);
    return;
  }
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${path}"></path></svg><span>My List</span>`;
}

function bindWatchlistButtons(root) {
  root?.querySelectorAll('[data-watchlist-type]').forEach((button) => {
    button.addEventListener('click', async () => {
      const mediaType = button.dataset.watchlistType === 'series' ? 'series' : 'movie';
      const mediaId = Number(button.dataset.watchlistId);
      if (!Number.isFinite(mediaId) || mediaId <= 0) return;
      const nextOn = button.dataset.watchlistOn !== '1';
      const prevOn = !nextOn;
      syncWatchlistButton(button, nextOn);
      // Keep carousel item state in sync so slide-back stays correct.
      const heroItem = homeHeroItems.find((item) => item.type === mediaType && item.id === mediaId);
      if (heroItem) heroItem.inWatchlist = nextOn;
      try {
        await setWatchlistOnClient(mediaType, mediaId, nextOn);
      } catch {
        syncWatchlistButton(button, prevOn);
        if (heroItem) heroItem.inWatchlist = prevOn;
      }
    });
  });
}

const RATING_OPTIONS = [
  { value: 'okay', label: "It's Okay" },
  { value: 'good', label: 'Good' },
  { value: 'great', label: 'Great' },
];

function ratingThumbSvg(tier) {
  if (tier === 'okay') {
    // Neutral face
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10" r="1.1" fill="currentColor"/><circle cx="15" cy="10" r="1.1" fill="currentColor"/><path d="M8.5 15.2h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  }
  if (tier === 'good') {
    // Slight smile
    return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10" r="1.1" fill="currentColor"/><circle cx="15" cy="10" r="1.1" fill="currentColor"/><path d="M8.6 14.2c1.1 1.4 2.6 2.1 3.4 2.1s2.3-.7 3.4-2.1" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  }
  // Big smile / great
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="9" cy="10" r="1.15" fill="currentColor"/><circle cx="15" cy="10" r="1.15" fill="currentColor"/><path d="M8.2 13.4c1.3 2.4 3 3.5 3.8 3.5s2.5-1.1 3.8-3.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M12 3.2l.7 1.5 1.6.2-1.2 1.1.3 1.6L12 6.8l-1.4.8.3-1.6-1.2-1.1 1.6-.2z" fill="currentColor"/></svg>`;
}

async function saveUserRating(kind, id, rating) {
  const endpoint =
    kind === 'series'
      ? `/api/tv/series/${id}/rating`
      : kind === 'episode'
        ? `/api/tv/episodes/${id}/rating`
        : `/api/tv/movies/${id}/rating`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: tvHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ rating }),
  });
  if (!res.ok) throw new Error('Could not save rating');
  return res.json();
}

function renderDetailRatingStrip(kind, id, currentRating = null) {
  return `
    <div class="detail-rating-bar" data-rating-kind="${escapeHtml(kind)}" data-rating-id="${id}" data-current-rating="${escapeHtml(currentRating || '')}" role="group" aria-label="Rate this title">
      <span class="detail-rating-label">Your Rating</span>
      <div class="detail-rating-pills">
        ${RATING_OPTIONS.map(
          (opt) => `
          <button
            type="button"
            class="rating-pill rating-pill--${opt.value}${currentRating === opt.value ? ' is-active' : ''}"
            data-rate-value="${opt.value}"
            aria-pressed="${currentRating === opt.value ? 'true' : 'false'}"
            tabindex="0"
          >
            ${ratingThumbSvg(opt.value)}
            <span>${escapeHtml(opt.label)}</span>
          </button>`,
        ).join('')}
      </div>
    </div>`;
}

function bindRatingContainer(container, { onSaved } = {}) {
  if (!container) return;
  const rawKind = String(container.dataset.ratingKind || 'movie');
  const kind = rawKind === 'series' || rawKind === 'episode' ? rawKind : 'movie';
  const id = Number(container.dataset.ratingId);
  if (!id) return;

  container.querySelectorAll('[data-rate-value]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const value = btn.dataset.rateValue;
      const current = container.dataset.currentRating || '';
      const next = current === value ? null : value;
      container.dataset.currentRating = next || '';
      container.querySelectorAll('[data-rate-value]').forEach((b) => {
        const active = b.dataset.rateValue === next;
        b.classList.toggle('is-active', active);
        b.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      try {
        await saveUserRating(kind, id, next);
        if (typeof onSaved === 'function') onSaved(next);
      } catch {
        /* ignore transient errors */
      }
    });
  });
}

function formatFileSize(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`;
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

function formatReleaseDate(iso) {
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

async function showMovie(id) {
  teardownHeroPreview();
  stopDownloadRefresh();
  closeHolidaysPopover({ restoreFocus: false });
  closeSportsTickerModal({ restoreFocus: false });
  const subsPromise = fetchJson(`/api/tv/movies/${id}/subtitles`).catch(() => ({ items: [] }));
  const movie = await fetchJson(`/api/tv/movies/${id}`);
  // Subtitle lookup can hit the NAS / OpenSubtitles — never hold the detail screen for it.
  const subs = await Promise.race([subsPromise, wait(400).then(() => null)]);
  const pickPreferredSub = (list) => (list?.items || []).find((item) => item.preferred) || (list?.items || [])[0];
  const preferredSub = subs ? pickPreferredSub(subs) : null;
  const resume = resumeLabel(movie);
  const playText = resume || 'Play';
  const extra = movie.extra || {};
  const mediaInfo = movie.mediaInfo || null;

  // Subtle watched progress bar on the poster when partially watched
  const startSec = effectiveStartAt(movie);
  const totalSec =
    (Number(movie.durationSeconds) > 0 ? Number(movie.durationSeconds) : 0) ||
    (Number(movie.runtimeMinutes) > 0 ? Number(movie.runtimeMinutes) * 60 : 0);
  const progressPct =
    !movie.watched && startSec > 0 && totalSec > 0
      ? Math.max(2, Math.min(98, Math.round((startSec / totalSec) * 100)))
      : 0;

  // Top editorial badges: certification & scores only (keep technical stream specs in the specs panel)
  const badges = [];
  if (extra.certification) {
    badges.push(`<span class="detail-badge detail-badge--cert">${escapeHtml(extra.certification)}</span>`);
  }
  if (extra.imdbRating) {
    const votes = extra.imdbVotes ? ` (${extra.imdbVotes})` : '';
    badges.push(`<span class="detail-badge detail-badge--imdb">IMDb ★ ${escapeHtml(extra.imdbRating)}/10${escapeHtml(votes)}</span>`);
  }
  const tmdbScore = extra.tmdbRating ?? movie.rating;
  if (tmdbScore != null) {
    const tmdbVotes = extra.tmdbVotes ? ` (${Number(extra.tmdbVotes).toLocaleString()})` : '';
    badges.push(`<span class="detail-badge detail-badge--tmdb">TMDB ★ ${escapeHtml(tmdbScore)}/10${escapeHtml(tmdbVotes)}</span>`);
  }
  if (extra.rottenTomatoes) {
    badges.push(`<span class="detail-badge detail-badge--rt">RT ${escapeHtml(extra.rottenTomatoes)}</span>`);
  }
  if (extra.metacritic) {
    badges.push(`<span class="detail-badge">Metacritic ${escapeHtml(extra.metacritic)}</span>`);
  }

  const metaLine = [
    movie.year,
    movie.genres,
    movie.runtimeMinutes ? `${movie.runtimeMinutes} min` : null,
    movie.watched ? 'Watched' : null,
  ]
    .filter(Boolean)
    .join(' · ');

  // Left panel: Story & People Credits
  const topCredits = [];
  if (extra.directors?.length) {
    topCredits.push({ label: 'Director', value: extra.directors.join(', ') });
  }
  if (extra.writers?.length) {
    topCredits.push({ label: 'Writers', value: extra.writers.join(', ') });
  }
  if (extra.studios?.length) {
    topCredits.push({ label: 'Studio', value: extra.studios.join(', ') });
  }
  const castItems = Array.isArray(extra.cast) ? extra.cast.slice(0, 8) : [];
  const hasCreditsPanel = topCredits.length > 0 || castItems.length > 0;

  // Right panel: Release & Technical Playback Specs
  const specs = [];
  if (extra.releaseDate) {
    specs.push({ label: 'Released', value: formatReleaseDate(extra.releaseDate) });
  }
  if (extra.languages?.length) {
    specs.push({ label: 'Language', value: extra.languages.join(', ') });
  }
  if (mediaInfo?.audioTracks?.length) {
    const trackText =
      mediaInfo.audioTracks.length > 1
        ? `${mediaInfo.audioTracks.length} tracks · ${mediaInfo.audioTracks.map((t) => t.label).join(' / ')}`
        : mediaInfo.audioTracks[0].label;
    specs.push({ label: 'Audio', value: trackText });
  }
  const videoText = [
    mediaInfo?.resolution ? `${mediaInfo.resolution}${mediaInfo.hdr ? ' HDR' : ''}` : null,
    mediaInfo?.videoCodec || null,
  ]
    .filter(Boolean)
    .join(' · ');
  if (videoText) {
    specs.push({ label: 'Video', value: videoText });
  }
  const fileText = [
    movie.container ? String(movie.container).toUpperCase() : null,
    formatFileSize(movie.fileSize),
  ]
    .filter(Boolean)
    .join(' · ');
  if (fileText) {
    specs.push({ label: 'File', value: fileText });
  }
  specs.push({
    label: 'Subtitles',
    value: preferredSub ? preferredSub.label : subs ? 'On first play' : 'Checking…',
    key: 'subtitles',
  });

  screen.innerHTML = `
    <section class="detail detail--movie">
      <div class="detail-poster">
        ${posterMarkup(movie)}
        ${
          progressPct > 0
            ? `<div class="detail-poster-progress" aria-label="${progressPct}% watched">
                 <div class="detail-poster-progress-track">
                   <div class="detail-poster-progress-fill" style="width:${progressPct}%"></div>
                 </div>
               </div>`
            : ''
        }
      </div>
      <div class="detail-main">
        <button class="btn btn-secondary detail-back-btn" type="button" id="detail-back" tabindex="0">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
          Back
        </button>
        <h1>${escapeHtml(displayTitle(movie.title))}</h1>
        ${extra.tagline ? `<p class="detail-tagline">“${escapeHtml(extra.tagline)}”</p>` : ''}
        <div class="detail-meta-strip">
          ${metaLine ? `<span class="detail-meta-text">${escapeHtml(metaLine)}</span>` : ''}
          ${badges.length ? `<div class="detail-badges">${badges.join('')}</div>` : ''}
        </div>
        <p class="detail-synopsis">${escapeHtml(movie.overview || 'No plot summary available yet.')}</p>
        ${playbackWarning(movie)}
        <div class="hero-actions detail-actions">
          <button class="btn btn-primary" type="button" id="detail-play" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
            ${escapeHtml(playText)}
          </button>
          ${canRestartFromStart(movie) ? playFromStartButton('id="detail-play-start"') : ''}
          <button class="btn btn-secondary" type="button" id="detail-trailer" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/></svg>
            Trailer
          </button>
          <button class="btn btn-secondary" type="button" id="detail-watched" tabindex="0">
            ${movie.watched ? 'Mark unwatched' : 'Mark watched'}
          </button>
          <button class="btn btn-secondary" type="button" id="detail-watchlist" data-watchlist-type="movie" data-watchlist-id="${movie.id}" data-watchlist-on="${movie.inWatchlist ? '1' : '0'}" aria-pressed="${movie.inWatchlist ? 'true' : 'false'}" aria-label="${movie.inWatchlist ? 'Remove from My List' : 'Add to My List'}" tabindex="0"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${movie.inWatchlist ? 'M19 13H5v-2h14v2z' : 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z'}"/></svg><span>My List</span></button>
        </div>
        ${renderDetailRatingStrip('movie', movie.id, movie.userRating || null)}
        <div class="detail-panels ${hasCreditsPanel ? '' : 'detail-panels--single'}">
          ${
            hasCreditsPanel
              ? `<div class="detail-panel detail-panel--credits">
                   <div class="detail-panel-heading">Credits &amp; Cast</div>
                   ${
                     topCredits.length
                       ? `<div class="detail-credits-top">
                            ${topCredits
                              .map(
                                (c) => `<div class="detail-fact">
                                  <span class="detail-fact-label">${escapeHtml(c.label)}</span>
                                  <span class="detail-fact-value">${escapeHtml(c.value)}</span>
                                </div>`,
                              )
                              .join('')}
                          </div>`
                       : ''
                   }
                   ${
                     castItems.length
                       ? `<div class="detail-cast-section">
                            <span class="detail-fact-label">Starring</span>
                            <div class="detail-cast-grid">
                              ${castItems
                                .map(
                                  (c) => `<div class="detail-cast-item">
                                    <span class="detail-cast-name">${escapeHtml(c.name)}</span>
                                    ${c.character ? `<span class="detail-cast-role">${escapeHtml(c.character)}</span>` : ''}
                                  </div>`,
                                )
                                .join('')}
                            </div>
                          </div>`
                       : ''
                   }
                 </div>`
              : ''
          }
          <div class="detail-panel detail-panel--specs">
            <div class="detail-panel-heading">Details &amp; Playback</div>
            <dl class="detail-specs-list">
              ${specs
                .map(
                  (s) => `<div class="detail-spec-row">
                    <dt>${escapeHtml(s.label)}</dt>
                    <dd${s.key ? ` data-spec="${escapeHtml(s.key)}"` : ''}>${escapeHtml(s.value)}</dd>
                  </div>`,
                )
                .join('')}
            </dl>
          </div>
        </div>
      </div>
    </section>
    ${
      movie.collection && Array.isArray(movie.collection.items) && movie.collection.items.length > 1
        ? `<section class="row detail-collection-row">
             <div class="row-heading">
               <h2 class="row-title">More in ${escapeHtml(movie.collection.name)}</h2>
               <span class="row-pill row-pill-soft">${movie.collection.items.length} movies · Release order</span>
             </div>
             <div class="rail">
               ${movie.collection.items
                 .map((item) => {
                   const isCurrent = item.id === movie.id;
                   const cardHtml = posterButton(item, { showNewBadge: false });
                   if (!isCurrent) return cardHtml;
                   return cardHtml
                     .replace('class="poster ', 'class="poster is-current-collection ')
                     .replace('<div class="poster-frame">', '<div class="poster-frame"><span class="poster-viewing-badge">Viewing</span>');
                 })
                 .join('')}
             </div>
           </section>`
        : ''
    }`;

  if (!subs) {
    const subsCell = screen.querySelector('[data-spec="subtitles"]');
    void subsPromise.then((late) => {
      if (!subsCell?.isConnected) return;
      const sub = pickPreferredSub(late);
      subsCell.textContent = sub ? sub.label : 'On first play';
    });
  }

  bindRatingContainer(screen.querySelector('.detail-rating-bar'), {
    onSaved: (val) => {
      movie.userRating = val;
    },
  });
  bindPosterClicks(screen);

  document.getElementById('detail-back').addEventListener('click', () => {
    void showHome();
  });
  document.getElementById('detail-play').addEventListener('click', () => {
    void playMovie(movie.id, movie);
  });
  document.getElementById('detail-play-start')?.addEventListener('click', () => {
    void playMovie(movie.id, movie, { fromStart: true });
  });
  document.getElementById('detail-trailer')?.addEventListener('click', (event) => {
    void playTrailerForMedia('movie', movie.id, displayTitle(movie.title), event.currentTarget, movie);
  });
  document.getElementById('detail-watched').addEventListener('click', async () => {
    await setWatched('movie', movie.id, !movie.watched);
    void showMovie(id);
  });
  bindWatchlistButtons(screen);
  document.getElementById('detail-play').focus();
}

function pickSeriesPlayEpisode(series) {
  const episodes = series.episodes || [];
  if (!episodes.length) return null;
  return (
    episodes.find((episode) => effectiveStartAt(episode) > 0) ||
    episodes.find((episode) => !episode.watched) ||
    episodes[0]
  );
}

/** Don't resume from credits / near-end — those feel like "stuck at the end". */
function effectiveStartAt(item) {
  if (!item || item.watched) return 0;
  const pos = Number(item.resumePositionSeconds) || 0;
  if (pos <= 15) return 0;
  const runtimeSec =
    (Number(item.runtimeMinutes) > 0 ? Number(item.runtimeMinutes) * 60 : 0) ||
    (Number(item.durationSeconds) > 0 ? Number(item.durationSeconds) : 0);
  if (runtimeSec > 0 && (pos / runtimeSec >= 0.85 || runtimeSec - pos <= 60)) return 0;
  return pos;
}

function episodeCode(episode) {
  if (!episode) return '';
  return `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`;
}

function findNextEpisodeInSeries(series, currentEpisode) {
  const episodes = series?.episodes || [];
  if (!episodes.length || !currentEpisode) return null;
  const idx = episodes.findIndex((e) => e.id === currentEpisode.id);
  if (idx >= 0 && idx + 1 < episodes.length) return episodes[idx + 1];
  return null;
}

function playEpisode(episode, seriesTitle, { fromStart = false, series = null, nextEpisode = null } = {}) {
  if (!episode) return;
  const code = episodeCode(episode);
  const label = `${code} — ${episode.title || seriesTitle || 'Episode'}`;
  const resolvedNext = nextEpisode || (series ? findNextEpisodeInSeries(series, episode) : null);
  const resolvedSeriesId = series?.id || episode.seriesId || null;
  const resolvedSeriesTitle = displayTitle(series?.title || seriesTitle || episode.seriesTitle || 'TV Series');
  openPlayer(label, episode.playUrl || `/media/episode/${episode.id}`, {
    episodeId: episode.id,
    seriesId: resolvedSeriesId,
    seriesTitle: resolvedSeriesTitle,
    mediaTitle: episode.title || resolvedSeriesTitle,
    episodeLabel: `${code}${episode.title ? ` · ${episode.title}` : ''}`,
    ratingKind: 'episode',
    ratingId: episode.id,
    // Never preselect — each episode is rated independently.
    userRating: null,
    backdropUrl: series?.backdropUrl || episode.backdropUrl || series?.posterUrl || episode.posterUrl || null,
    nextEpisode: resolvedNext
      ? {
          ...resolvedNext,
          seriesId: resolvedSeriesId,
          seriesTitle: resolvedSeriesTitle,
        }
      : null,
    series,
    startAt: fromStart ? 0 : effectiveStartAt(episode),
    runtimeSeconds: Number(episode.runtimeMinutes) > 0 ? Number(episode.runtimeMinutes) * 60 : 0,
    container: episode.container,
    browserPlayable: episode.browserPlayable,
    subtitlesUrl: `/api/tv/episodes/${episode.id}/subtitles`,
  });
}

async function resumeEpisode(id) {
  const episode = await fetchJson(`/api/tv/episodes/${id}`);
  playEpisode(
    {
      id: episode.id,
      seriesId: episode.seriesId,
      seriesTitle: episode.seriesTitle,
      season: episode.season,
      episode: episode.episode,
      title: episode.title,
      playUrl: episode.playUrl,
      resumePositionSeconds: episode.resumePositionSeconds,
      container: episode.container,
      browserPlayable: episode.browserPlayable,
      backdropUrl: episode.backdropUrl,
      posterUrl: episode.posterUrl,
      userRating: episode.userRating ?? null,
    },
    episode.seriesTitle,
    { nextEpisode: episode.nextEpisode || null },
  );
}

function renderEpisodeListings(series, primaryEpisodeId = null) {
  const episodes = series.episodes || [];
  if (!episodes.length) {
    return '<div class="empty">No episodes imported yet.</div>';
  }

  const bySeason = new Map();
  for (const episode of episodes) {
    const season = Number(episode.season) || 0;
    const list = bySeason.get(season) || [];
    list.push(episode);
    bySeason.set(season, list);
  }

  return [...bySeason.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([season, seasonEpisodes]) => {
      const rows = seasonEpisodes
        .slice()
        .sort((a, b) => (a.episode || 0) - (b.episode || 0))
        .map((episode) => {
          const code = `S${String(episode.season).padStart(2, '0')}E${String(episode.episode).padStart(2, '0')}`;
          const resume = resumeLabel(episode);
          const stateBits = [
            episode.watched ? 'Watched' : null,
            resume || null,
            episode.runtimeMinutes ? `${episode.runtimeMinutes} min` : null,
            episode.browserPlayable === false ? String(episode.container || 'mkv').toUpperCase() : null,
          ].filter(Boolean);
          // Avoid duplicating "Play from start" when the top header already targets this episode.
          const restartBtn =
            canRestartFromStart(episode) && episode.id !== primaryEpisodeId
              ? `<button class="btn btn-secondary episode-restart" type="button" data-play-episode="${episode.id}" data-play-from-start="1" tabindex="0">From start</button>`
              : '';
          return `
          <div class="episode-row ${episode.watched ? 'is-watched' : ''}">
            <button class="episode-main" type="button" data-play-episode="${episode.id}" tabindex="0">
              <div class="episode-code">${escapeHtml(code)}</div>
              <div class="episode-copy">
                <strong>${escapeHtml(episode.title || 'Episode')}</strong>
                <span>${escapeHtml(episode.overview || 'Ready to play')}</span>
                ${stateBits.length ? `<em>${escapeHtml(stateBits.join(' · '))}</em>` : ''}
              </div>
            </button>
            ${restartBtn}
            <button class="btn btn-secondary episode-watched" type="button" data-watched-episode="${episode.id}" tabindex="0">
              ${episode.watched ? 'Mark unwatched' : 'Mark watched'}
            </button>
          </div>`;
        })
        .join('');

      return `
        <section class="season-block">
          <h3 class="season-heading">Season ${season}</h3>
          <div class="list episode-list">${rows}</div>
        </section>`;
    })
    .join('');
}

async function showSeries(id) {
  teardownHeroPreview();
  stopDownloadRefresh();
  closeHolidaysPopover({ restoreFocus: false });
  closeSportsTickerModal({ restoreFocus: false });
  const series = await fetchJson(`/api/tv/series/${id}`);
  const playEpisodeItem = pickSeriesPlayEpisode(series);
  const epCode = episodeCode(playEpisodeItem);
  const resumeText = playEpisodeItem ? resumeLabel(playEpisodeItem) : '';
  const playText = playEpisodeItem
    ? resumeText
      ? `Resume ${epCode} (${formatClock(effectiveStartAt(playEpisodeItem))})`
      : `Play ${epCode}`
    : 'Play';
  const episodeCount = (series.episodes || []).length;
  const listings = renderEpisodeListings(series, playEpisodeItem?.id ?? null);

  screen.innerHTML = `
    <section class="detail series-listings">
      <div class="detail-poster">${posterMarkup(series)}</div>
      <div class="detail-main">
        <button class="btn btn-secondary detail-back-btn" type="button" id="detail-back" tabindex="0">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg>
          Back
        </button>
        <h1>${escapeHtml(displayTitle(series.title))}</h1>
        <div class="meta">${escapeHtml(
          [series.genres || 'Television series', series.year, episodeCount ? `${episodeCount} episodes` : null]
            .filter(Boolean)
            .join(' · '),
        )}</div>
        <p>${escapeHtml(series.overview || 'No plot summary available yet.')}</p>
        ${playbackWarning(playEpisodeItem)}
        <div class="hero-actions" style="margin-top:22px">
          <button class="btn btn-primary" type="button" id="detail-play" tabindex="0" ${playEpisodeItem ? '' : 'disabled'}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
            ${escapeHtml(playText)}
          </button>
          ${
            playEpisodeItem && canRestartFromStart(playEpisodeItem)
              ? playFromStartButton('id="detail-play-start"')
              : ''
          }
          <button class="btn btn-secondary" type="button" id="detail-trailer" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M18 4l2 4h-3l-2-4h-2l2 4h-3l-2-4H8l2 4H7L5 4H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V4h-4z"/></svg>
            Trailer
          </button>
          <button class="btn btn-secondary" type="button" id="detail-watchlist" data-watchlist-type="series" data-watchlist-id="${series.id}" data-watchlist-on="${series.inWatchlist ? '1' : '0'}" aria-pressed="${series.inWatchlist ? 'true' : 'false'}" aria-label="${series.inWatchlist ? 'Remove from My List' : 'Add to My List'}" tabindex="0"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="${series.inWatchlist ? 'M19 13H5v-2h14v2z' : 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z'}"/></svg><span>My List</span></button>
        </div>
        ${renderDetailRatingStrip('series', series.id, series.userRating || null)}
        <h2 class="row-title series-episodes-title">Episodes</h2>
        ${listings}
      </div>
    </section>`;

  bindRatingContainer(screen.querySelector('.detail-rating-bar'), {
    onSaved: (val) => {
      series.userRating = val;
    },
  });

  document.getElementById('detail-back').addEventListener('click', () => {
    if (currentNav === 'series') void showSeriesList();
    else if (currentNav === 'new') void showNewPopular();
    else void showHome();
  });
  document.getElementById('detail-play')?.addEventListener('click', () => {
    playEpisode(playEpisodeItem, displayTitle(series.title), { series });
  });
  document.getElementById('detail-play-start')?.addEventListener('click', () => {
    playEpisode(playEpisodeItem, displayTitle(series.title), { fromStart: true, series });
  });
  document.getElementById('detail-trailer')?.addEventListener('click', (event) => {
    void playTrailerForMedia('series', series.id, displayTitle(series.title), event.currentTarget, series);
  });
  screen.querySelectorAll('[data-play-episode]').forEach((button) => {
    button.addEventListener('click', () => {
      const episode = (series.episodes || []).find((item) => String(item.id) === String(button.dataset.playEpisode));
      const fromStart = button.dataset.playFromStart === '1';
      if (episode) playEpisode(episode, displayTitle(series.title), { fromStart, series });
    });
  });
  screen.querySelectorAll('[data-watched-episode]').forEach((button) => {
    button.addEventListener('click', async () => {
      const episodeId = Number(button.dataset.watchedEpisode);
      const episode = (series.episodes || []).find((item) => item.id === episodeId);
      await setWatched('episode', episodeId, !episode?.watched);
      void showSeries(id);
    });
  });
  bindWatchlistButtons(screen);
  (document.getElementById('detail-play') || document.getElementById('detail-back')).focus();
}

async function playMovie(id, movieData, { fromStart = false } = {}) {
  const movie = movieData || (await fetchJson(`/api/tv/movies/${id}`));
  openPlayer(displayTitle(movie.title), movie.playUrl, {
    movieId: movie.id,
    mediaTitle: displayTitle(movie.title),
    ratingKind: 'movie',
    ratingId: movie.id,
    userRating: movie.userRating ?? null,
    backdropUrl: movie.backdropUrl || movie.posterUrl || null,
    nextInCollection: movie.nextInCollection || null,
    collectionName: movie.collection?.name || movie.collectionName || null,
    startAt: fromStart ? 0 : effectiveStartAt(movie),
    container: movie.container,
    browserPlayable: movie.browserPlayable,
    subtitlesUrl: `/api/tv/movies/${movie.id}/subtitles`,
  });
}

function isSubtitlesEnabled() {
  const saved = localStorage.getItem(SUBS_PREF_KEY);
  if (saved === null) return true;
  return saved === 'true';
}

function setSubtitlesEnabled(enabled) {
  localStorage.setItem(SUBS_PREF_KEY, enabled ? 'true' : 'false');
  applySubtitleVisibility();
  syncCcToggle();
}

function syncCcToggle() {
  if (!playerCc) return;
  const on = isSubtitlesEnabled();
  const hasTracks = player.textTracks && player.textTracks.length > 0;
  playerCc.classList.toggle('is-on', on && hasTracks);
  playerCc.classList.toggle('is-off', !on || !hasTracks);
  playerCc.setAttribute('aria-pressed', on && hasTracks ? 'true' : 'false');
  playerCc.disabled = !hasTracks;
  playerCc.title = !hasTracks ? 'No subtitles available' : on ? 'Hide subtitles' : 'Show subtitles';
  playerCc.textContent = 'CC';
}

function applySubtitleVisibility() {
  const tracks = player.textTracks;
  if (!tracks || !tracks.length) {
    syncCcToggle();
    return;
  }
  const show = isSubtitlesEnabled();
  for (let i = 0; i < tracks.length; i += 1) {
    if (!show) {
      tracks[i].mode = 'disabled';
      continue;
    }
    tracks[i].mode = i === preferredSubtitleIndex ? 'showing' : 'disabled';
  }
  syncCcToggle();
}

function clearSubtitleTracks() {
  [...player.querySelectorAll('track')].forEach((track) => track.remove());
  preferredSubtitleIndex = 0;
  syncCcToggle();
}

function pickSubtitleTracks(items) {
  if (!items.length) return [];
  const preferred = items.find((item) => item.preferred);
  const english = items.find((item) => item.language === 'en' && item !== preferred);
  // Browsers struggle with dozens of <track> tags — only mount what we need.
  const picked = [];
  if (preferred) picked.push(preferred);
  else if (english) picked.push(english);
  else picked.push(items[0]);
  if (english && preferred && english.url !== preferred.url) picked.push(english);
  return picked.slice(0, 2);
}

async function attachDefaultSubtitles(subtitlesUrl) {
  clearSubtitleTracks();
  if (!subtitlesUrl) {
    syncCcToggle();
    return;
  }
  try {
    const data = await fetchJson(subtitlesUrl);
    const items = pickSubtitleTracks(data.items || []);
    if (!items.length) {
      syncCcToggle();
      return;
    }

    preferredSubtitleIndex = 0;

    const trackEls = items.map((item, index) => {
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.src = item.url;
      track.srclang = item.language || 'en';
      track.label = item.label || item.language || 'Subtitles';
      if (index === 0) track.default = true;
      player.appendChild(track);
      return track;
    });

    const armTracks = () => {
      const tracks = player.textTracks;
      for (let i = 0; i < tracks.length; i += 1) {
        // Force cue load, then show preferred if CC is on.
        tracks[i].mode = 'hidden';
      }
      applySubtitleVisibility();
    };

    // Wait for the preferred track file to load before enabling.
    await Promise.race([
      new Promise((resolve) => {
        const el = trackEls[0];
        if (!el) return resolve();
        el.addEventListener('load', resolve, { once: true });
        el.addEventListener('error', resolve, { once: true });
      }),
      wait(2500),
    ]);

    armTracks();
    shiftSubtitleCues();
    player.addEventListener('loadedmetadata', armTracks, { once: true });
    trackEls.forEach((el) => el.addEventListener('load', shiftSubtitleCues));
  } catch {
    syncCcToggle();
  }
}

function hidePlayerError() {
  if (!playerError) return;
  playerError.classList.add('hidden');
  playerError.textContent = '';
}

function showPlayerError(message) {
  if (!playerError) return;
  playerError.textContent = message;
  playerError.classList.remove('hidden');
}

let activePlaybackContext = null;
let endCountdownTimer = null;
let pendingNativePlayback = null;
/** True once the end card has been shown for the current playback session. */
let endOverlayShownForPlayback = false;
/** True after the viewer cancels autoplay — episode may finish with ratings only. */
let endAutoplayCancelled = false;

/** Show the TV end card this many seconds before the episode finishes. */
const END_CARD_LEAD_SECONDS = 20;
/** Autoplay countdown length when a next episode/movie is available. */
const END_AUTOPLAY_SECONDS = 20;

function isPlayerEndOverlayOpen() {
  return Boolean(playerEndOverlay && !playerEndOverlay.classList.contains('hidden'));
}

function clearEndCountdown() {
  if (endCountdownTimer) {
    window.clearInterval(endCountdownTimer);
    endCountdownTimer = null;
  }
}

function hidePlayerEndOverlay() {
  clearEndCountdown();
  if (!playerEndOverlay) return;
  playerEndOverlay.classList.add('hidden');
  playerEndOverlay.setAttribute('aria-hidden', 'true');
  playerEndOverlay.innerHTML = '';
}

function buildUpNextCountdownBar() {
  return `<div class="player-end-countdown-track" aria-hidden="true">
            <div id="player-end-countdown-fill" class="player-end-countdown-fill" style="transform:scaleX(1)"></div>
          </div>`;
}

function endCardRateTitle(ctx) {
  if (ctx?.episodeLabel) return ctx.episodeLabel;
  return ctx?.mediaTitle || ctx?.title || 'this video';
}

function endCardKindLabel(ctx) {
  if (ctx?.ratingKind === 'episode') return 'episode';
  if (ctx?.ratingKind === 'series') return 'TV show';
  return 'movie';
}

function buildEndCardRatingPills(ctx) {
  if (!ctx?.ratingKind || !ctx?.ratingId) return '';
  const kindLabel = endCardKindLabel(ctx);
  // Never preselect a rating on the end card.
  return `<div class="player-end-ratings" data-rating-kind="${escapeHtml(ctx.ratingKind)}" data-rating-id="${ctx.ratingId}" data-current-rating="" role="group" aria-label="Rate this ${kindLabel}">
            ${RATING_OPTIONS.map(
              (opt) => `
              <button
                type="button"
                class="end-rate-pill end-rate-pill--${opt.value}"
                data-rate-value="${opt.value}"
                aria-pressed="false"
                tabindex="0"
              >
                <span class="end-rate-icon">${ratingThumbSvg(opt.value)}</span>
                <span class="end-rate-label">${escapeHtml(opt.label)}</span>
              </button>`,
            ).join('')}
          </div>`;
}

function transitionEndOverlayToRatingsOnly(ctx) {
  if (!playerEndOverlay || !isPlayerEndOverlayOpen()) return;
  clearEndCountdown();
  endAutoplayCancelled = true;
  const card = playerEndOverlay.querySelector('.player-end-card');
  if (!card) {
    showPlayerEndOverlay(ctx || activePlaybackContext, { ratingsOnly: true });
    return;
  }
  card.classList.add('is-ratings-only');
  const kicker = card.querySelector('.player-end-kicker');
  if (kicker) {
    kicker.textContent = ctx?.episodeLabel
      ? `Finished · ${ctx.episodeLabel}`
      : 'Finished Watching';
  }
  card.querySelector('.player-end-upnext')?.remove();
  const cancelBtn = document.getElementById('player-end-cancel-next');
  cancelBtn?.remove();
  const focusEl =
    card.querySelector('.end-rate-pill') || document.getElementById('player-end-replay');
  focusEl?.focus({ preventScroll: true });
}

function showPlayerEndOverlay(
  ctx,
  { standalone = false, early = false, autoplaySeconds = END_AUTOPLAY_SECONDS, ratingsOnly = false } = {},
) {
  if (!playerEndOverlay || !ctx) return;
  clearEndCountdown();
  endOverlayShownForPlayback = true;
  if (ratingsOnly) endAutoplayCancelled = true;

  const rateTitle = endCardRateTitle(ctx);
  const nextEp = !ratingsOnly ? ctx.nextEpisode || null : null;
  const nextCol = !ratingsOnly && !nextEp ? ctx.nextInCollection || null : null;
  const nextCode = nextEp ? episodeCode(nextEp) : '';
  const hasAutoNext = Boolean(nextEp);
  const hasMovieAutoNext = Boolean(nextCol);
  const showUpNext = (hasAutoNext || hasMovieAutoNext) && !ratingsOnly;
  const autoplayTotal = Math.max(1, Math.round(Number(autoplaySeconds) || END_AUTOPLAY_SECONDS));
  let secondsLeft = autoplayTotal;
  const kicker = ctx.episodeLabel
    ? `${early && !ratingsOnly ? 'Ending soon' : 'Finished'} · ${escapeHtml(ctx.episodeLabel)}`
    : early && !ratingsOnly
      ? 'Ending soon'
      : 'Finished Watching';

  if (standalone && playerShell) {
    // Fire TV return after native ExoPlayer finishes: show the end-of-video card over a blurred backdrop
    playerShell.classList.remove('hidden');
    playerShell.setAttribute('aria-hidden', 'false');
    playerTitle.textContent = ctx.title || rateTitle;
  }

  playerEndOverlay.innerHTML = `
    <div class="player-end-card${ratingsOnly || !showUpNext ? ' is-ratings-only' : ''}">
      ${
        showUpNext
          ? nextEp
            ? `<div class="player-end-upnext">
                 <div class="player-end-upnext-copy">
                   <span class="player-end-upnext-kicker" id="player-end-countdown">Next episode in ${secondsLeft}s</span>
                   <strong class="player-end-upnext-title">${escapeHtml(nextCode)}${nextEp.title ? ` · ${escapeHtml(nextEp.title)}` : ''}</strong>
                   ${nextEp.overview ? `<p class="player-end-upnext-overview">${escapeHtml(nextEp.overview.slice(0, 140))}${nextEp.overview.length > 140 ? '…' : ''}</p>` : ''}
                   ${buildUpNextCountdownBar()}
                 </div>
                 <div class="player-end-upnext-actions">
                   <button id="player-end-play-next" class="btn btn-primary" type="button" tabindex="0">
                     <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                     Play ${escapeHtml(nextCode)} Now
                   </button>
                   <button id="player-end-cancel-next" class="btn btn-secondary" type="button" tabindex="0">
                     Cancel autoplay
                   </button>
                 </div>
               </div>`
            : `<div class="player-end-upnext">
                 <div class="player-end-upnext-copy">
                   <span class="player-end-upnext-kicker" id="player-end-countdown">Next movie in ${secondsLeft}s</span>
                   <strong class="player-end-upnext-title">${escapeHtml(displayTitle(nextCol.title))}${nextCol.year ? ` (${nextCol.year})` : ''}</strong>
                   ${buildUpNextCountdownBar()}
                 </div>
                 <div class="player-end-upnext-actions">
                   <button id="player-end-play-next-movie" class="btn btn-primary" type="button" tabindex="0">
                     <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
                     Play Next Movie Now
                   </button>
                   <button id="player-end-cancel-next" class="btn btn-secondary" type="button" tabindex="0">
                     Cancel autoplay
                   </button>
                 </div>
               </div>`
          : ''
      }

      <div class="player-end-head">
        <span class="player-end-kicker">${kicker}</span>
        <h2 class="player-end-title">How did you rate ${escapeHtml(rateTitle)}?</h2>
        ${buildEndCardRatingPills(ctx)}
      </div>

      <div class="player-end-footer">
        ${
          !standalone
            ? `<button id="player-end-replay" class="btn btn-secondary" type="button" tabindex="0">
                 <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>
                 Replay
               </button>`
            : ''
        }
      </div>
    </div>`;

  playerEndOverlay.classList.remove('hidden');
  playerEndOverlay.setAttribute('aria-hidden', 'false');

  const countdownEl = document.getElementById('player-end-countdown');
  const countdownFill = document.getElementById('player-end-countdown-fill');

  const setCountdownProgress = (left) => {
    const ratio = Math.max(0, Math.min(1, left / autoplayTotal));
    if (countdownFill) countdownFill.style.transform = `scaleX(${ratio})`;
  };
  if (showUpNext) setCountdownProgress(secondsLeft);

  bindRatingContainer(playerEndOverlay.querySelector('.player-end-ratings'), {
    onSaved: (val) => {
      // Keep countdown running — rating should not cancel next episode.
      ctx.userRating = val;
    },
  });

  const launchNextEpisode = () => {
    clearEndCountdown();
    hidePlayerEndOverlay();
    if (!nextEp) return;
    playEpisode(nextEp, ctx.seriesTitle || rateTitle, {
      fromStart: true,
      series: ctx.series || null,
    });
  };

  const launchNextMovie = () => {
    clearEndCountdown();
    hidePlayerEndOverlay();
    if (nextCol) void playMovie(nextCol.id, null, { fromStart: true });
  };

  document.getElementById('player-end-play-next')?.addEventListener('click', launchNextEpisode);
  document.getElementById('player-end-play-next-movie')?.addEventListener('click', launchNextMovie);

  document.getElementById('player-end-cancel-next')?.addEventListener('click', () => {
    // Stop autoplay only — keep the episode playing through to the end.
    endAutoplayCancelled = true;
    clearEndCountdown();
    transitionEndOverlayToRatingsOnly(ctx);
  });

  document.getElementById('player-end-replay')?.addEventListener('click', () => {
    clearEndCountdown();
    endOverlayShownForPlayback = false;
    endAutoplayCancelled = false;
    hidePlayerEndOverlay();
    if (liveStream) startLiveStreamAt(0);
    else {
      player.currentTime = 0;
      void player.play().catch(() => {});
    }
  });

  if (showUpNext) {
    const startedAt = Date.now();
    endCountdownTimer = window.setInterval(() => {
      const elapsed = (Date.now() - startedAt) / 1000;
      secondsLeft = Math.max(0, autoplayTotal - elapsed);
      const whole = Math.ceil(secondsLeft);
      if (countdownEl) {
        countdownEl.textContent = hasAutoNext
          ? `Next episode in ${whole}s`
          : `Next movie in ${whole}s`;
      }
      setCountdownProgress(secondsLeft);
      if (secondsLeft <= 0) {
        if (hasAutoNext) launchNextEpisode();
        else launchNextMovie();
      }
    }, 100);
  }

  const initialFocus =
    document.getElementById('player-end-play-next') ||
    document.getElementById('player-end-play-next-movie') ||
    playerEndOverlay.querySelector('.end-rate-pill') ||
    document.getElementById('player-end-replay');
  initialFocus?.focus({ preventScroll: true });
}

/** Show the end card 20s before a TV episode finishes when a next episode exists. */
function maybeShowEarlyEndOverlay() {
  const ctx = activePlaybackContext;
  if (!ctx?.nextEpisode || !ctx.episodeId) return;
  if (endOverlayShownForPlayback || isPlayerEndOverlayOpen() || endAutoplayCancelled) return;
  if (playerShell?.classList.contains('hidden')) return;
  const dur = playerDuration();
  const pos = playerPosition();
  if (!(dur > END_CARD_LEAD_SECONDS) || !(pos >= 0)) return;
  const remaining = dur - pos;
  if (remaining > END_CARD_LEAD_SECONDS || remaining < 0) return;
  const autoplaySeconds = Math.min(END_AUTOPLAY_SECONDS, Math.max(1, Math.ceil(remaining)));
  showPlayerEndOverlay(ctx, { early: true, autoplaySeconds });
}

/** If the viewer seeks back out of the end window, dismiss the early card so it can reappear. */
function maybeDismissEarlyEndOverlayAfterSeek() {
  if (!endOverlayShownForPlayback || !isPlayerEndOverlayOpen()) return;
  if (!activePlaybackContext?.nextEpisode) return;
  if (endAutoplayCancelled || !endCountdownTimer) return;
  const dur = playerDuration();
  const pos = playerPosition();
  if (!(dur > 0)) return;
  if (dur - pos > END_CARD_LEAD_SECONDS + 2) {
    hidePlayerEndOverlay();
    endOverlayShownForPlayback = false;
  }
}

// Fire TV native ExoPlayer return hook: if the user finished watching a movie/episode
// in ExoPlayer and returned to Newflix, prompt for rating + Up Next seamlessly.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !pendingNativePlayback) return;
  const ctx = pendingNativePlayback;
  pendingNativePlayback = null;
  if (Date.now() - ctx.startedAt < 10_000) return;
  void (async () => {
    try {
      if (ctx.movieId) {
        const fresh = await fetchJson(`/api/tv/movies/${ctx.movieId}`);
        if (fresh?.watched) {
          showPlayerEndOverlay(
            {
              ...ctx,
              userRating: null,
              nextInCollection: fresh.nextInCollection ?? ctx.nextInCollection,
            },
            { standalone: true, ratingsOnly: !fresh.nextInCollection },
          );
        }
      } else if (ctx.episodeId) {
        const fresh = await fetchJson(`/api/tv/episodes/${ctx.episodeId}`);
        if (fresh?.watched) {
          showPlayerEndOverlay(
            {
              ...ctx,
              ratingKind: 'episode',
              ratingId: ctx.episodeId,
              userRating: null,
              nextEpisode: fresh.nextEpisode ?? ctx.nextEpisode,
            },
            { standalone: true, ratingsOnly: !fresh.nextEpisode },
          );
        }
      }
    } catch {
      /* ignore transient refresh errors */
    }
  })();
});

function syncPlayerSeeMore(options = {}) {
  if (!playerSeeMore) return;
  const movieId = Number(options.movieId) || 0;
  const seriesId = Number(options.seriesId) || 0;
  if (movieId > 0) {
    playerSeeMore.hidden = false;
    playerSeeMore.dataset.openType = 'movie';
    playerSeeMore.dataset.openId = String(movieId);
    playerSeeMore.textContent = 'See More';
    return;
  }
  if (seriesId > 0) {
    playerSeeMore.hidden = false;
    playerSeeMore.dataset.openType = 'series';
    playerSeeMore.dataset.openId = String(seriesId);
    playerSeeMore.textContent = 'See More';
    return;
  }
  playerSeeMore.hidden = true;
  delete playerSeeMore.dataset.openType;
  delete playerSeeMore.dataset.openId;
}

function resetSkipSegments() {
  skipSegments = null;
  skipSegmentsDismissed = new Set();
  activeSkipKind = null;
  hideSkipSegmentButton();
}

function hideSkipSegmentButton() {
  if (!playerSkipSegment) return;
  playerSkipSegment.hidden = true;
  playerSkipSegment.classList.add('hidden');
  playerSkipSegment.setAttribute('aria-hidden', 'true');
  activeSkipKind = null;
}

function showSkipSegmentButton(kind, endSec) {
  if (!playerSkipSegment) return;
  const label = kind === 'recap' ? 'Skip Recap' : kind === 'credits' ? 'Skip Credits' : 'Skip Intro';
  playerSkipSegment.textContent = label;
  playerSkipSegment.dataset.kind = kind;
  playerSkipSegment.dataset.endSec = String(endSec);
  playerSkipSegment.hidden = false;
  playerSkipSegment.classList.remove('hidden');
  playerSkipSegment.setAttribute('aria-hidden', 'false');
  activeSkipKind = kind;
}

function activeSkipCandidate(positionSec) {
  if (!skipSegments) return null;
  const pos = Number(positionSec) || 0;
  const dur = playerDuration();
  const order = ['recap', 'intro', 'credits'];
  for (const kind of order) {
    if (skipSegmentsDismissed.has(kind)) continue;
    const seg = skipSegments[kind];
    if (!seg) continue;
    const start = Number(seg.startSec) || 0;
    const end =
      seg.endSec == null || !Number.isFinite(Number(seg.endSec))
        ? dur > 0
          ? dur
          : Number.POSITIVE_INFINITY
        : Number(seg.endSec);
    if (!Number.isFinite(end) || end - start < 3) continue;
    // Show slightly before the segment and until ~1.5s before it ends.
    if (pos >= Math.max(0, start - 0.75) && pos < end - 1.5) {
      return { kind, endSec: end };
    }
  }
  return null;
}

function syncSkipSegmentButton() {
  if (!playerSkipSegment || playerShell?.classList.contains('hidden')) {
    hideSkipSegmentButton();
    return;
  }
  const candidate = activeSkipCandidate(playerPosition());
  if (!candidate) {
    hideSkipSegmentButton();
    return;
  }
  if (activeSkipKind !== candidate.kind) {
    showSkipSegmentButton(candidate.kind, candidate.endSec);
  }
}

async function loadSkipSegments(options = {}) {
  resetSkipSegments();
  const url = options.episodeId
    ? `/api/tv/episodes/${options.episodeId}/skip-segments`
    : options.movieId
      ? `/api/tv/movies/${options.movieId}/skip-segments`
      : null;
  if (!url) return;
  try {
    const data = await fetchJson(url);
    skipSegments = {
      intro: data?.intro || null,
      recap: data?.recap || null,
      credits: data?.credits || null,
    };
    // If we resume past a segment, treat it as already handled.
    const startAt = Math.max(0, Number(options.startAt) || 0);
    for (const kind of ['intro', 'recap', 'credits']) {
      const seg = skipSegments[kind];
      if (!seg) continue;
      if (seg.endSec == null || !Number.isFinite(Number(seg.endSec))) {
        if (startAt >= Number(seg.startSec) + 2) skipSegmentsDismissed.add(kind);
        continue;
      }
      if (startAt >= Number(seg.endSec) - 1) skipSegmentsDismissed.add(kind);
    }
    syncSkipSegmentButton();
  } catch {
    skipSegments = null;
  }
}

function skipActiveSegment() {
  if (!activeSkipKind || !skipSegments?.[activeSkipKind]) return;
  const seg = skipSegments[activeSkipKind];
  const dur = playerDuration();
  const endSec =
    seg.endSec == null || !Number.isFinite(Number(seg.endSec))
      ? dur > 0
        ? Math.max(0, dur - 1)
        : 0
      : Number(seg.endSec);
  skipSegmentsDismissed.add(activeSkipKind);
  hideSkipSegmentButton();
  if (endSec > 0) seekPlaybackTo(endSec + 0.25);
}

function openPlayer(title, src, options = {}) {
  teardownHeroPreview();
  hidePlayerEndOverlay();
  endOverlayShownForPlayback = false;
  endAutoplayCancelled = false;
  resetSkipSegments();
  activePlaybackContext = {
    title,
    src,
    ...options,
    // End card never preselects a rating.
    userRating: null,
  };

  // Fire TV native app: hand off to ExoPlayer so MKV plays reliably.
  if (window.NewflixNative && typeof window.NewflixNative.play === 'function') {
    const kind = options.episodeId ? 'episode' : 'movie';
    const id = options.episodeId || options.movieId || 0;
    const seeMoreId = options.episodeId
      ? Number(options.seriesId) || 0
      : Number(options.movieId) || 0;
    pendingNativePlayback = {
      ...activePlaybackContext,
      startedAt: Date.now(),
    };
    dismissScreensaverIfActive();
    window.NewflixNative.play(
      String(title || ''),
      String(src || ''),
      kind,
      String(id),
      Number(options.startAt || 0) || 0,
      String(seeMoreId || 0),
    );
    return;
  }

  lastFocus = document.activeElement;
  playerTitle.textContent = title;
  syncPlayerSeeMore(options);
  hidePlayerError();
  clearSubtitleTracks();
  dismissScreensaverIfActive();
  playerShell.classList.remove('hidden');
  playerShell.setAttribute('aria-hidden', 'false');
  // Browser only. Fire TV never reaches here; it plays the original file.
  // Always use PicSee chrome (no native video controls) so the bottom bar stays visible with a mouse.
  const transcodeAudio = Boolean(options.episodeId);
  const startAt = Math.max(0, Math.floor(Number(options.startAt) || 0));
  player.muted = false;
  player.volume = 1;
  player.controls = false;
  playerTimeline?.classList.remove('hidden');
  lastPlayerTimeSample = 0;
  playerHasPaintedFrame = false;
  setPlayerLoading(true, { immediate: true });
  if (transcodeAudio) {
    // The live stream has no real length and cannot seek, so PicSee draws its own
    // timeline and restarts the stream at the chosen time.
    liveStream = { baseSrc: src, offset: 0, duration: Number(options.runtimeSeconds) || 0 };
    startLiveStreamAt(startAt);
    void fetchJson(`/media/episode/${options.episodeId}/info`)
      .then((info) => {
        if (liveStream && Number(info?.durationSeconds) > 0) {
          liveStream.duration = Number(info.durationSeconds);
          syncPlayerTimeline();
        }
      })
      .catch(() => {});
  } else {
    liveStream = null;
    player.src = src;
    player.load();
    player.addEventListener(
      'loadedmetadata',
      () => {
        if (options.startAt) player.currentTime = options.startAt;
        void player.play().catch(() => {});
        syncPlayerTimeline();
      },
      { once: true },
    );
  }
  void attachDefaultSubtitles(options.subtitlesUrl);

  const onError = () => {
    setPlayerLoading(false);
    const kind = String(options.container || pathExt(src) || 'this').toUpperCase();
    if (options.browserPlayable === false || kind === 'MKV') {
      showPlayerError(
        `${kind} playback is limited in this browser preview. Chrome often cannot play MKV. Try Edge, or wait for the Fire TV app which will play these files.`,
      );
    } else {
      showPlayerError('Could not play this file in the browser preview.');
    }
  };
  player.addEventListener('error', onError, { once: true });

  if (progressTimer) clearInterval(progressTimer);
  const progressUrl = options.movieId
    ? `/api/tv/movies/${options.movieId}/progress`
    : options.episodeId
      ? `/api/tv/episodes/${options.episodeId}/progress`
      : null;

  player.onended = () => {
    if (progressUrl) {
      const dur = Math.floor(playerDuration());
      void fetch(progressUrl, {
        method: 'POST',
        headers: tvHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          positionSeconds: dur > 0 ? dur : Math.floor(playerPosition()),
          durationSeconds: dur,
        }),
      });
    }
    if (!activePlaybackContext) return;
    // Cancelled autoplay (or already on the card): stay on finished frame with ratings only.
    if (isPlayerEndOverlayOpen()) {
      if (endAutoplayCancelled || !endCountdownTimer) {
        transitionEndOverlayToRatingsOnly(activePlaybackContext);
      }
      // else countdown still running — leave Up Next alone
      return;
    }
    const hasNext = Boolean(
      activePlaybackContext.nextEpisode || activePlaybackContext.nextInCollection,
    );
    showPlayerEndOverlay(activePlaybackContext, {
      ratingsOnly: endAutoplayCancelled || !hasNext,
    });
  };

  if (progressUrl) {
    progressTimer = setInterval(() => {
      if (player.paused || Number.isNaN(player.currentTime)) return;
      void fetch(progressUrl, {
        method: 'POST',
        headers: tvHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          positionSeconds: Math.floor(playerPosition()),
          durationSeconds: Math.floor(playerDuration()),
        }),
      });
    }, 5000);
  }

  void loadSkipSegments(options);
  playerBack.focus();
}

function pathExt(src) {
  const clean = String(src || '').split('?')[0];
  const match = clean.match(/\.([a-z0-9]+)$/i);
  return match ? match[1] : '';
}

function playerPosition() {
  return liveStream ? liveStream.offset + (player.currentTime || 0) : player.currentTime || 0;
}

function playerDuration() {
  if (liveStream) return liveStream.duration || 0;
  return Number.isFinite(player.duration) ? player.duration : 0;
}

function syncPlayerTimeline() {
  if (!playerTimeline || playerTimeline.classList.contains('hidden')) return;
  const dur = playerDuration();
  const pos = seekDragging ? Number(playerSeek.value) : playerPosition();
  if (playerSeek) {
    if (dur > 0) playerSeek.max = String(Math.floor(dur));
    if (!seekDragging) playerSeek.value = String(Math.floor(pos));
  }
  if (playerTime) {
    playerTime.textContent = `${formatClock(pos)} / ${dur > 0 ? formatClock(dur) : '--:--'}`;
  }
  if (playerToggle) {
    playerToggle.textContent = player.paused ? '▶' : '❚❚';
    playerToggle.setAttribute('aria-label', player.paused ? 'Play' : 'Pause');
  }
}

function seekPlaybackTo(seconds) {
  const target = Math.max(0, Math.floor(Number(seconds) || 0));
  if (liveStream) {
    startLiveStreamAt(target);
    return;
  }
  const dur = playerDuration();
  player.currentTime = dur > 0 ? Math.min(target, Math.max(0, Math.floor(dur) - 1)) : target;
  void player.play().catch(() => {});
  syncPlayerTimeline();
}

function startLiveStreamAt(seconds) {
  if (!liveStream) return;
  const dur = playerDuration();
  let start = Math.max(0, Math.floor(seconds || 0));
  if (dur > 0) start = Math.min(start, Math.max(0, Math.floor(dur) - 5));
  liveStream.offset = start;
  const base = liveStream.baseSrc;
  lastPlayerTimeSample = 0;
  setPlayerLoading(true, { immediate: true });
  player.src = `${base}${String(base).includes('?') ? '&' : '?'}audio=aac${start > 0 ? `&start=${start}` : ''}`;
  player.load();
  void player.play().catch(() => {});
  shiftSubtitleCues();
  syncPlayerTimeline();
}

const subtitleCueOrigin = new WeakMap();

function shiftSubtitleCues() {
  const offset = liveStream ? liveStream.offset : 0;
  const tracks = player.textTracks;
  for (let i = 0; i < tracks.length; i += 1) {
    const cues = tracks[i].cues;
    if (!cues) continue;
    for (let j = 0; j < cues.length; j += 1) {
      const cue = cues[j];
      let origin = subtitleCueOrigin.get(cue);
      if (!origin) {
        origin = { start: cue.startTime, end: cue.endTime };
        subtitleCueOrigin.set(cue, origin);
      }
      cue.startTime = origin.start - offset;
      cue.endTime = origin.end - offset;
    }
  }
}

playerToggle?.addEventListener('click', () => {
  if (player.paused) void player.play().catch(() => {});
  else player.pause();
});
playerFullscreen?.addEventListener('click', () => {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void playerShell.requestFullscreen?.();
});
playerSeek?.addEventListener('input', () => {
  seekDragging = true;
  syncPlayerTimeline();
});
playerSeek?.addEventListener('change', () => {
  seekDragging = false;
  seekPlaybackTo(Number(playerSeek.value));
});
player.addEventListener('click', () => {
  if (player.paused) void player.play().catch(() => {});
  else player.pause();
});
['timeupdate', 'play', 'pause', 'loadedmetadata'].forEach((name) =>
  player.addEventListener(name, syncPlayerTimeline),
);

let playerLoadingTimer = null;
let playerLoadingVisible = false;
let lastPlayerTimeSample = 0;
let playerHasPaintedFrame = false;
let playerCueLineTimer = null;
let playerCueLineIndex = 0;

const MOVIE_CUE_STAGES = [
  'Grabbing the popcorn...',
  'Threading the reel...',
  'Cueing the projector...',
  'Dimming the house lights...',
  'Quiet on the set...',
  'Setting the scene...',
  'Rolling the film...',
  'Cueing the opening credits...',
];

const BUFFERING_LABEL = 'Buffering… Splicing the stream';

const PROJECTOR_SOUND_URL = '/sounds/projector.mp3';
/** HTMLAudioElement maxes at 1.0; use Web Audio gain for 200%. */
const PROJECTOR_SOUND_GAIN = 2;
/** @type {HTMLAudioElement | null} */
let projectorSound = null;
/** @type {AudioContext | null} */
let projectorAudioCtx = null;
/** @type {GainNode | null} */
let projectorGainNode = null;
let projectorSoundWired = false;

function ensureProjectorSoundBoost() {
  if (!projectorSound || projectorSoundWired) return;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) {
    projectorSound.volume = 1;
    return;
  }
  try {
    projectorAudioCtx = projectorAudioCtx || new Ctx();
    const source = projectorAudioCtx.createMediaElementSource(projectorSound);
    projectorGainNode = projectorAudioCtx.createGain();
    projectorGainNode.gain.value = PROJECTOR_SOUND_GAIN;
    source.connect(projectorGainNode);
    projectorGainNode.connect(projectorAudioCtx.destination);
    projectorSound.volume = 1;
    projectorSoundWired = true;
  } catch {
    projectorSound.volume = 1;
  }
}

function stopProjectorSound() {
  if (!projectorSound) return;
  try {
    projectorSound.pause();
    projectorSound.currentTime = 0;
  } catch {
    /* ignore */
  }
}

function startProjectorSound() {
  if (!isIntroSoundEnabled()) return;
  if (!projectorSound) {
    projectorSound = new Audio(PROJECTOR_SOUND_URL);
    projectorSound.loop = true;
    projectorSound.preload = 'auto';
    projectorSound.crossOrigin = 'anonymous';
  }
  ensureProjectorSoundBoost();
  if (projectorAudioCtx?.state === 'suspended') {
    void projectorAudioCtx.resume().catch(() => {});
  }
  if (projectorGainNode) {
    projectorGainNode.gain.value = PROJECTOR_SOUND_GAIN;
  } else {
    projectorSound.volume = 1;
  }
  try {
    projectorSound.currentTime = 0;
  } catch {
    /* ignore */
  }
  void projectorSound.play().catch(() => {
    /* autoplay may be blocked until a gesture — ignore */
  });
}

function stopMovieCueLines() {
  if (playerCueLineTimer) {
    window.clearInterval(playerCueLineTimer);
    playerCueLineTimer = null;
  }
  playerCueLineIndex = 0;
  stopProjectorSound();
}

function applyPlayerSpinnerLabel(label) {
  const text = label || 'Loading…';
  if (playerSpinnerLabel) playerSpinnerLabel.textContent = text;
  playerSpinner?.setAttribute('aria-label', String(text).replace(/\.\.\.$/, '').replace(/…$/, ''));
}

function startMovieCueLines() {
  stopMovieCueLines();
  applyPlayerSpinnerLabel(MOVIE_CUE_STAGES[0]);
  startProjectorSound();
  playerCueLineTimer = window.setInterval(() => {
    playerCueLineIndex = (playerCueLineIndex + 1) % MOVIE_CUE_STAGES.length;
    applyPlayerSpinnerLabel(MOVIE_CUE_STAGES[playerCueLineIndex]);
  }, 2000);
}

function setPlayerLoading(loading, { immediate = false } = {}) {
  if (!playerSpinner) return;
  if (playerLoadingTimer) {
    window.clearTimeout(playerLoadingTimer);
    playerLoadingTimer = null;
  }
  if (!loading) {
    playerLoadingVisible = false;
    stopMovieCueLines();
    playerSpinner.classList.add('hidden');
    playerSpinner.setAttribute('aria-hidden', 'true');
    return;
  }
  if (playerShell?.classList.contains('hidden')) return;

  // Movies and TV episodes: rotate cinematic cue lines until the first frame.
  // After playback has started, stalls use a plain Buffering label.
  if (playerHasPaintedFrame) {
    stopMovieCueLines();
    applyPlayerSpinnerLabel(BUFFERING_LABEL);
  } else if (!playerCueLineTimer) {
    startMovieCueLines();
  }

  // Live AAC/MKV streams often fire waiting/stalled while already painting frames —
  // delay the spinner so brief stalls don't stick over playing video.
  const show = () => {
    playerLoadingTimer = null;
    if (playerShell?.classList.contains('hidden')) return;
    if (!player.paused && player.readyState >= 3) return;
    playerLoadingVisible = true;
    playerSpinner.classList.remove('hidden');
    playerSpinner.setAttribute('aria-hidden', 'false');
  };
  if (immediate) show();
  else playerLoadingTimer = window.setTimeout(show, 450);
}

['loadstart', 'waiting', 'stalled', 'seeking'].forEach((name) => {
  player.addEventListener(name, () => {
    if (playerShell?.classList.contains('hidden')) return;
    // Only spin when we don't already have enough buffered data to keep playing.
    if (name !== 'loadstart' && name !== 'seeking' && player.readyState >= 3 && !player.paused) {
      return;
    }
    setPlayerLoading(true, { immediate: name === 'loadstart' });
  });
});
['playing', 'canplay', 'canplaythrough', 'seeked'].forEach((name) => {
  player.addEventListener(name, () => setPlayerLoading(false));
});
player.addEventListener('timeupdate', () => {
  const t = player.currentTime || 0;
  if (!player.paused && t > 0 && Math.abs(t - lastPlayerTimeSample) > 0.05) {
    playerHasPaintedFrame = true;
    setPlayerLoading(false);
  }
  lastPlayerTimeSample = t;
  syncSkipSegmentButton();
  maybeShowEarlyEndOverlay();
  maybeDismissEarlyEndOverlayAfterSeek();
});

playerSkipSegment?.addEventListener('click', () => {
  skipActiveSegment();
});
player.addEventListener('playing', () => {
  playerHasPaintedFrame = true;
});
player.addEventListener('pause', () => {
  if (player.readyState >= 2) setPlayerLoading(false);
});

function closePlayer() {
  if (progressTimer) clearInterval(progressTimer);
  hidePlayerEndOverlay();
  resetSkipSegments();
  activePlaybackContext = null;
  liveStream = null;
  seekDragging = false;
  playerTimeline?.classList.remove('hidden');
  player.controls = false;
  player.onended = null;
  player.pause();
  clearSubtitleTracks();
  player.removeAttribute('src');
  player.load();
  hidePlayerError();
  setPlayerLoading(false);
  if (playerSeeMore) {
    playerSeeMore.hidden = true;
    delete playerSeeMore.dataset.openType;
    delete playerSeeMore.dataset.openId;
  }
  playerShell.classList.add('hidden');
  playerShell.setAttribute('aria-hidden', 'true');
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
}

function focusMoviesNav() {
  const movies = document.querySelector('.menu-item[data-nav="movies"]');
  if (!(movies instanceof HTMLElement)) return false;
  movies.focus({ preventScroll: true });
  return document.activeElement === movies;
}

function focusFirst() {
  // Fire Stick / TV: land on Movies in the top menu first.
  if (isFireTvClient() && focusMoviesNav()) return;
  const candidate =
    screen.querySelector('.btn-primary') ||
    screen.querySelector('.poster') ||
    screen.querySelector('button, input');
  candidate?.focus({ preventScroll: true });
}

function openWeatherBroadcast() {
  stopDownloadRefresh();
  stopHomeHeroRefresh();
  setActiveNav('weather');
  if (typeof window.openPicSeeWeather === 'function') {
    window.openPicSeeWeather();
  }
}

// Keep Weather highlighted if weather is opened from outside goNav.
window.__picseeMarkWeatherNav = () => setActiveNav('weather');
window.__picseeGoNav = (name) => void goNav(name);

function goNav(name) {
  stopDownloadRefresh();
  if (name !== 'home') stopHomeHeroRefresh();
  // Leaving Weather via the main PicSee menu should close the map overlay first.
  if (
    name !== 'weather' &&
    typeof window.isPicSeeWeatherOpen === 'function' &&
    window.isPicSeeWeatherOpen()
  ) {
    window.closePicSeeWeather?.();
  }
  if (name === 'weather') return openWeatherBroadcast();
  if (name === 'home') return showHome();
  if (name === 'movies') return showMovies();
  if (name === 'series') return showSeriesList();
  if (name === 'new') return showNewPopular();
  if (name === 'trailers') return showLatestTrailers();
  if (name === 'streaming') {
    return showStreamingHub({ focusProvider: streamingFocusProvider || 'netflix' });
  }
  if (name === 'cinema') {
    return showCinemaHub({ focusRail: cinemaFocusRail || 'now' });
  }
  if (name === 'search') return showSearch();
  return showHome();
}

document.querySelectorAll('[data-nav]').forEach((el) => {
  el.addEventListener('click', () => {
    void goNav(el.dataset.nav);
  });
});

playerBack.addEventListener('click', closePlayer);

playerSeeMore?.addEventListener('click', () => {
  const type = playerSeeMore.dataset.openType;
  const id = Number(playerSeeMore.dataset.openId);
  if (!type || !Number.isFinite(id) || id <= 0) return;
  closePlayer();
  openMediaDetails(type, id);
});

trailerBack?.addEventListener('click', closeTrailer);
trailerShell?.addEventListener('click', (event) => {
  if (event.target === trailerShell && !trailerIsFullscreen) closeTrailer();
});
trailerPlayToggle?.addEventListener('click', () => {
  trailerIsPaused = !trailerIsPaused;
  sendTrailerPlayerCommand(trailerIsPaused ? 'pauseVideo' : 'playVideo');
  syncTrailerControlLabels();
});
trailerFullscreenToggle?.addEventListener('click', () => {
  trailerIsFullscreen = !trailerIsFullscreen;
  syncTrailerControlLabels();
  trailerFullscreenToggle.focus();
});
trailerMuteToggle?.addEventListener('click', () => {
  trailerIsMuted = !trailerIsMuted;
  sendTrailerPlayerCommand(trailerIsMuted ? 'mute' : 'unMute');
  syncTrailerControlLabels();
});
trailerWishlistBtn?.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  void handleTrailerWishlistAction();
});
trailerNext?.addEventListener('click', () => {
  advanceToNextTrailer();
});
trailerFrame?.addEventListener('load', () => {
  if (!isTrailerOpen()) return;
  // Handshake with YouTube embed so we receive playerState=0 (ENDED) for Auto-Next
  subscribeTrailerEvents();
  window.setTimeout(subscribeTrailerEvents, 800);
  if (trailerIsMuted) {
    window.setTimeout(() => sendTrailerPlayerCommand('mute'), 900);
  }
});
window.addEventListener('message', (event) => {
  if (!isTrailerOpen() || !trailerAutoNext) return;
  if (typeof event.origin === 'string' && !event.origin.includes('youtube')) return;
  let data = event.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      return;
    }
  }
  if (!data || typeof data !== 'object') return;
  const state =
    data.event === 'onStateChange'
      ? data.info
      : data.event === 'infoDelivery' && data.info && typeof data.info.playerState === 'number'
        ? data.info.playerState
        : null;
  if (state === 0 && hasNextTrailerTarget()) {
    const now = Date.now();
    if (now - trailerEndedGuardTs < 1500) return;
    trailerEndedGuardTs = now;
    advanceToNextTrailer();
  }
});

playerCc?.addEventListener('click', () => {
  setSubtitlesEnabled(!isSubtitlesEnabled());
});

// Mouse / trackpad: vertical wheel over a rail scrolls that row sideways.
// Register only on desktop — Fire Stick must not get a non-passive document wheel trap.
function installRailWheelScroll() {
  if (document.documentElement.classList.contains('firetv') || window.NewflixNative) return;
  document.addEventListener(
    'wheel',
    (event) => {
      const rail = event.target instanceof Element ? event.target.closest('.rail') : null;
      if (!rail) return;
      const delta =
        Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      const maxScroll = rail.scrollWidth - rail.clientWidth;
      if (maxScroll <= 0) return;
      const next = Math.max(0, Math.min(maxScroll, rail.scrollLeft + delta));
      if (next === rail.scrollLeft) return;
      event.preventDefault();
      rail.scrollLeft = next;
    },
    { passive: false },
  );
}

/** True when a control should receive DPAD / remote focus. */
function isElementVisibleForFocus(node) {
  if (!(node instanceof HTMLElement)) return false;
  if (node.disabled || node.getAttribute('aria-disabled') === 'true') return false;
  if (node.hidden || node.closest('[hidden]')) return false;
  if (node.getAttribute('aria-hidden') === 'true') return false;
  if (node.closest('[aria-hidden="true"]')) return false;
  const style = window.getComputedStyle(node);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  if (Number.parseFloat(style.opacity || '1') < 0.05) return false;
  if (node.getAttribute('tabindex') === '-1') return false;
  // Skip hover-only under-clock chips until they are actually revealed.
  if (node.closest('.nav-under-clock') && style.pointerEvents === 'none') return false;
  // Hero pager dots are mouse-only; DPAD must skip them or it traps above the rails.
  if (node.classList.contains('home-hero-dot')) return false;
  const rect = node.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return false;
  // Keep on-screen-ish. Off-screen rail cards are reached via sibling Left/Right
  // navigation instead of bloating the spatial focus list (that froze Fire Stick).
  if (rect.bottom < -20 || rect.top > window.innerHeight + 20) return false;
  if (rect.right < -20 || rect.left > window.innerWidth + 20) return false;
  return true;
}

function listFocusables() {
  if (isPlayerEndOverlayOpen() && playerEndOverlay) {
    return [...playerEndOverlay.querySelectorAll('button, [tabindex="0"]')].filter(isElementVisibleForFocus);
  }
  if (isTrailerOpen() && trailerShell) {
    return [...trailerShell.querySelectorAll('button, [tabindex="0"]')].filter(isElementVisibleForFocus);
  }
  if (isProfileGateOpen() && profileGate) {
    return [...profileGate.querySelectorAll('button, input, [tabindex="0"]')].filter(isElementVisibleForFocus);
  }
  if (isPickForMeOpen()) {
    const pickModal = document.getElementById('pick-for-me-modal');
    if (pickModal) {
      return [...pickModal.querySelectorAll('button, [tabindex="0"]')].filter(isElementVisibleForFocus);
    }
  }
  if (isFilterMenuOpen()) {
    const filterMenu = document.getElementById('filter-menu');
    if (filterMenu) {
      return [...filterMenu.querySelectorAll('button, [tabindex="0"]')].filter(isElementVisibleForFocus);
    }
  }
  if (isGenreMenuOpen()) {
    const genreMenu = document.getElementById('genre-menu');
    if (genreMenu) {
      return [...genreMenu.querySelectorAll('button, [tabindex="0"]')].filter(isElementVisibleForFocus);
    }
  }
  const sportsModal = document.getElementById('sports-ticker-modal');
  if (sportsModal && !sportsModal.hidden && !sportsModal.classList.contains('hidden')) {
    return overlayFocusChain(sportsModal);
  }
  if (isHolidaysPopoverOpen()) {
    const pop = holidaysPopoverEl();
    if (pop) {
      const items = [...pop.querySelectorAll('button, [tabindex="0"]')].filter(isElementVisibleForFocus);
      if (items.length) return items;
    }
  }
  if (typeof window.isPicSeeWeatherOpen === 'function' && window.isPicSeeWeatherOpen()) {
    const weatherShell = document.getElementById('weather-shell');
    if (weatherShell) {
      return [...weatherShell.querySelectorAll('button, input, select, [tabindex="0"]')].filter(
        isElementVisibleForFocus,
      );
    }
  }
  return [...document.querySelectorAll('button, input, select, [tabindex="0"]')].filter(
    (node) =>
      isElementVisibleForFocus(node) &&
      !playerShell.contains(node) &&
      !node.closest('.splash') &&
      !node.closest('.profile-gate') &&
      !node.closest('.trailer-shell') &&
      !node.closest('#screensaver') &&
      !node.closest('.genre-menu-backdrop') &&
      !node.closest('.pick-modal-backdrop') &&
      !node.closest('#sports-ticker-modal') &&
      !node.closest('#weather-shell'),
  );
}

function focusHomeHeroPlay() {
  const play = screen?.querySelector('.home-hero-slide-host .btn-primary');
  if (!(play instanceof HTMLElement)) return false;
  play.focus({ preventScroll: true });
  return document.activeElement === play;
}

function dpadMotionBehavior() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
  } catch {
    return 'smooth';
  }
}

function scrollRailCardIntoView(rail, card, behavior = dpadMotionBehavior()) {
  if (!(rail instanceof HTMLElement) || !(card instanceof HTMLElement)) return;
  const cr = card.getBoundingClientRect();
  const rr = rail.getBoundingClientRect();
  const pad = 40;
  let next = rail.scrollLeft;
  if (cr.right > rr.right - pad) {
    next += cr.right - rr.right + pad;
  } else if (cr.left < rr.left + pad) {
    next -= rr.left - cr.left + pad;
  }
  const max = Math.max(0, rail.scrollWidth - rail.clientWidth);
  next = Math.max(0, Math.min(max, next));
  if (next === rail.scrollLeft) return;
  try {
    rail.scrollTo({ left: next, behavior });
  } catch {
    rail.scrollLeft = next;
  }
}

function focusDpadTarget(el, { scrollPage = true, behavior = dpadMotionBehavior() } = {}) {
  if (!(el instanceof HTMLElement)) return;
  el.focus({ preventScroll: true });
  const rail = el.closest('.rail');
  if (rail) {
    scrollRailCardIntoView(rail, el, behavior);
    if (scrollPage) {
      const rect = el.getBoundingClientRect();
      const navBottom = document.querySelector('.topnav')?.getBoundingClientRect().bottom ?? 80;
      if (rect.top < navBottom + 6 || rect.bottom > window.innerHeight - 20) {
        try {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior });
        } catch {
          el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }
    }
    return;
  }
  if (!scrollPage || el.closest('.topnav')) return;
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior });
  } catch {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function rowFocusableCards(row) {
  if (!(row instanceof Element)) return [];
  return [...row.querySelectorAll('button.poster, button.billboard, .trailer-card')].filter(
    isElementVisibleForFocus,
  );
}

function findAlignedFocusableInRow(row, anchorX) {
  const cards = rowFocusableCards(row);
  if (!cards.length) return null;
  let best = cards[0];
  let bestDist = Infinity;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const dist = Math.abs(cx - anchorX);
    if (dist < bestDist) {
      bestDist = dist;
      best = card;
    }
  }
  return best;
}

function shouldThrottleSpatialDpad(event) {
  if (!isFireTvClient() || !event.repeat) return false;
  const now = performance.now();
  if (now - lastDpadNavAt < 55) return true;
  return false;
}

function handleRowVerticalDpad(current, event) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
  if (!(current instanceof HTMLElement) || !screen) return false;
  const rail = current.closest('.rail');
  if (!rail) return false;

  const rows = [...screen.querySelectorAll('.row')];
  const row = rail.closest('.row');
  const rowIdx = rows.indexOf(row);
  if (rowIdx < 0) return false;

  const goingDown = event.key === 'ArrowDown';
  const targetRowIdx = goingDown ? rowIdx + 1 : rowIdx - 1;
  const anchorX = current.getBoundingClientRect().left + current.getBoundingClientRect().width / 2;

  if (targetRowIdx < 0) {
    if (currentNav === 'home' && focusHomeHeroPlay()) {
      event.preventDefault();
      lastDpadNavAt = performance.now();
      return true;
    }
    return false;
  }
  if (targetRowIdx >= rows.length) return false;

  const aligned = findAlignedFocusableInRow(rows[targetRowIdx], anchorX);
  if (!aligned) return false;
  event.preventDefault();
  focusDpadTarget(aligned);
  lastDpadNavAt = performance.now();
  return true;
}

function recoverDpadFocus() {
  if (sportsTickerModalOpen) {
    const close = document.getElementById('sports-ticker-modal-close');
    if (close instanceof HTMLElement) {
      close.focus({ preventScroll: true });
      return true;
    }
  }
  if (isHolidaysPopoverOpen()) {
    const first = holidaysPopoverEl()?.querySelector('.holidays-popover-item');
    (first instanceof HTMLElement ? first : navMenuBtn)?.focus({ preventScroll: true });
    return true;
  }
  if (typeof window.isPicSeeWeatherOpen === 'function' && window.isPicSeeWeatherOpen()) {
    const weatherShell = document.getElementById('weather-shell');
    const first =
      weatherShell?.querySelector('button[tabindex="0"], button:not([tabindex="-1"]), input') ||
      weatherShell?.querySelector('button');
    if (first instanceof HTMLElement) {
      first.focus({ preventScroll: true });
      return true;
    }
  }

  const detailBack = document.getElementById('detail-back');
  if (detailBack instanceof HTMLElement && isElementVisibleForFocus(detailBack)) {
    detailBack.focus({ preventScroll: true });
    return true;
  }

  if (currentNav === 'home' && focusHomeHeroPlay()) return true;

  const activeNav = document.querySelector(`.menu-item[data-nav="${currentNav}"]`);
  if (activeNav instanceof HTMLElement && isElementVisibleForFocus(activeNav)) {
    activeNav.focus({ preventScroll: true });
    return true;
  }

  const first = listFocusables()[0];
  if (first instanceof HTMLElement) {
    first.focus({ preventScroll: true });
    return true;
  }
  return false;
}

function handleTopnavGroupDpad(el, event) {
  if (!(el instanceof HTMLElement)) return false;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return false;

  const menu = el.closest('.menu');
  if (menu) {
    const items = [...menu.querySelectorAll('.menu-item')].filter(isElementVisibleForFocus);
    const idx = items.indexOf(el);
    if (idx >= 0) {
      const next = event.key === 'ArrowRight' ? items[idx + 1] : items[idx - 1];
      if (next) {
        event.preventDefault();
        next.focus({ preventScroll: true });
        lastDpadNavAt = performance.now();
        return true;
      }
    }
  }

  const rightCluster = el.closest('.topnav-right');
  if (rightCluster) {
    const icons = [...rightCluster.querySelectorAll('button, [tabindex="0"]')].filter(
      isElementVisibleForFocus,
    );
    const idx = icons.indexOf(el);
    if (idx >= 0) {
      const next = event.key === 'ArrowRight' ? icons[idx + 1] : icons[idx - 1];
      if (next) {
        event.preventDefault();
        next.focus({ preventScroll: true });
        lastDpadNavAt = performance.now();
        return true;
      }
    }
    if (event.key === 'ArrowLeft' && idx === 0) {
      const weatherBtn = document.querySelector('.menu-item[data-nav="weather"]');
      if (weatherBtn instanceof HTMLElement) {
        event.preventDefault();
        weatherBtn.focus({ preventScroll: true });
        lastDpadNavAt = performance.now();
        return true;
      }
    }
  }

  return false;
}

function handleTopnavDownToContent(el, event) {
  if (event.key !== 'ArrowDown' || !(el instanceof HTMLElement) || !el.closest('.topnav')) return false;

  if (currentNav === 'home') {
    if (focusHomeHeroPlay()) {
      event.preventDefault();
      lastDpadNavAt = performance.now();
      return true;
    }
  }

  if (currentNav === 'movies' || currentNav === 'series' || currentNav === 'new') {
    const first =
      screen?.querySelector('.category-overlay-bar button, .category-overlay-bar [tabindex="0"]') ||
      screen?.querySelector('.row .rail button.poster, .row .rail button.billboard') ||
      screen?.querySelector('#category-load-more-btn');
    if (first instanceof HTMLElement) {
      event.preventDefault();
      focusDpadTarget(first);
      lastDpadNavAt = performance.now();
      return true;
    }
  }

  if (currentNav === 'streaming' || currentNav === 'cinema') {
    const first =
      screen?.querySelector('.category-overlay-bar button, .category-overlay-bar [tabindex="0"]') ||
      screen?.querySelector('.hero .btn-primary') ||
      screen?.querySelector('.row .rail button');
    if (first instanceof HTMLElement) {
      event.preventDefault();
      focusDpadTarget(first);
      lastDpadNavAt = performance.now();
      return true;
    }
  }

  if (currentNav === 'trailers') {
    const first =
      screen?.querySelector('.hero .btn-primary') ||
      screen?.querySelector('.trailer-card') ||
      screen?.querySelector('.row .rail button');
    if (first instanceof HTMLElement) {
      event.preventDefault();
      focusDpadTarget(first);
      lastDpadNavAt = performance.now();
      return true;
    }
  }

  if (currentNav === 'search') {
    const first =
      screen?.querySelector('#search-input') ||
      screen?.querySelector('.nf-kbd-key') ||
      screen?.querySelector('.nf-chip');
    if (first instanceof HTMLElement) {
      event.preventDefault();
      focusDpadTarget(first, { scrollPage: false });
      lastDpadNavAt = performance.now();
      return true;
    }
  }

  return false;
}

const HOME_CARD_SELECTOR =
  'button.poster, button.billboard, button.trailer-card, button.streaming-pill';
const HOME_PAGER_REPEAT_MS = 170;
const homeFocusMemory = { topnav: null, heroAction: null, rows: new WeakMap() };
let lastHomePagerShiftAt = 0;

function heroActionKey(btn) {
  if (!(btn instanceof HTMLElement)) return null;
  if (btn.classList.contains('hero-mute')) return 'mute';
  if (btn.dataset.playFromStart) return 'start';
  if (btn.dataset.playType) return 'play';
  if (btn.dataset.trailerType) return 'trailer';
  if (btn.dataset.watchlistType) return 'watchlist';
  if (btn.dataset.pickForMe) return 'pick';
  if (btn.dataset.infoType) return 'open';
  return null;
}

function isHomeDpadContext() {
  if (currentNav !== 'home' || !screen?.querySelector('.home-hero-carousel, .row')) return false;
  if (!playerShell.classList.contains('hidden')) return false;
  if (isPlayerEndOverlayOpen() || isTrailerOpen() || isProfileGateOpen() || isPickForMeOpen()) return false;
  if (isFilterMenuOpen() || isGenreMenuOpen() || isHolidaysPopoverOpen()) return false;
  const sportsModal = document.getElementById('sports-ticker-modal');
  if (sportsModal && !sportsModal.hidden && !sportsModal.classList.contains('hidden')) return false;
  if (typeof window.isPicSeeWeatherOpen === 'function' && window.isPicSeeWeatherOpen()) return false;
  if (window.PicSeeScreensaver?.isActive?.()) return false;
  return true;
}

function homeTopnavChain() {
  const nav = document.querySelector('.topnav');
  if (!nav) return [];
  return [...nav.querySelectorAll('button, [tabindex="0"]')]
    .filter((el) => !el.closest('.nav-under-clock') && isElementVisibleForFocus(el))
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
}

/** Holiday chip + F1 pill stacked under the clock; a small vertical column off the top nav. */
function underClockStack() {
  // Opacity is ignored on purpose: the chips fade in over 0.18s once the clock gains focus.
  return [...document.querySelectorAll('.nav-under-clock > .is-enabled')].filter(
    (el) => el instanceof HTMLElement && !el.hidden && !el.classList.contains('hidden'),
  );
}

function handleUnderClockDpad(el, event) {
  const key = event.key;
  const stack = underClockStack();
  const stackIdx = stack.indexOf(el);

  if (el === navMenuBtn && key === 'ArrowDown' && stack.length) {
    event.preventDefault();
    focusHomeEl(stack[0], event, { toTop: true });
    return true;
  }
  if (stackIdx < 0) return false;

  event.preventDefault();
  if (key === 'ArrowUp') {
    focusHomeEl(stack[stackIdx - 1] || navMenuBtn, event, { toTop: true });
  } else if (key === 'ArrowDown') {
    const next = stack[stackIdx + 1];
    if (next) focusHomeEl(next, event, { toTop: true });
    else if (!focusHomeHeroActions(event)) focusHomeBelowHero(0, event);
  }
  return true;
}

function overlayFocusChain(root) {
  return [...root.querySelectorAll('button, summary, [tabindex="0"]')].filter((el) => {
    if (!(el instanceof HTMLElement) || el.disabled || el.hidden || el.closest('[hidden]')) return false;
    if (el.getAttribute('tabindex') === '-1' || !el.getClientRects().length) return false;
    const details = el.closest('details');
    return !details || details.open || el.matches('summary');
  });
}

function focusInScroller(el) {
  el.focus({ preventScroll: true });
  try {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: dpadMotionBehavior() });
  } catch {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

/**
 * When the next control is far below/above, page the scroller first so
 * non-focusable content in between (F1 session times) is actually seen.
 */
function pageScrollerToward(scroller, from, to, goingDown) {
  if (!(scroller instanceof HTMLElement) || !from || !to) return false;
  const box = scroller.getBoundingClientRect();
  const fromRect = from.getBoundingClientRect();
  const toRect = to.getBoundingClientRect();
  const page = box.height * 0.6;
  if (goingDown) {
    const canScroll = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2;
    if (!canScroll || toRect.top <= box.bottom - 8 || toRect.top - fromRect.bottom <= page) return false;
  } else {
    if (scroller.scrollTop <= 2 || toRect.bottom >= box.top + 8 || fromRect.top - toRect.bottom <= page) {
      return false;
    }
  }
  try {
    scroller.scrollBy({ top: goingDown ? page : -page, behavior: dpadMotionBehavior() });
  } catch {
    scroller.scrollTop += goingDown ? page : -page;
  }
  return true;
}

/** Clock holidays list and the F1/Sports modal keep D-pad focus inside themselves. */
function handleOverlayDpad(current, event) {
  const key = event.key;
  const vertical = key === 'ArrowUp' || key === 'ArrowDown';
  const goingDown = key === 'ArrowDown';

  if (sportsTickerModalOpen) {
    const modal = sportsTickerModalEl();
    if (!modal) return false;
    event.preventDefault();
    const chain = overlayFocusChain(modal);
    if (!chain.includes(current)) {
      if (chain[0]) focusInScroller(chain[0]);
      return true;
    }
    if (!vertical) {
      const tabs = [...modal.querySelectorAll('.sports-ticker-champ-tab')];
      const tabIdx = tabs.indexOf(current);
      const tab = tabIdx >= 0 ? tabs[key === 'ArrowRight' ? tabIdx + 1 : tabIdx - 1] : null;
      if (tab) focusInScroller(tab);
      return true;
    }
    const isTab = (el) => el?.classList?.contains('sports-ticker-champ-tab');
    let idx = chain.indexOf(current);
    let next = chain[goingDown ? idx + 1 : idx - 1];
    // Drivers/Constructors sit side by side: Up/Down treats them as one stop.
    while (next && isTab(current) && isTab(next)) {
      idx += goingDown ? 1 : -1;
      next = chain[goingDown ? idx + 1 : idx - 1];
    }
    const body = document.getElementById('sports-ticker-modal-body');
    if (next && pageScrollerToward(body, current, next, goingDown)) return true;
    if (next) {
      focusInScroller(next);
    } else if (body) {
      const page = body.clientHeight * 0.6;
      try {
        body.scrollBy({ top: goingDown ? page : -page, behavior: dpadMotionBehavior() });
      } catch {
        body.scrollTop += goingDown ? page : -page;
      }
    }
    return true;
  }

  if (isHolidaysPopoverOpen()) {
    const pop = holidaysPopoverEl();
    if (!pop) return false;
    event.preventDefault();
    const items = [...pop.querySelectorAll('.holidays-popover-item')].filter(
      (el) => el.getClientRects().length > 0,
    );
    const idx = items.indexOf(current);
    if (idx < 0) {
      if (items[0]) focusInScroller(items[0]);
      return true;
    }
    if (!vertical) return true;
    if (key === 'ArrowUp' && idx === 0) {
      closeHolidaysPopover({ restoreFocus: true });
      return true;
    }
    const next = items[goingDown ? idx + 1 : idx - 1];
    if (next) focusInScroller(next);
    return true;
  }

  return false;
}

function homeHeroActionChain() {
  const host = screen?.querySelector('.home-hero-slide-host');
  if (!host) return [];
  return [...host.querySelectorAll('.hero-actions button')].filter(isElementVisibleForFocus);
}

function homeHeroPager() {
  const pager = screen?.querySelector('.home-hero-dots');
  return pager instanceof HTMLElement && isElementVisibleForFocus(pager) ? pager : null;
}

function homeContentRows() {
  return screen ? [...screen.querySelectorAll('.row')].filter((row) => row.querySelector(HOME_CARD_SELECTOR)) : [];
}

function homeRowCards(row) {
  return [...row.querySelectorAll(HOME_CARD_SELECTOR)].filter(
    (card) => card instanceof HTMLElement && !card.disabled && card.getClientRects().length > 0,
  );
}

function focusHomeEl(el, event, { toTop = false } = {}) {
  if (!(el instanceof HTMLElement)) return false;
  const behavior = event?.repeat ? 'auto' : dpadMotionBehavior();
  if (toTop) {
    el.focus({ preventScroll: true });
    try {
      window.scrollTo({ top: 0, behavior });
    } catch {
      window.scrollTo(0, 0);
    }
  } else {
    focusDpadTarget(el, { behavior });
  }
  lastDpadNavAt = performance.now();
  return true;
}

function focusHomeHeroActions(event) {
  const chain = homeHeroActionChain();
  if (!chain.length) return false;
  const remembered = chain.find((btn) => heroActionKey(btn) === homeFocusMemory.heroAction);
  return focusHomeEl(remembered || chain[0], event, { toTop: true });
}

function focusHomeTopnav(event) {
  const chain = homeTopnavChain();
  const remembered = homeFocusMemory.topnav;
  const active = document.querySelector('.menu-item[data-nav="home"]');
  const target =
    (remembered && chain.includes(remembered) && remembered) ||
    (active instanceof HTMLElement && chain.includes(active) && active) ||
    chain[0];
  return focusHomeEl(target, event, { toTop: true });
}

function focusHomeRow(row, anchorX, event) {
  const cards = homeRowCards(row);
  if (!cards.length) return false;
  const remembered = homeFocusMemory.rows.get(row);
  const target =
    (remembered && cards.includes(remembered) && remembered) ||
    findAlignedFocusableInRow(row, anchorX) ||
    cards[0];
  return focusHomeEl(target, event);
}

function focusHomeBelowHero(anchorX, event) {
  const pager = homeHeroPager();
  if (pager) return focusHomeEl(pager, event, { toTop: true });
  const rows = homeContentRows();
  return rows[0] ? focusHomeRow(rows[0], anchorX, event) : false;
}

function stepInChain(chain, el, goingRight, event) {
  const idx = chain.indexOf(el);
  if (idx < 0) return false;
  const next = chain[goingRight ? idx + 1 : idx - 1];
  if (next) focusHomeEl(next, event, { toTop: !next.closest('.rail') });
  return true;
}

/**
 * Netflix-style Home focus graph, one horizontal chain per row:
 *   top nav -> hero actions (Play ... My List, mute) -> hero pager -> content rails.
 * Left/Right never leave a row and never change the hero except on the pager.
 */
function handleHomeScreenDpad(current, event) {
  if (!isHomeDpadContext()) return false;
  const key = event.key;
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const goingRight = key === 'ArrowRight';
  const el = current instanceof HTMLElement && current !== document.body ? current : null;
  const anchorX = el ? el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2 : 0;

  if (!el) {
    event.preventDefault();
    if (!focusHomeHeroActions(event)) focusHomeTopnav(event);
    return true;
  }

  if (el.closest('.topnav')) {
    if (handleUnderClockDpad(el, event)) return true;
    event.preventDefault();
    if (horizontal) {
      stepInChain(homeTopnavChain(), el, goingRight, event);
    } else if (key === 'ArrowDown') {
      if (!focusHomeHeroActions(event)) focusHomeBelowHero(anchorX, event);
    }
    return true;
  }

  const heroChain = homeHeroActionChain();
  if (heroChain.includes(el)) {
    event.preventDefault();
    if (horizontal) stepInChain(heroChain, el, goingRight, event);
    else if (key === 'ArrowUp') focusHomeTopnav(event);
    else focusHomeBelowHero(anchorX, event);
    return true;
  }

  const onPager =
    el === homeHeroPager() || el.closest('.home-hero-nav') || el.classList.contains('home-hero-dot');
  if (onPager) {
    event.preventDefault();
    if (horizontal) {
      const now = performance.now();
      if (event.repeat && now - lastHomePagerShiftAt < HOME_PAGER_REPEAT_MS) return true;
      lastHomePagerShiftAt = now;
      shiftHomeHero(goingRight ? 1 : -1, { focusPlay: false });
      const pager = homeHeroPager();
      if (pager && document.activeElement !== pager) pager.focus({ preventScroll: true });
    } else if (key === 'ArrowUp') {
      if (!focusHomeHeroActions(event)) focusHomeTopnav(event);
    } else {
      const rows = homeContentRows();
      if (rows[0]) focusHomeRow(rows[0], anchorX, event);
    }
    return true;
  }

  if (el.classList.contains('billboard-remove')) {
    const rows = homeContentRows();
    const row = el.closest('.row');
    const rowIdx = rows.indexOf(row);
    const wrap = el.closest('.billboard-continue');
    const card = wrap?.querySelector('.billboard');
    if (rowIdx < 0) return false;
    event.preventDefault();
    if (horizontal) {
      const cards = homeRowCards(row);
      const cardIdx = card instanceof HTMLElement ? cards.indexOf(card) : -1;
      const neighbor = goingRight ? cards[cardIdx + 1] : cards[cardIdx - 1];
      if (neighbor) focusHomeEl(neighbor, event);
    } else if (key === 'ArrowUp') {
      if (card instanceof HTMLElement) focusHomeEl(card, event);
    } else if (rowIdx < rows.length - 1) {
      focusHomeRow(rows[rowIdx + 1], anchorX, event);
    }
    return true;
  }

  if (el.matches(HOME_CARD_SELECTOR)) {
    const rows = homeContentRows();
    const row = el.closest('.row');
    const rowIdx = rows.indexOf(row);
    if (rowIdx < 0) return false;
    event.preventDefault();
    if (horizontal) {
      stepInChain(homeRowCards(row), el, goingRight, event);
    } else if (key === 'ArrowUp') {
      if (rowIdx > 0) focusHomeRow(rows[rowIdx - 1], anchorX, event);
      else if (!focusHomeBelowHeroUp(event)) focusHomeTopnav(event);
    } else {
      const removeBtn = el.closest('.billboard-continue')?.querySelector('.billboard-remove');
      if (removeBtn instanceof HTMLElement && isElementVisibleForFocus(removeBtn)) {
        focusHomeEl(removeBtn, event);
      } else if (rowIdx < rows.length - 1) {
        focusHomeRow(rows[rowIdx + 1], anchorX, event);
      }
    }
    return true;
  }

  return false;
}

function focusHomeBelowHeroUp(event) {
  const pager = homeHeroPager();
  if (pager) return focusHomeEl(pager, event, { toTop: true });
  return focusHomeHeroActions(event);
}

document.addEventListener('focusin', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  if (target.closest('.topnav')) {
    homeFocusMemory.topnav = target.closest('.nav-under-clock') ? navMenuBtn : target;
    return;
  }
  if (target.closest('.home-hero-slide-host')) {
    const key = heroActionKey(target);
    if (key) homeFocusMemory.heroAction = key;
    return;
  }
  if (target.matches(HOME_CARD_SELECTOR)) {
    const row = target.closest('.row');
    if (row) homeFocusMemory.rows.set(row, target);
  }
});

function focusRect(el) {
  const r = el.getBoundingClientRect();
  return {
    left: r.left,
    top: r.top,
    right: r.right,
    bottom: r.bottom,
    cx: r.left + r.width / 2,
    cy: r.top + r.height / 2,
    width: r.width,
    height: r.height,
  };
}

function isTopnavFocusable(el) {
  return Boolean(el?.closest?.('.topnav'));
}

/** Spatial D-pad navigation: Left/Right stay on a row, Up/Down change rows. */
function findSpatialFocusTarget(current, key) {
  const focusables = listFocusables().filter((el) => el !== current);
  if (!focusables.length) return null;
  const from = focusRect(current);
  const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
  const goingRight = key === 'ArrowRight';
  const goingDown = key === 'ArrowDown';
  const fromTopnav = isTopnavFocusable(current);

  let best = null;
  let bestScore = Infinity;

  for (const el of focusables) {
    const to = focusRect(el);
    let primary;
    let cross;
    let overlap;

    if (horizontal) {
      primary = goingRight ? to.left - from.right : from.left - to.right;
      // Allow slight overlap / same-row neighbors
      if (primary < -8) continue;
      cross = Math.abs(to.cy - from.cy);
      overlap = Math.max(0, Math.min(from.bottom, to.bottom) - Math.max(from.top, to.top));
      // Prefer items on roughly the same row (looser for topnav icon sizes).
      const rowSlack = fromTopnav || isTopnavFocusable(el) ? 80 : 64;
      if (overlap < Math.min(from.height, to.height) * 0.15 && cross > rowSlack) continue;
      const score = primary + cross * 1.65;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    } else {
      primary = goingDown ? to.top - from.bottom : from.top - to.bottom;
      if (primary < -8) continue;
      cross = Math.abs(to.cx - from.cx);
      // From topnav down into hero / rows, prefer content under the menu rather than far-right icons.
      const columnBias = fromTopnav && goingDown ? 1.35 : 2.05;
      const score = primary * 2.15 + cross * columnBias;
      if (score < bestScore) {
        bestScore = score;
        best = el;
      }
    }
  }

  // Fallback: nearest in the intended direction by center point
  if (!best) {
    for (const el of focusables) {
      const to = focusRect(el);
      if (horizontal) {
        if (goingRight && to.cx <= from.cx + 8) continue;
        if (!goingRight && to.cx >= from.cx - 8) continue;
        const score = Math.abs(to.cx - from.cx) + Math.abs(to.cy - from.cy) * 3;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      } else {
        if (goingDown && to.cy <= from.cy + 8) continue;
        if (!goingDown && to.cy >= from.cy - 8) continue;
        const score = Math.abs(to.cy - from.cy) * 2 + Math.abs(to.cx - from.cx);
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }
    }
  }

  return best;
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && typeof window.isPicSeeWeatherOpen === 'function' && window.isPicSeeWeatherOpen()) {
    event.preventDefault();
    if (typeof window.handlePicSeeWeatherEscape === 'function' && window.handlePicSeeWeatherEscape()) {
      return;
    }
    window.closePicSeeWeather?.();
    return;
  }

  if (event.key === 'Escape' && isTrailerOpen()) {
    event.preventDefault();
    if (trailerIsFullscreen) {
      trailerIsFullscreen = false;
      syncTrailerControlLabels();
      trailerFullscreenToggle?.focus();
    } else {
      closeTrailer();
    }
    return;
  }

  if (event.key === 'Escape' && dismissScreensaverIfActive()) {
    event.preventDefault();
    return;
  }

  if (event.key === 'Escape' && !playerShell.classList.contains('hidden')) {
    event.preventDefault();
    closePlayer();
    return;
  }

  if (event.key === 'Escape' && isPickForMeOpen()) {
    event.preventDefault();
    closePickForMeModal({ restoreFocus: true });
    return;
  }

  if (event.key === 'Escape' && isFilterMenuOpen()) {
    event.preventDefault();
    closeFilterMenu({ restoreFocus: true });
    return;
  }

  if (event.key === 'Escape' && isGenreMenuOpen()) {
    event.preventDefault();
    closeGenreMenu({ restoreFocus: true });
    return;
  }

  if (event.key === 'Escape' && isProfileGateOpen() && profileGateAllowCancel) {
    event.preventDefault();
    closeProfileGate();
    return;
  }

  if (
    event.key === '/' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    playerShell.classList.contains('hidden') &&
    !isTrailerOpen() &&
    !isProfileGateOpen() &&
    !(document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName))
  ) {
    event.preventDefault();
    void showSearch();
    return;
  }

  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
  if (!playerShell.classList.contains('hidden')) return;

  // Let left/right arrows move the text cursor naturally inside search/text inputs
  if (
    document.activeElement instanceof HTMLInputElement &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    return;
  }

  const current = document.activeElement;
  if (handleOverlayDpad(current, event)) return;
  if (handleHomeScreenDpad(current, event)) return;

  const focusables = listFocusables();

  if (!(current instanceof HTMLElement) || !focusables.includes(current)) {
    event.preventDefault();
    recoverDpadFocus();
    return;
  }

  // Home / Trailers / Streaming hero carousel: Left/Right on edge actions (or nav chevrons) slides titles.
  if (
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
    ((currentNav === 'home' &&
      homeHeroItems.length > 1 &&
      current.closest('.home-hero-carousel')) ||
      (currentNav === 'trailers' &&
        trailerHeroItems.length > 1 &&
        current.closest('.trailer-hero-carousel')) ||
      (currentNav === 'streaming' &&
        streamingHeroItems.length > 1 &&
        current.closest('.streaming-hero-carousel')) ||
      (currentNav === 'cinema' &&
        cinemaHeroItems.length > 1 &&
        current.closest('.streaming-hero-carousel')))
  ) {
    const isTrailers = currentNav === 'trailers';
    const isStreaming = currentNav === 'streaming';
    const isCinema = currentNav === 'cinema';
    const usesStreamingChrome = isStreaming || isCinema;
    const slideHostSel = usesStreamingChrome
      ? '.streaming-hero-slide-host'
      : isTrailers
        ? '.trailer-hero-slide-host'
        : '.home-hero-slide-host';
    const prevClass = usesStreamingChrome
      ? 'streaming-hero-prev'
      : isTrailers
        ? 'trailer-hero-prev'
        : 'home-hero-prev';
    const nextClass = usesStreamingChrome
      ? 'streaming-hero-next'
      : isTrailers
        ? 'trailer-hero-next'
        : 'home-hero-next';
    const shift = isCinema
      ? shiftCinemaHero
      : isStreaming
        ? shiftStreamingHero
        : isTrailers
          ? shiftTrailerHero
          : shiftHomeHero;
    const actions = [
      ...screen.querySelectorAll(
        `${slideHostSel} .hero-actions [tabindex="0"], ${slideHostSel} .hero-actions button`,
      ),
    ].filter((el) => el instanceof HTMLElement && !el.disabled);
    const inActions = current.closest('.hero-actions');
    const onPrev = current.classList.contains(prevClass);
    const onNext = current.classList.contains(nextClass);
    const onPager =
      current.classList.contains('streaming-hero-dots') ||
      current.closest('.streaming-hero-dots');
    if (onPrev && event.key === 'ArrowLeft') {
      event.preventDefault();
      shift(-1, { focusPlay: true });
      return;
    }
    if (onNext && event.key === 'ArrowRight') {
      event.preventDefault();
      shift(1, { focusPlay: true });
      return;
    }
    if (onPager && usesStreamingChrome) {
      event.preventDefault();
      shift(event.key === 'ArrowRight' ? 1 : -1, { focusPlay: false });
      const pager = screen.querySelector('.streaming-hero-dots');
      if (pager instanceof HTMLElement) pager.focus({ preventScroll: true });
      return;
    }
    if (inActions && event.key === 'ArrowLeft' && actions[0] === current) {
      event.preventDefault();
      shift(-1, { focusPlay: true });
      return;
    }
    if (inActions && event.key === 'ArrowRight' && actions[actions.length - 1] === current) {
      event.preventDefault();
      shift(1, { focusPlay: true });
      return;
    }
  }

  if (handleTopnavDownToContent(current, event)) return;
  if (handleTopnavGroupDpad(current, event)) return;

  const currentRail = current instanceof HTMLElement ? current.closest('.rail') : null;

  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    if (handleRowVerticalDpad(current, event)) return;
  }

  // Prefer next/prev card in the same rail so off-screen posters stay reachable
  // even when spatial search would ignore them.
  if (
    currentRail &&
    (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  ) {
    const cards = [...currentRail.querySelectorAll('button.poster, button.billboard')].filter(
      (el) => el instanceof HTMLElement && !el.disabled && el.tabIndex !== -1,
    );
    const idx = cards.indexOf(current);
    if (idx >= 0) {
      const neighbor =
        event.key === 'ArrowRight' ? cards[idx + 1] || null : cards[idx - 1] || null;
      if (neighbor) {
        event.preventDefault();
        focusDpadTarget(neighbor);
        lastDpadNavAt = performance.now();
        return;
      }
    }
  }

  if (shouldThrottleSpatialDpad(event)) {
    event.preventDefault();
    return;
  }

  const target = findSpatialFocusTarget(current, event.key);
  if (!target) {
    if (
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight') &&
      current.closest('.detail-rating-pills')
    ) {
      const pills = [...current.closest('.detail-rating-pills').querySelectorAll('.rating-pill')].filter(
        isElementVisibleForFocus,
      );
      const pillIdx = pills.indexOf(current);
      const neighbor = event.key === 'ArrowRight' ? pills[pillIdx + 1] : pills[pillIdx - 1];
      if (neighbor instanceof HTMLElement) {
        event.preventDefault();
        neighbor.focus({ preventScroll: true });
        return;
      }
    }
    event.preventDefault();
    recoverDpadFocus();
    return;
  }

  event.preventDefault();
  focusDpadTarget(target);
  lastDpadNavAt = performance.now();
});

soundToggle?.addEventListener('click', () => {
  setIntroSoundEnabled(!isIntroSoundEnabled());
});
syncSoundToggle();

profileBtn?.addEventListener('click', () => {
  void openProfileGate({ allowCancel: true });
});

navDownloadsAlert?.addEventListener('click', () => {
  jumpToDownloadingRow();
});

let navClockSkipClick = false;
let navClockLongPressTimer = 0;

navMenuBtn?.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (navClockSkipClick) {
    navClockSkipClick = false;
    return;
  }
  toggleHolidaysPopover();
});

// Fire TV: long-press / context-menu clock still opens native App Menu / Settings.
navMenuBtn?.addEventListener('contextmenu', (event) => {
  if (window.NewflixNative && typeof window.NewflixNative.openMenu === 'function') {
    event.preventDefault();
    navClockSkipClick = true;
    closeHolidaysPopover({ restoreFocus: false });
    window.NewflixNative.openMenu();
  }
});

navMenuBtn?.addEventListener('pointerdown', (event) => {
  if (!window.NewflixNative || typeof window.NewflixNative.openMenu !== 'function') return;
  if (event.button != null && event.button !== 0) return;
  window.clearTimeout(navClockLongPressTimer);
  navClockLongPressTimer = window.setTimeout(() => {
    navClockSkipClick = true;
    closeHolidaysPopover({ restoreFocus: false });
    window.NewflixNative.openMenu();
  }, 650);
});
navMenuBtn?.addEventListener('pointerup', () => window.clearTimeout(navClockLongPressTimer));
navMenuBtn?.addEventListener('pointerleave', () => window.clearTimeout(navClockLongPressTimer));
navMenuBtn?.addEventListener('pointercancel', () => window.clearTimeout(navClockLongPressTimer));

document.addEventListener('click', (event) => {
  if (!isHolidaysPopoverOpen()) return;
  const wrap = document.querySelector('.nav-clock-wrap');
  if (wrap && wrap.contains(event.target)) return;
  closeHolidaysPopover({ restoreFocus: false });
});

document.addEventListener(
  'keydown',
  (event) => {
    if (event.key !== 'Escape') return;
    if (sportsTickerModalOpen) {
      event.preventDefault();
      event.stopPropagation();
      closeSportsTickerModal({ restoreFocus: true });
      return;
    }
    if (holidayToastEl()?.classList.contains('is-pinned')) {
      event.preventDefault();
      event.stopPropagation();
      dismissHolidayToast();
      return;
    }
    if (!isHolidaysPopoverOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    closeHolidaysPopover({ restoreFocus: true });
  },
  true,
);

sportsTickerPillEl()?.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (sportsTickerModalOpen) closeSportsTickerModal({ restoreFocus: true });
  else openSportsTickerModal();
});

document.getElementById('sports-ticker-modal-close')?.addEventListener('click', () => {
  closeSportsTickerModal({ restoreFocus: true });
});

sportsTickerModalEl()?.addEventListener('click', (event) => {
  if (event.target === sportsTickerModalEl()) {
    closeSportsTickerModal({ restoreFocus: true });
  }
});

document.addEventListener('focusin', (event) => {
  if (!isHolidaysPopoverOpen()) return;
  const wrap = document.querySelector('.nav-clock-wrap');
  if (wrap && wrap.contains(event.target)) return;
  closeHolidaysPopover({ restoreFocus: false });
});

holidayToastEl()?.addEventListener('click', (event) => {
  event.preventDefault();
  event.stopPropagation();
  dismissHolidayToast();
  closeSportsTickerModal({ restoreFocus: false });
  void openHolidaysPopover();
});
holidayToastEl()?.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  event.stopPropagation();
  dismissHolidayToast();
  closeSportsTickerModal({ restoreFocus: false });
  void openHolidaysPopover();
});

// Keep the top-menu download alert pill fresh, but rarely — downloads must not slow Fire TV browsing.
window.setInterval(async () => {
  if (document.hidden || isProfileGateOpen()) return;
  try {
    const next = await fetchJson('/api/tv/downloads');
    updateNavDownloadAlert(next.items || []);
  } catch {
    /* ignore transient errors */
  }
}, 60000);

profileGateBack?.addEventListener('click', () => {
  if (profileGateAllowCancel) closeProfileGate();
});

profileGateAddCancel?.addEventListener('click', () => {
  if (profileGateAddForm) profileGateAddForm.hidden = true;
  if (profileGateAddError) profileGateAddError.textContent = '';
  profileGateGrid?.querySelector('.profile-tile')?.focus();
});

profileGateAddForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const name = profileGateAddInput?.value?.trim() || '';
  if (!name) return;
  if (profileGateAddError) profileGateAddError.textContent = '';
  try {
    const res = await fetch('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not add profile');
    await loadProfiles();
    await selectProfile(data.profile, { loadHome: true });
  } catch (error) {
    if (profileGateAddError) {
      profileGateAddError.textContent = error instanceof Error ? error.message : String(error);
    }
  }
});

function isScreensaverPlaybackActive() {
  // Native Fire TV ExoPlayer handoff — treat as playing until the web UI regains focus.
  if (pendingNativePlayback) return true;
  // Whole player session blocks screensaver: playing, paused, buffering, ended, ratings card.
  // Otherwise idle cinema can cover the player (screensaver z-index is above player-shell).
  if (playerShell && !playerShell.classList.contains('hidden')) return true;
  if (trailerShell && !trailerShell.classList.contains('hidden')) return true;
  return false;
}

function isScreensaverBlocked() {
  if (document.hidden) return true;
  if (splash && !splash.classList.contains('is-done')) return true;
  if (isProfileGateOpen()) return true;
  const weather = document.getElementById('weather-shell');
  if (weather && !weather.classList.contains('hidden')) return true;
  const sportsModal = document.getElementById('sports-ticker-modal');
  if (sportsModal && !sportsModal.hidden && !sportsModal.classList.contains('hidden')) return true;
  return false;
}

function dismissScreensaverIfActive() {
  try {
    if (window.PicSeeScreensaver?.isActive?.()) {
      window.PicSeeScreensaver.hide?.();
      window.PicSeeScreensaver.resetIdle?.();
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

function initScreensaver() {
  if (!window.PicSeeScreensaver || typeof window.PicSeeScreensaver.init !== 'function') return;
  window.PicSeeScreensaver.init({
    getIsPlaying: isScreensaverPlaybackActive,
    isBlocked: isScreensaverBlocked,
    playMedia: async (item) => {
      if (!item || !item.id) return;
      const kind = String(item.type || 'movie');
      if (kind === 'movie') {
        await playMovie(item.id);
        return;
      }
      if (kind === 'series') {
        await playSeries(item.id);
        return;
      }
      if (kind === 'episode' && item.playUrl) {
        openPlayer(String(item.title || 'Episode'), item.playUrl, {
          episodeId: item.id,
          mediaTitle: String(item.title || 'Episode'),
          ratingKind: 'episode',
          ratingId: item.id,
          startAt: Number(item.resume || 0) > 30 ? Number(item.resume) : 0,
          backdropUrl: item.backdropUrl || item.posterUrl || null,
        });
      }
    },
  });
  // Keep idle clock honest around playback edges, and never leave cinema over video.
  const bumpScreensaverForPlayback = () => {
    window.PicSeeScreensaver?.hide?.();
    window.PicSeeScreensaver?.resetIdle?.();
  };
  player?.addEventListener('play', bumpScreensaverForPlayback);
  player?.addEventListener('playing', bumpScreensaverForPlayback);
  player?.addEventListener('pause', () => window.PicSeeScreensaver?.resetIdle?.());
  player?.addEventListener('ended', () => window.PicSeeScreensaver?.resetIdle?.());
}

/** Keep Weather hero titles on the same Y as Movies / Shows / Latest Trailers. */
function syncTopnavMetrics() {
  const topnav = document.querySelector('.topnav');
  if (!topnav) return;
  const height = Math.round(topnav.getBoundingClientRect().height);
  if (!Number.isFinite(height) || height <= 0) return;
  document.documentElement.style.setProperty('--topnav-height', `${height}px`);
}

async function boot() {
  const fireTv = isFireTvClient();
  if (fireTv) {
    document.documentElement.classList.add('firetv');
    document.body?.classList.add('firetv');
  } else {
    installRailWheelScroll();
  }
  if (window.NewflixNative && navMenuBtn) {
    // Clock opens holidays; long-press still opens App Menu on Fire TV.
    navMenuBtn.setAttribute('aria-label', 'Upcoming holidays');
    navMenuBtn.setAttribute('data-tooltip', 'Holidays · hold for App Menu');
  }

  syncTopnavMetrics();
  window.__picseeSyncTopnavMetrics = syncTopnavMetrics;
  window.addEventListener('resize', syncTopnavMetrics);
  updateNavClock();
  window.setInterval(updateNavClock, 30_000);
  void syncTodayHolidayReminder();
  void syncSportsTicker();
  window.setInterval(() => {
    void syncTodayHolidayReminder();
  }, 15 * 60 * 1000);
  window.setInterval(() => {
    if (document.hidden) return;
    void syncSportsTicker();
  }, 2 * 60 * 1000);
  initScreensaver();

  // Fire TV can mount Home behind the opener, so its request needn't wait for the clip.
  const profilesPromise = loadProfiles().catch(() => []);
  const introPromise = runSplashIntro().catch((error) => {
    console.error('Boot splash error', error);
  });
  if (!fireTv) await introPromise;
  await profilesPromise;

  try {
    if (profilesList.length > 1) {
      // Mount "Who's watching?" BEFORE hiding splash so Hero never flashes beforehand.
      await openProfileGate({ allowCancel: false, skipReload: true });
      if (!fireTv) finishSplash();
    } else if (profilesList.length === 1) {
      if (!fireTv) finishSplash();
      await selectProfile(profilesList[0], { loadHome: true });
    } else {
      profileSelectionPending = false;
      if (!fireTv) finishSplash();
      appRoot?.classList.add('is-ready');
      await showHome();
    }
  } catch (error) {
    profileSelectionPending = false;
    if (!fireTv) finishSplash();
    appRoot?.classList.add('is-ready');
    screen.innerHTML = `<div class="empty">Could not load TV preview: ${escapeHtml(error.message)}</div>`;
  } finally {
    if (fireTv) {
      await introPromise;
      finishSplash();
    }
  }
}

boot();
