/**
 * PicSee two-stage idle screensaver (vanilla JS).
 * Stage 1 — Classic Cinema (fanart Ken Burns) · Stage 2 — Ambient Cinema Lobby (OLED-safe HUD).
 */
(function (global) {
  const MODE_KEY = 'picsee.screensaverMode';
  const HOME_CITY_KEY = 'picsee.weatherHomeCity';
  const MODES = ['auto', 'cinema', 'ambient', 'off'];

  const STAGE1_MS = 3 * 60 * 1000;
  const STAGE2_MS = 15 * 60 * 1000;
  const SLIDE_MS = 18_000;
  const PRELOAD_LEAD_MS = 3_000;
  const CROSSFADE_MS = 2_000;
  const HUD_REFRESH_MS = 3 * 60 * 1000;
  const CLOCK_TICK_MS = 15_000;
  const WEATHER_TTL_MS = 15 * 60 * 1000;
  const MODE_POLL_MS = 60_000;

  /** @type {'active' | 'cinema' | 'ambient'} */
  let phase = 'active';
  let idleAnchor = Date.now();
  let tickTimer = null;
  let slideTimer = null;
  let preloadTimer = null;
  let hudTimer = null;
  let clockTimer = null;
  let wakeArmed = false;

  /** @type {Array<{ title: string, year: number|null, backdropUrl: string, posterUrl: string|null, type: string, id: number, watched?: boolean, resume?: number }>} */
  let catalog = [];
  let slideIndex = 0;
  let usingLayerA = true;
  let weatherCache = { at: 0, text: '' };
  let libraryFetchedAt = 0;
  let modePollTimer = null;
  /** @type {string} */
  let serverMode = '';
  /** @type {string} */
  let lastSlideKey = '';
  /** @type {string} */
  let lastContinueKey = '';

  /** @type {{ getIsPlaying?: () => boolean, isBlocked?: () => boolean } | null} */
  let hooks = null;

  const root = () => document.getElementById('screensaver');
  const layerA = () => document.getElementById('ss-layer-a');
  const layerB = () => document.getElementById('ss-layer-b');
  const metaEl = () => document.getElementById('ss-meta');
  const clockEl = () => document.getElementById('ss-clock');
  const dateEl = () => document.getElementById('ss-date');
  const logoEl = () => document.getElementById('ss-logo');
  const ambientEl = () => document.getElementById('ss-ambient');
  const hudEl = () => document.getElementById('ss-hud');
  const hudClock = () => document.getElementById('ss-hud-clock');
  const hudDate = () => document.getElementById('ss-hud-date');
  const hudWeather = () => document.getElementById('ss-hud-weather');
  const hudPoster = () => document.getElementById('ss-hud-poster');
  const hudTitle = () => document.getElementById('ss-hud-title');

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function modeLabel(mode) {
    switch (mode) {
      case 'cinema':
        return 'Cinema Drift Only';
      case 'ambient':
        return 'Ambient Black Only';
      case 'off':
        return 'Off';
      default:
        return 'Auto (Cinema → Ambient)';
    }
  }

  function getMode() {
    if (serverMode && MODES.includes(serverMode)) return serverMode;
    const raw = String(localStorage.getItem(MODE_KEY) || 'auto').toLowerCase();
    return MODES.includes(raw) ? raw : 'auto';
  }

  function setMode(mode, { persistLocal = true } = {}) {
    const next = MODES.includes(mode) ? mode : 'auto';
    serverMode = next;
    if (persistLocal) localStorage.setItem(MODE_KEY, next);
    syncNavButton();
    if (next === 'off') {
      hideOverlay({ soft: false });
      resetIdle();
    }
    return next;
  }

  async function syncModeFromServer() {
    try {
      const res = await fetch('/api/tv/screensaver-config', { cache: 'no-store' });
      if (!res.ok) return getMode();
      const data = await res.json();
      const mode = String(data?.mode || '').toLowerCase();
      if (MODES.includes(mode)) {
        setMode(mode, { persistLocal: true });
      }
    } catch {
      /* keep cached mode */
    }
    return getMode();
  }

  function syncNavButton() {
    const btn = document.getElementById('nav-screensaver-btn');
    if (!btn) return;
    const mode = getMode();
    btn.classList.toggle('is-off', mode === 'off');
    btn.title =
      mode === 'off'
        ? 'Screensaver off — change mode in Admin → Settings'
        : `Screensaver · ${modeLabel(mode)}`;
    btn.setAttribute('aria-label', btn.title);
  }

  function isPlaying() {
    try {
      return Boolean(hooks?.getIsPlaying?.());
    } catch {
      return false;
    }
  }

  function isBlocked() {
    try {
      if (hooks?.isBlocked?.()) return true;
    } catch {
      /* ignore */
    }
    if (document.hidden) return true;
    const splash = document.getElementById('splash');
    if (splash && !splash.classList.contains('is-done')) return true;
    const gate = document.getElementById('profile-gate');
    if (gate && !gate.classList.contains('hidden')) return true;
    return false;
  }

  function clearSlideTimers() {
    if (slideTimer) {
      window.clearTimeout(slideTimer);
      slideTimer = null;
    }
    if (preloadTimer) {
      window.clearTimeout(preloadTimer);
      preloadTimer = null;
    }
  }

  function clearHudTimer() {
    if (hudTimer) {
      window.clearInterval(hudTimer);
      hudTimer = null;
    }
  }

  function clearClockTimer() {
    if (clockTimer) {
      window.clearInterval(clockTimer);
      clockTimer = null;
    }
  }

  function resetIdle() {
    idleAnchor = Date.now();
  }

  function formatClock(date = new Date()) {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function formatDate(date = new Date()) {
    return date.toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  }

  function upgradeBackdrop(url) {
    if (!url) return '';
    return String(url).replace('/t/p/w780/', '/t/p/w1280/').replace('/t/p/w500/', '/t/p/w1280/');
  }

  function collectCatalog(data) {
    const items = [];
    const seen = new Set();
    const push = (item) => {
      if (!item || !item.id) return;
      const backdrop = upgradeBackdrop(item.backdropUrl || '');
      if (!backdrop) return;
      const key = `${item.type || 'movie'}:${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({
        title: String(item.title || item.name || 'Untitled'),
        year: Number.isFinite(Number(item.year)) ? Number(item.year) : null,
        backdropUrl: backdrop,
        posterUrl: item.posterUrl || null,
        type: item.type || 'movie',
        id: Number(item.id),
        watched: Boolean(item.watched),
        resume: Number(item.resumePositionSeconds || item.resume || 0) || 0,
      });
    };

    if (data?.hero) push(data.hero);
    for (const row of data?.rows || []) {
      for (const item of row.items || []) push(item);
    }
    return items;
  }

  async function ensureCatalog(force = false) {
    if (!force && catalog.length && Date.now() - libraryFetchedAt < 10 * 60 * 1000) {
      return catalog;
    }
    try {
      const res = await fetch('/api/tv/home', { cache: 'no-store' });
      if (!res.ok) throw new Error(`home ${res.status}`);
      const data = await res.json();
      catalog = collectCatalog(data);
      libraryFetchedAt = Date.now();
    } catch {
      /* keep prior catalog */
    }
    return catalog;
  }

  function itemKey(item) {
    return item ? `${item.type || 'movie'}:${item.id}` : '';
  }

  function pickRandomFrom(pool, avoidKey = '') {
    if (!pool.length) return null;
    if (pool.length === 1) return pool[0];
    const filtered = avoidKey ? pool.filter((item) => itemKey(item) !== avoidKey) : pool;
    const choices = filtered.length ? filtered : pool;
    return choices[Math.floor(Math.random() * choices.length)] || null;
  }

  function pickContinueWatching() {
    if (!catalog.length) return null;
    const continuing = catalog.filter((item) => item.resume > 30 && !item.watched);
    const unwatched = catalog.filter((item) => !item.watched);
    const pool = continuing.length ? continuing : unwatched.length ? unwatched : catalog;
    const picked = pickRandomFrom(pool, lastContinueKey);
    lastContinueKey = itemKey(picked);
    return picked;
  }

  function pickRandomSlideIndex() {
    if (!catalog.length) return 0;
    if (catalog.length === 1) return 0;
    let next = Math.floor(Math.random() * catalog.length);
    let guard = 0;
    while (itemKey(catalog[next]) === lastSlideKey && guard < 8) {
      next = Math.floor(Math.random() * catalog.length);
      guard += 1;
    }
    return next;
  }

  function wmoLabel(code) {
    const c = Number(code);
    if (c === 0) return 'Clear';
    if (c === 1 || c === 2) return 'Partly cloudy';
    if (c === 3) return 'Overcast';
    if (c === 45 || c === 48) return 'Fog';
    if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'Rain';
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'Snow';
    if (c >= 95) return 'Storm';
    return 'Cloudy';
  }

  function readHomeCity() {
    try {
      const raw = localStorage.getItem(HOME_CITY_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const name = String(parsed?.name || '').trim();
      const lat = Number(parsed?.lat);
      const lon = Number(parsed?.lon);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return { name, lat, lon };
    } catch {
      return null;
    }
  }

  async function fetchWeatherSummary() {
    if (weatherCache.text && Date.now() - weatherCache.at < WEATHER_TTL_MS) {
      return weatherCache.text;
    }
    const city = readHomeCity();
    if (!city) {
      weatherCache = { at: Date.now(), text: 'Set a Home City in Admin for local weather' };
      return weatherCache.text;
    }
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(city.lat)}` +
        `&longitude=${encodeURIComponent(city.lon)}` +
        `&current=temperature_2m,weather_code` +
        `&timezone=auto`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('weather');
      const data = await res.json();
      const temp = data?.current?.temperature_2m;
      const code = data?.current?.weather_code;
      const label = wmoLabel(code);
      const tempText = Number.isFinite(Number(temp)) ? `${Math.round(Number(temp))}°` : '';
      weatherCache = {
        at: Date.now(),
        text: `${city.name} · ${tempText} ${label}`.replace(/\s+/g, ' ').trim(),
      };
    } catch {
      weatherCache = { at: Date.now(), text: `${city.name} · Weather unavailable` };
    }
    return weatherCache.text;
  }

  function setLayerImage(el, url, animate) {
    if (!el) return;
    el.style.backgroundImage = url ? `url("${url}")` : '';
    el.classList.remove('is-kenburns-a', 'is-kenburns-b');
    if (animate) {
      // Force restart of Ken Burns.
      void el.offsetWidth;
      el.classList.add(usingLayerA ? 'is-kenburns-a' : 'is-kenburns-b');
    }
  }

  function showMeta(item) {
    const meta = metaEl();
    const clock = clockEl();
    const date = dateEl();
    if (clock) clock.textContent = formatClock();
    if (date) date.textContent = formatDate();
    if (!meta) return;
    if (!item) {
      meta.innerHTML = '';
      return;
    }
    const year = item.year ? ` · ${item.year}` : '';
    meta.innerHTML = `<span class="ss-meta-title">${escapeHtml(item.title)}</span><span class="ss-meta-year">${escapeHtml(year)}</span>`;
  }

  function restartLogoFloat() {
    const logo = logoEl();
    if (!logo) return;
    logo.classList.add('is-floating');
    logo.style.animation = 'none';
    void logo.offsetWidth;
    logo.style.animation = '';
  }

  function preloadImage(url) {
    return new Promise((resolve) => {
      if (!url) {
        resolve(false);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = url;
    });
  }

  async function showSlide(index, { instant = false } = {}) {
    if (!catalog.length) return;
    slideIndex = ((index % catalog.length) + catalog.length) % catalog.length;
    const item = catalog[slideIndex];
    lastSlideKey = itemKey(item);
    const nextIndex = pickRandomSlideIndex();
    const nextItem = catalog[nextIndex];
    const incoming = usingLayerA ? layerB() : layerA();
    const outgoing = usingLayerA ? layerA() : layerB();

    await preloadImage(item.backdropUrl);
    setLayerImage(incoming, item.backdropUrl, true);
    showMeta(item);

    if (instant) {
      incoming?.classList.add('is-visible');
      outgoing?.classList.remove('is-visible');
    } else {
      incoming?.classList.add('is-visible');
      window.setTimeout(() => outgoing?.classList.remove('is-visible'), CROSSFADE_MS);
    }

    usingLayerA = !usingLayerA;

    clearSlideTimers();
    preloadTimer = window.setTimeout(() => {
      void preloadImage(nextItem?.backdropUrl);
    }, Math.max(0, SLIDE_MS - PRELOAD_LEAD_MS));
    slideTimer = window.setTimeout(() => {
      void showSlide(nextIndex);
    }, SLIDE_MS);
  }

  async function renderAmbientHud() {
    const continueItem = pickContinueWatching();
    const clockNode = hudClock();
    const dateNode = hudDate();
    const weatherNode = hudWeather();
    const posterNode = hudPoster();
    const titleNode = hudTitle();
    if (clockNode) clockNode.textContent = formatClock();
    if (dateNode) dateNode.textContent = formatDate();
    if (weatherNode) weatherNode.textContent = await fetchWeatherSummary();
    if (posterNode) {
      const art = continueItem?.posterUrl || continueItem?.backdropUrl || '';
      posterNode.style.backgroundImage = art ? `url("${art}")` : '';
      posterNode.classList.toggle('is-empty', !art);
    }
    if (titleNode) {
      titleNode.textContent = continueItem
        ? `${continueItem.title}${continueItem.year ? ` (${continueItem.year})` : ''}`
        : 'Nothing queued';
    }
  }

  function armWakeCapture(on) {
    if (wakeArmed === on) return;
    wakeArmed = on;
    const opts = on ? { capture: true } : { capture: true };
    const method = on ? 'addEventListener' : 'removeEventListener';
    ['mousemove', 'keydown', 'touchstart', 'wheel', 'pointerdown'].forEach((name) => {
      window[method](name, onWakeEvent, opts);
    });
  }

  function onWakeEvent(event) {
    if (phase === 'active') {
      resetIdle();
      return;
    }
    // Swallow the wake gesture so Fire Stick remotes don't activate nav/play underneath.
    try {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') event.stopImmediatePropagation();
    } catch {
      /* ignore */
    }
    hideOverlay({ soft: false });
    resetIdle();
  }

  function enterCinema() {
    const el = root();
    if (!el || getMode() === 'off' || getMode() === 'ambient') return;
    phase = 'cinema';
    el.hidden = false;
    el.classList.add('is-active', 'is-cinema');
    el.classList.remove('is-ambient');
    el.setAttribute('aria-hidden', 'false');
    ambientEl()?.setAttribute('hidden', '');
    document.getElementById('ss-cinema')?.removeAttribute('hidden');
    armWakeCapture(true);
    restartLogoFloat();
    clearClockTimer();
    clockTimer = window.setInterval(() => {
      if (clockEl()) clockEl().textContent = formatClock();
      if (dateEl()) dateEl().textContent = formatDate();
    }, CLOCK_TICK_MS);
    void (async () => {
      await ensureCatalog();
      if (phase !== 'cinema') return;
      if (!catalog.length) {
        // No fanart — jump to ambient if allowed.
        if (getMode() === 'auto' || getMode() === 'ambient') enterAmbient();
        else hideOverlay({ soft: false });
        return;
      }
      lastSlideKey = '';
      slideIndex = pickRandomSlideIndex();
      usingLayerA = true;
      layerA()?.classList.remove('is-visible');
      layerB()?.classList.remove('is-visible');
      void showSlide(slideIndex, { instant: true });
    })();
  }

  function enterAmbient() {
    const el = root();
    if (!el || getMode() === 'off' || getMode() === 'cinema') return;
    phase = 'ambient';
    el.hidden = false;
    el.classList.add('is-active', 'is-ambient');
    el.classList.remove('is-cinema');
    el.setAttribute('aria-hidden', 'false');
    document.getElementById('ss-cinema')?.setAttribute('hidden', '');
    ambientEl()?.removeAttribute('hidden');
    clearSlideTimers();
    armWakeCapture(true);
    const hud = hudEl();
    if (hud) {
      hud.classList.add('is-drifting');
      // Restart the slow drift so each Ambient entry begins at a fresh path point.
      hud.style.animation = 'none';
      void hud.offsetWidth;
      hud.style.animation = '';
    }
    clearHudTimer();
    clearClockTimer();
    clockTimer = window.setInterval(() => {
      const node = hudClock();
      if (node) node.textContent = formatClock();
    }, CLOCK_TICK_MS);
    void (async () => {
      await ensureCatalog();
      if (phase !== 'ambient') return;
      await renderAmbientHud();
      hudTimer = window.setInterval(() => {
        void renderAmbientHud();
      }, HUD_REFRESH_MS);
    })();
  }

  function hideOverlay({ soft = false } = {}) {
    const el = root();
    phase = 'active';
    clearSlideTimers();
    clearHudTimer();
    clearClockTimer();
    armWakeCapture(false);
    if (!el) return;
    el.classList.remove('is-active', 'is-cinema', 'is-ambient');
    el.setAttribute('aria-hidden', 'true');
    if (!soft) el.hidden = true;
    layerA()?.classList.remove('is-visible', 'is-kenburns-a', 'is-kenburns-b');
    layerB()?.classList.remove('is-visible', 'is-kenburns-a', 'is-kenburns-b');
  }

  function startNow() {
    const mode = getMode();
    if (mode === 'off') {
      syncNavButton();
      return;
    }
    resetIdle();
    if (mode === 'ambient') enterAmbient();
    else enterCinema();
  }

  function onIdleTick() {
    if (isBlocked() || isPlaying()) {
      resetIdle();
      return;
    }
    const mode = getMode();
    if (mode === 'off') return;

    const idleFor = Date.now() - idleAnchor;

    if (phase === 'active') {
      if (mode === 'ambient' && idleFor >= STAGE1_MS) {
        enterAmbient();
        return;
      }
      if ((mode === 'auto' || mode === 'cinema') && idleFor >= STAGE1_MS) {
        enterCinema();
        return;
      }
    }

    if (phase === 'cinema' && mode === 'auto' && idleFor >= STAGE2_MS) {
      enterAmbient();
    }
  }

  function bindUi() {
    document.getElementById('nav-screensaver-btn')?.addEventListener('click', () => {
      startNow();
    });

    ['mousemove', 'keydown', 'touchstart', 'wheel', 'pointerdown'].forEach((name) => {
      window.addEventListener(
        name,
        () => {
          if (phase === 'active') resetIdle();
        },
        { passive: true },
      );
    });
  }

  function init(options = {}) {
    hooks = options || {};
    bindUi();
    hideOverlay({ soft: false });
    resetIdle();
    void syncModeFromServer().then(() => syncNavButton());
    if (tickTimer) window.clearInterval(tickTimer);
    tickTimer = window.setInterval(onIdleTick, 1000);
    if (modePollTimer) window.clearInterval(modePollTimer);
    modePollTimer = window.setInterval(() => {
      void syncModeFromServer();
    }, MODE_POLL_MS);
    window.setTimeout(() => {
      void ensureCatalog();
    }, 8000);
  }

  global.PicSeeScreensaver = {
    init,
    startNow,
    getMode,
    setMode,
    syncModeFromServer,
    hide: () => hideOverlay({ soft: false }),
    resetIdle,
  };
})(window);
