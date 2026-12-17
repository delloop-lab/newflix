/**
 * PicSee idle screensaver (vanilla JS).
 * Cinema Drift · Cinema Lobby Marquee · Ambient OLED HUD.
 */
(function (global) {
  const MODE_KEY = 'picsee.screensaverMode';
  const HOME_CITY_KEY = 'picsee.weatherHomeCity';
  const MODES = ['auto', 'cinema', 'marquee', 'lobbycard', 'ambient', 'off'];

  const STAGE1_MS = 3 * 60 * 1000;
  const STAGE_MARQUEE_MS = 9 * 60 * 1000;
  const STAGE2_MS = 15 * 60 * 1000;
  const SLIDE_MS = 30_000;
  const SYNOPSIS_DELAY_MS = 8_000;
  const PRELOAD_LEAD_MS = 4_000;
  const CROSSFADE_MS = 2_000;
  const HUD_REFRESH_MS = 3 * 60 * 1000;
  const LOBBY_CARD_MS = 15_000;
  const CLOCK_TICK_MS = 15_000;
  const WEATHER_TTL_MS = 15 * 60 * 1000;
  const MODE_POLL_MS = 60_000;

  /** @type {'active' | 'cinema' | 'marquee' | 'lobbycard' | 'ambient'} */
  let phase = 'active';
  let idleAnchor = Date.now();
  let tickTimer = null;
  let slideTimer = null;
  let preloadTimer = null;
  let synopsisTimer = null;
  let hudTimer = null;
  let clockTimer = null;
  let wakeArmed = false;

  /** @type {Array<object>} */
  let catalog = [];
  let slideIndex = 0;
  let usingLayerA = true;
  let weatherCache = {
    at: 0,
    text: '',
    city: '',
    temp: '',
    feels: '',
    label: '',
    icon: 'cloud',
    sun: '',
    sunriseIso: '',
    sunsetIso: '',
  };
  let libraryFetchedAt = 0;
  let libraryCounts = { movies: 0, series: 0 };
  let modePollTimer = null;
  /** @type {string} */
  let serverMode = '';
  /** @type {string} */
  let lastSlideKey = '';
  /** @type {string} */
  let lastContinueKey = '';
  /** @type {object|null} */
  let currentFeature = null;

  /** @type {{ getIsPlaying?: () => boolean, isBlocked?: () => boolean, playMedia?: (item: object) => Promise<void>|void } | null} */
  let hooks = null;

  const root = () => document.getElementById('screensaver');
  const layerA = () => document.getElementById('ss-layer-a');
  const layerB = () => document.getElementById('ss-layer-b');
  const metaEl = () => document.getElementById('ss-meta');
  const synopsisEl = () => document.getElementById('ss-synopsis');
  const clockEl = () => document.getElementById('ss-clock');
  const dateEl = () => document.getElementById('ss-date');
  const weatherEl = () => document.getElementById('ss-weather');
  const logoEl = () => document.getElementById('ss-logo');
  const cinemaEl = () => document.getElementById('ss-cinema');
  const marqueeEl = () => document.getElementById('ss-marquee');
  const lobbyCardEl = () => document.getElementById('ss-lobbycard');
  const ambientEl = () => document.getElementById('ss-ambient');
  const hudEl = () => document.getElementById('ss-hud');
  const hudClock = () => document.getElementById('ss-hud-clock');
  const hudDate = () => document.getElementById('ss-hud-date');
  const hudWeather = () => document.getElementById('ss-hud-weather');
  const hudWeatherIcon = () => document.getElementById('ss-hud-weather-icon');
  const hudWeatherMain = () => document.getElementById('ss-hud-weather-main');
  const hudWeatherSub = () => document.getElementById('ss-hud-weather-sub');
  const hudPoster = () => document.getElementById('ss-hud-poster');
  const hudProgress = () => document.getElementById('ss-hud-progress');
  const hudProgressBar = () => document.getElementById('ss-hud-progress-bar');
  const hudKicker = () => document.getElementById('ss-hud-kicker');
  const hudTitle = () => document.getElementById('ss-hud-title');
  const hudMeta = () => document.getElementById('ss-hud-meta');
  const hudRemaining = () => document.getElementById('ss-hud-remaining');
  const hudCollection = () => document.getElementById('ss-hud-collection');
  const mqClock = () => document.getElementById('ss-mq-clock');
  const mqDate = () => document.getElementById('ss-mq-date');
  const mqPoster = () => document.getElementById('ss-mq-poster');
  const mqTitle = () => document.getElementById('ss-mq-title');
  const mqMeta = () => document.getElementById('ss-mq-meta');
  const mqStrip = () => document.getElementById('ss-mq-strip');
  const lcDatetime = () => document.getElementById('ss-lc-datetime');
  const lcHero = () => document.getElementById('ss-lc-hero');
  const lcTitle = () => document.getElementById('ss-lc-title');
  const lcMeta = () => document.getElementById('ss-lc-meta');
  const lcStrip = () => document.getElementById('ss-lc-strip');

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
      case 'marquee':
        return 'Cinema Lobby Marquee';
      case 'lobbycard':
        return 'Vintage Lobby Card';
      case 'ambient':
        return 'Ambient Black Only';
      case 'off':
        return 'Off';
      default:
        return 'Auto (Cinema → Marquee → Ambient)';
    }
  }

  function lobbyMetaLine(item) {
    if (!item) return '';
    const bits = [];
    const genre = primaryGenre(item.genres);
    if (genre) bits.push(genre.toUpperCase());
    const sub = String(item.subtitle || '').trim();
    if (sub) bits.push(sub.toUpperCase());
    else {
      const runtime = formatRuntime(item.runtimeMinutes);
      if (runtime) bits.push(runtime.toUpperCase());
    }
    return bits.join(' · ');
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
      if (MODES.includes(mode)) setMode(mode, { persistLocal: true });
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
      return Boolean(hooks?.isBlocked?.());
    } catch {
      return false;
    }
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
    if (synopsisTimer) {
      window.clearTimeout(synopsisTimer);
      synopsisTimer = null;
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

  function formatDate(date = new Date(), { long = false } = {}) {
    if (long) {
      return date.toLocaleDateString([], {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      });
    }
    return date.toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });
  }

  function isNightHours(date = new Date()) {
    if (weatherCache.sunriseIso && weatherCache.sunsetIso) {
      const t = date.getTime();
      const rise = new Date(weatherCache.sunriseIso).getTime();
      const set = new Date(weatherCache.sunsetIso).getTime();
      if (Number.isFinite(rise) && Number.isFinite(set)) return t >= set || t < rise;
    }
    const hour = date.getHours();
    return hour >= 22 || hour < 6;
  }

  function applyNightMode() {
    const el = root();
    if (!el) return;
    el.classList.toggle('is-night', isNightHours());
  }

  function primaryGenre(genres) {
    return (
      String(genres || '')
        .split(',')
        .map((part) => part.trim())
        .find(Boolean) || ''
    );
  }

  function formatRuntime(minutes) {
    const n = Number(minutes);
    if (!Number.isFinite(n) || n <= 0) return '';
    return `${Math.round(n)} min`;
  }

  function formatMetaLine(item) {
    if (!item) return '';
    const bits = [];
    if (item.year) bits.push(String(item.year));
    const genre = primaryGenre(item.genres);
    if (genre) bits.push(genre);
    const runtime = formatRuntime(item.runtimeMinutes);
    if (runtime) bits.push(runtime);
    return bits.join(' · ');
  }

  function truncateText(value, max = 160) {
    const text = String(value || '').replace(/\s+/g, ' ').trim();
    if (!text) return '';
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1).trim()}…`;
  }

  function continueKicker(item) {
    if (!item) return 'Suggested';
    if (item.resume > 30 && !item.watched) return 'Continue Watching';
    if (item.type === 'episode' || /S\d+E\d+/i.test(String(item.subtitle || ''))) return 'Up Next';
    return 'Suggested';
  }

  function itemDurationSeconds(item) {
    if (!item) return 0;
    if (Number.isFinite(Number(item.durationSeconds)) && Number(item.durationSeconds) > 0) {
      return Number(item.durationSeconds);
    }
    if (Number.isFinite(Number(item.runtimeMinutes)) && Number(item.runtimeMinutes) > 0) {
      return Number(item.runtimeMinutes) * 60;
    }
    return 0;
  }

  function remainingCopy(item) {
    const duration = itemDurationSeconds(item);
    const resume = Number(item?.resume || 0);
    if (!duration || resume <= 30) return { pct: 0, text: '' };
    const left = Math.max(0, duration - resume);
    const mins = Math.max(1, Math.round(left / 60));
    const finishes = new Date(Date.now() + left * 1000);
    const finishLabel = finishes.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return {
      pct: Math.min(100, Math.max(2, (resume / duration) * 100)),
      text: `${mins} min${mins === 1 ? '' : 's'} remaining · Finishes at ${finishLabel}`,
    };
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
      const poster = item.posterUrl ? String(item.posterUrl) : null;
      const slideUrl = backdrop || poster || '';
      if (!slideUrl) return;
      const key = `${item.type || 'movie'}:${item.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({
        title: String(item.title || item.name || 'Untitled'),
        year: Number.isFinite(Number(item.year)) ? Number(item.year) : null,
        backdropUrl: backdrop,
        posterUrl: poster,
        slideUrl,
        type: item.type || 'movie',
        id: Number(item.id),
        watched: Boolean(item.watched),
        resume: Number(item.resumePositionSeconds || item.resume || 0) || 0,
        genres: String(item.genres || ''),
        runtimeMinutes: Number.isFinite(Number(item.runtimeMinutes))
          ? Number(item.runtimeMinutes)
          : null,
        durationSeconds: Number.isFinite(Number(item.durationSeconds))
          ? Number(item.durationSeconds)
          : null,
        subtitle: String(item.subtitle || ''),
        overview: String(item.overview || ''),
        playUrl: item.playUrl ? String(item.playUrl) : '',
        dateAdded: item.dateAdded || '',
      });
    };

    if (data?.hero) push(data.hero);
    for (const row of data?.rows || []) {
      for (const item of row.items || []) push(item);
    }
    return items;
  }

  function shuffleInPlace(list) {
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = list[i];
      list[i] = list[j];
      list[j] = tmp;
    }
    return list;
  }

  async function ensureCatalog(force = false) {
    if (!force && catalog.length && Date.now() - libraryFetchedAt < 10 * 60 * 1000) {
      return catalog;
    }
    try {
      const [homeRes, overviewRes] = await Promise.all([
        fetch('/api/tv/home', { cache: 'no-store' }),
        fetch('/api/overview', { cache: 'no-store' }).catch(() => null),
      ]);
      if (!homeRes.ok) throw new Error(`home ${homeRes.status}`);
      const data = await homeRes.json();
      catalog = shuffleInPlace(collectCatalog(data));
      libraryFetchedAt = Date.now();
      if (overviewRes && overviewRes.ok) {
        const overview = await overviewRes.json();
        libraryCounts = {
          movies: Number(overview?.counts?.movies) || 0,
          series: Number(overview?.counts?.series) || 0,
        };
      }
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

  function recentlyAdded(limit = 4) {
    const ranked = [...catalog].sort((a, b) => String(b.dateAdded || '').localeCompare(String(a.dateAdded || '')));
    const out = [];
    const seen = new Set();
    for (const item of ranked) {
      const key = itemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= limit) break;
    }
    if (out.length < limit) {
      for (const item of catalog) {
        const key = itemKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
        if (out.length >= limit) break;
      }
    }
    return out;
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

  function wmoIcon(code) {
    const c = Number(code);
    if (c === 0) return 'clear';
    if (c === 1 || c === 2) return 'partly';
    if (c === 3) return 'cloud';
    if (c === 45 || c === 48) return 'fog';
    if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return 'rain';
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
    if (c >= 95) return 'storm';
    return 'cloud';
  }

  function formatSunTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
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
      return weatherCache;
    }
    const city = readHomeCity();
    if (!city) {
      weatherCache = {
        at: Date.now(),
        text: 'Set a Home City in Admin for local weather',
        city: '',
        temp: '',
        feels: '',
        label: '',
        icon: 'cloud',
        sun: '',
        sunriseIso: '',
        sunsetIso: '',
      };
      return weatherCache;
    }
    try {
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(city.lat)}` +
        `&longitude=${encodeURIComponent(city.lon)}` +
        `&current=temperature_2m,apparent_temperature,weather_code` +
        `&daily=sunrise,sunset` +
        `&forecast_days=1` +
        `&timezone=auto`;
      const res = await fetch(url);
      if (!res.ok) throw new Error('weather');
      const data = await res.json();
      const temp = data?.current?.temperature_2m;
      const feels = data?.current?.apparent_temperature;
      const code = data?.current?.weather_code;
      const label = wmoLabel(code);
      const tempText = Number.isFinite(Number(temp)) ? `${Math.round(Number(temp))}°` : '';
      const feelsText = Number.isFinite(Number(feels)) ? `${Math.round(Number(feels))}°` : '';
      const sunriseIso = String(data?.daily?.sunrise?.[0] || '');
      const sunsetIso = String(data?.daily?.sunset?.[0] || '');
      const sunrise = formatSunTime(sunriseIso);
      const sunset = formatSunTime(sunsetIso);
      const sunBits = [];
      if (sunrise) sunBits.push(`Sunrise ${sunrise}`);
      if (sunset) sunBits.push(`Sunset ${sunset}`);
      weatherCache = {
        at: Date.now(),
        text: `${city.name} · ${tempText} ${label}`.replace(/\s+/g, ' ').trim(),
        city: city.name,
        temp: tempText,
        feels: feelsText,
        label,
        icon: wmoIcon(code),
        sun: sunBits.join(' · '),
        sunriseIso,
        sunsetIso,
      };
    } catch {
      weatherCache = {
        at: Date.now(),
        text: `${city.name} · Weather unavailable`,
        city: city.name,
        temp: '',
        feels: '',
        label: 'Unavailable',
        icon: 'cloud',
        sun: '',
        sunriseIso: '',
        sunsetIso: '',
      };
    }
    return weatherCache;
  }

  function setLayerImage(el, url, animate) {
    if (!el) return;
    el.style.backgroundImage = url ? `url("${url}")` : '';
    el.classList.remove('is-kenburns-a', 'is-kenburns-b');
    if (animate) {
      void el.offsetWidth;
      el.classList.add(usingLayerA ? 'is-kenburns-a' : 'is-kenburns-b');
    }
  }

  function showMeta(item) {
    const meta = metaEl();
    const clock = clockEl();
    const date = dateEl();
    const synopsis = synopsisEl();
    if (clock) clock.textContent = formatClock();
    if (date) date.textContent = formatDate();
    void refreshCinemaWeather();
    if (!meta) return;
    if (!item) {
      meta.innerHTML = '';
      if (synopsis) {
        synopsis.textContent = '';
        synopsis.classList.remove('is-visible');
      }
      return;
    }
    const line = [item.title, formatMetaLine(item)].filter(Boolean).join(' · ');
    meta.innerHTML = `<span class="ss-meta-title">${escapeHtml(line)}</span>`;
    if (synopsis) {
      synopsis.classList.remove('is-visible');
      synopsis.textContent = truncateText(item.overview, 170);
      if (synopsisTimer) window.clearTimeout(synopsisTimer);
      if (synopsis.textContent) {
        synopsisTimer = window.setTimeout(() => {
          if (phase === 'cinema') synopsis.classList.add('is-visible');
        }, SYNOPSIS_DELAY_MS);
      }
    }
  }

  async function refreshCinemaWeather() {
    const node = weatherEl();
    if (!node) return;
    const wx = await fetchWeatherSummary();
    node.textContent = wx.text || '';
    applyNightMode();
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
    if (!catalog.length || phase !== 'cinema') return;
    slideIndex =
      Number.isFinite(index) && index >= 0
        ? ((index % catalog.length) + catalog.length) % catalog.length
        : pickRandomSlideIndex();
    const item = catalog[slideIndex];
    currentFeature = item;
    lastSlideKey = itemKey(item);
    const nextIndex = pickRandomSlideIndex();
    const nextItem = catalog[nextIndex];
    const incoming = usingLayerA ? layerB() : layerA();
    const outgoing = usingLayerA ? layerA() : layerB();

    const art = item.slideUrl || item.backdropUrl || item.posterUrl || '';
    await preloadImage(art);
    if (phase !== 'cinema') return;
    setLayerImage(incoming, art, true);
    incoming?.classList.toggle('is-poster-fallback', Boolean(item.posterUrl && !item.backdropUrl));
    showMeta(item);
    applyNightMode();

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
      void preloadImage(nextItem?.slideUrl || nextItem?.backdropUrl || nextItem?.posterUrl);
    }, Math.max(0, SLIDE_MS - PRELOAD_LEAD_MS));
    slideTimer = window.setTimeout(() => {
      void showSlide(nextIndex);
    }, SLIDE_MS);
  }

  function weatherAwareCollectionLine(wx) {
    const movies = libraryCounts.movies;
    const series = libraryCounts.series;
    if (!movies && !series) return '';
    const city = wx?.city || 'home';
    const label = String(wx?.label || '').toLowerCase();
    const cozy =
      isNightHours() &&
      (label.includes('rain') ||
        label.includes('overcast') ||
        label.includes('cloud') ||
        label.includes('storm') ||
        label.includes('snow') ||
        label.includes('fog'));
    if (cozy) {
      return `Cozy night in ${city} — ${movies} movie${movies === 1 ? '' : 's'} · ${series} series ready`;
    }
    return `${movies} movie${movies === 1 ? '' : 's'} · ${series} series`;
  }

  async function renderAmbientHud() {
    const continueItem = pickContinueWatching();
    currentFeature = continueItem;
    applyNightMode();
    if (hudClock()) hudClock().textContent = formatClock();
    if (hudDate()) hudDate().textContent = formatDate(new Date(), { long: true });

    const wx = await fetchWeatherSummary();
    if (hudWeatherIcon()) hudWeatherIcon().setAttribute('data-icon', wx.icon || 'cloud');
    if (hudWeatherMain()) {
      hudWeatherMain().textContent = [wx.city, wx.temp, wx.label].filter(Boolean).join(' · ') || wx.text || '';
    }
    if (hudWeatherSub()) {
      const subBits = [];
      if (wx.feels) subBits.push(`Feels like ${wx.feels}`);
      if (wx.sun) subBits.push(wx.sun);
      hudWeatherSub().textContent = subBits.join(' · ');
      hudWeatherSub().hidden = !hudWeatherSub().textContent;
    }
    if (hudWeather()) hudWeather().hidden = !(wx.text || wx.city);

    const art = continueItem?.posterUrl || continueItem?.backdropUrl || '';
    if (hudPoster()) {
      hudPoster().style.backgroundImage = art ? `url("${art}")` : '';
      hudPoster().classList.toggle('is-empty', !art);
    }

    const remain = remainingCopy(continueItem);
    if (hudProgress() && hudProgressBar()) {
      if (remain.pct > 0) {
        hudProgress().hidden = false;
        hudProgressBar().style.width = `${remain.pct}%`;
      } else {
        hudProgress().hidden = true;
        hudProgressBar().style.width = '0%';
      }
    }
    if (hudRemaining()) {
      hudRemaining().textContent = remain.text;
      hudRemaining().hidden = !remain.text;
    }

    if (hudKicker()) hudKicker().textContent = continueKicker(continueItem);
    if (hudTitle()) {
      hudTitle().textContent = continueItem
        ? `${continueItem.title}${continueItem.year ? ` (${continueItem.year})` : ''}`
        : 'Nothing queued';
    }
    if (hudMeta()) {
      const extra = continueItem?.subtitle ? String(continueItem.subtitle) : '';
      hudMeta().textContent = [formatMetaLine(continueItem), extra].filter(Boolean).join(' · ');
      hudMeta().hidden = !hudMeta().textContent;
    }
    if (hudCollection()) {
      const line = weatherAwareCollectionLine(wx);
      if (line) {
        hudCollection().hidden = false;
        hudCollection().innerHTML =
          `<span class="ss-hud-collection-kicker">Your Collection</span>` +
          `<span class="ss-hud-collection-stats">${escapeHtml(line)}</span>`;
      } else {
        hudCollection().hidden = true;
        hudCollection().innerHTML = '';
      }
    }
  }

  async function renderMarquee() {
    applyNightMode();
    if (mqClock()) mqClock().textContent = formatClock();
    if (mqDate()) mqDate().textContent = formatDate(new Date(), { long: true });

    const nowItem = pickContinueWatching();
    currentFeature = nowItem;
    const art = nowItem?.posterUrl || nowItem?.backdropUrl || '';
    if (mqPoster()) {
      mqPoster().style.backgroundImage = art ? `url("${art}")` : '';
      mqPoster().classList.toggle('is-empty', !art);
    }
    if (mqTitle()) {
      mqTitle().textContent = nowItem
        ? `${nowItem.title}${nowItem.year ? ` (${nowItem.year})` : ''}`
        : 'Nothing queued';
    }
    if (mqMeta()) {
      mqMeta().textContent = [formatMetaLine(nowItem), nowItem?.subtitle || ''].filter(Boolean).join(' · ');
    }

    const strip = mqStrip();
    if (strip) {
      const recent = recentlyAdded(4);
      strip.innerHTML = recent
        .map((item) => {
          const poster = item.posterUrl || item.backdropUrl || '';
          return `<div class="ss-mq-tile" title="${escapeHtml(item.title)}">
            <div class="ss-mq-tile-art${poster ? '' : ' is-empty'}" style="${
              poster ? `background-image:url('${poster.replace(/'/g, "%27")}')` : ''
            }"></div>
            <div class="ss-mq-tile-title">${escapeHtml(item.title)}</div>
          </div>`;
        })
        .join('');
    }
  }

  async function renderLobbyCard() {
    applyNightMode();
    const now = new Date();
    if (lcDatetime()) {
      lcDatetime().textContent = `${formatDate(now, { long: true })} · ${formatClock(now)}`;
    }

    // nowShowing → Continue Watching priority (same pool as marquee)
    const nowShowing = pickContinueWatching();
    currentFeature = nowShowing;
    const heroArt = nowShowing?.backdropUrl || nowShowing?.slideUrl || nowShowing?.posterUrl || '';
    if (lcHero()) {
      lcHero().style.backgroundImage = heroArt ? `url("${heroArt}")` : '';
      lcHero().classList.toggle('is-empty', !heroArt);
    }
    if (lcTitle()) {
      const title = nowShowing
        ? `${String(nowShowing.title || '').toUpperCase()}${
            nowShowing.year ? ` (${nowShowing.year})` : ''
          }`
        : 'NOTHING QUEUED';
      lcTitle().textContent = title;
    }
    if (lcMeta()) {
      lcMeta().textContent = lobbyMetaLine(nowShowing);
    }

    // postage-stamp portraits — reshuffle each lobby-card cycle
    const strip = lcStrip();
    if (strip) {
      const featureKey = itemKey(nowShowing);
      const stampPool = catalog.filter((item) => itemKey(item) !== featureKey);
      const source = stampPool.length ? stampPool : catalog;
      const stamps = [];
      const used = new Set();
      const shuffled = [...source].sort(() => Math.random() - 0.5);
      for (const item of shuffled) {
        const key = itemKey(item);
        if (used.has(key)) continue;
        used.add(key);
        stamps.push(item);
        if (stamps.length >= 4) break;
      }
      if (stamps.length < 4) {
        for (const item of recentlyAdded(4)) {
          const key = itemKey(item);
          if (used.has(key)) continue;
          used.add(key);
          stamps.push(item);
          if (stamps.length >= 4) break;
        }
      }
      strip.innerHTML = stamps
        .map((item) => {
          const poster = item.posterUrl || item.backdropUrl || '';
          return `<div class="ss-lc-stamp" title="${escapeHtml(item.title)}">
            <div class="ss-lc-stamp-art${poster ? '' : ' is-empty'}" style="${
              poster ? `background-image:url('${poster.replace(/'/g, "%27")}')` : ''
            }"></div>
          </div>`;
        })
        .join('');
    }
  }

  function hideStages() {
    cinemaEl()?.setAttribute('hidden', '');
    marqueeEl()?.setAttribute('hidden', '');
    lobbyCardEl()?.setAttribute('hidden', '');
    ambientEl()?.setAttribute('hidden', '');
  }

  function armWakeCapture(on) {
    if (wakeArmed === on) return;
    wakeArmed = on;
    const method = on ? 'addEventListener' : 'removeEventListener';
    ['mousemove', 'keydown', 'keyup', 'touchstart', 'touchend', 'wheel', 'pointerdown', 'click'].forEach(
      (name) => {
        window[method](name, onWakeEvent, { capture: true });
      },
    );
    const el = root();
    if (el) {
      el[method]('click', onScreensaverPointerDismiss);
      el[method]('pointerup', onScreensaverPointerDismiss);
    }
  }

  function skipNextFeature() {
    if (phase === 'cinema') {
      void showSlide(pickRandomSlideIndex());
      return;
    }
    if (phase === 'ambient') {
      void renderAmbientHud();
      return;
    }
    if (phase === 'marquee') {
      void renderMarquee();
      return;
    }
    if (phase === 'lobbycard') {
      void renderLobbyCard();
    }
  }

  async function playCurrentFeature() {
    const item = currentFeature;
    if (!item || typeof hooks?.playMedia !== 'function') {
      hideOverlay({ soft: false });
      resetIdle();
      return;
    }
    hideOverlay({ soft: false });
    resetIdle();
    try {
      await hooks.playMedia(item);
    } catch {
      /* ignore play errors */
    }
  }

  function onWakeEvent(event) {
    if (phase === 'active') {
      resetIdle();
      return;
    }

    if (event.type === 'keydown') {
      const key = event.key;
      // Fire TV Back / Escape always dismisses — never leave users stuck on cinema.
      if (key === 'Escape' || key === 'Backspace' || key === 'GoBack') {
        try {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation?.();
        } catch {
          /* ignore */
        }
        hideOverlay({ soft: false });
        resetIdle();
        return;
      }
      if (key === 'ArrowRight') {
        try {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation?.();
        } catch {
          /* ignore */
        }
        skipNextFeature();
        return;
      }
      if (key === 'Enter' || key === ' ') {
        try {
          event.preventDefault();
          event.stopPropagation();
          event.stopImmediatePropagation?.();
        } catch {
          /* ignore */
        }
        void playCurrentFeature();
        return;
      }
    }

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

  function onScreensaverPointerDismiss(event) {
    if (phase === 'active') return;
    try {
      event.preventDefault();
      event.stopPropagation();
    } catch {
      /* ignore */
    }
    hideOverlay({ soft: false });
    resetIdle();
  }

  function enterCinema() {
    const mode = getMode();
    const el = root();
    // Locked Ambient/Marquee/Lobby Card modes skip Cinema; Auto + Cinema enter here.
    if (!el || mode === 'off' || mode === 'ambient' || mode === 'marquee' || mode === 'lobbycard') return;
    phase = 'cinema';
    el.hidden = false;
    el.classList.add('is-active', 'is-cinema');
    el.classList.remove('is-ambient', 'is-marquee', 'is-lobbycard');
    el.setAttribute('aria-hidden', 'false');
    hideStages();
    cinemaEl()?.removeAttribute('hidden');
    armWakeCapture(true);
    restartLogoFloat();
    clearClockTimer();
    clearHudTimer();
    applyNightMode();
    if (clockEl()) clockEl().textContent = formatClock();
    if (dateEl()) dateEl().textContent = formatDate();
    void refreshCinemaWeather();
    clockTimer = window.setInterval(() => {
      applyNightMode();
      if (clockEl()) clockEl().textContent = formatClock();
      if (dateEl()) dateEl().textContent = formatDate();
      void refreshCinemaWeather();
    }, CLOCK_TICK_MS);
    void (async () => {
      await ensureCatalog();
      if (phase !== 'cinema') return;
      if (!catalog.length) {
        if (mode === 'auto') enterAmbient();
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

  function enterMarquee() {
    const mode = getMode();
    const el = root();
    // Auto + Marquee only (other locked modes stay put).
    if (!el || mode === 'off' || mode === 'cinema' || mode === 'ambient' || mode === 'lobbycard') return;
    phase = 'marquee';
    el.hidden = false;
    el.classList.add('is-active', 'is-marquee');
    el.classList.remove('is-cinema', 'is-ambient', 'is-lobbycard');
    el.setAttribute('aria-hidden', 'false');
    hideStages();
    marqueeEl()?.removeAttribute('hidden');
    clearSlideTimers();
    clearHudTimer();
    armWakeCapture(true);
    applyNightMode();
    clearClockTimer();
    clockTimer = window.setInterval(() => {
      applyNightMode();
      if (mqClock()) mqClock().textContent = formatClock();
      if (mqDate()) mqDate().textContent = formatDate(new Date(), { long: true });
    }, CLOCK_TICK_MS);
    void (async () => {
      await ensureCatalog();
      if (phase !== 'marquee') return;
      await renderMarquee();
      hudTimer = window.setInterval(() => {
        void renderMarquee();
      }, HUD_REFRESH_MS);
    })();
  }

  function enterLobbyCard() {
    const mode = getMode();
    const el = root();
    // Selectable Vintage Lobby Card mode (not in Auto cycle yet).
    if (!el || mode !== 'lobbycard') return;
    phase = 'lobbycard';
    el.hidden = false;
    el.classList.add('is-active', 'is-lobbycard');
    el.classList.remove('is-cinema', 'is-ambient', 'is-marquee');
    el.setAttribute('aria-hidden', 'false');
    hideStages();
    lobbyCardEl()?.removeAttribute('hidden');
    clearSlideTimers();
    clearHudTimer();
    armWakeCapture(true);
    applyNightMode();
    clearClockTimer();
    clockTimer = window.setInterval(() => {
      applyNightMode();
      const now = new Date();
      if (lcDatetime()) {
        lcDatetime().textContent = `${formatDate(now, { long: true })} · ${formatClock(now)}`;
      }
    }, CLOCK_TICK_MS);
    void (async () => {
      await ensureCatalog();
      if (phase !== 'lobbycard') return;
      await renderLobbyCard();
      hudTimer = window.setInterval(() => {
        void renderLobbyCard();
      }, LOBBY_CARD_MS);
    })();
  }

  function enterAmbient() {
    const mode = getMode();
    const el = root();
    // Auto + Ambient only (other locked modes stay put).
    if (!el || mode === 'off' || mode === 'cinema' || mode === 'marquee' || mode === 'lobbycard') return;
    phase = 'ambient';
    el.hidden = false;
    el.classList.add('is-active', 'is-ambient');
    el.classList.remove('is-cinema', 'is-marquee', 'is-lobbycard');
    el.setAttribute('aria-hidden', 'false');
    hideStages();
    ambientEl()?.removeAttribute('hidden');
    clearSlideTimers();
    armWakeCapture(true);
    const hud = hudEl();
    if (hud) {
      hud.classList.add('is-drifting');
      hud.style.animation = 'none';
      void hud.offsetWidth;
      hud.style.animation = '';
    }
    clearHudTimer();
    clearClockTimer();
    applyNightMode();
    clockTimer = window.setInterval(() => {
      applyNightMode();
      if (hudClock()) hudClock().textContent = formatClock();
      if (hudDate()) hudDate().textContent = formatDate(new Date(), { long: true });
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
    currentFeature = null;
    clearSlideTimers();
    clearHudTimer();
    clearClockTimer();
    armWakeCapture(false);
    if (!el) return;
    el.classList.remove('is-active', 'is-cinema', 'is-ambient', 'is-marquee', 'is-lobbycard', 'is-night');
    el.setAttribute('aria-hidden', 'true');
    if (!soft) el.hidden = true;
    hideStages();
    layerA()?.classList.remove('is-visible', 'is-kenburns-a', 'is-kenburns-b', 'is-poster-fallback');
    layerB()?.classList.remove('is-visible', 'is-kenburns-a', 'is-kenburns-b', 'is-poster-fallback');
    synopsisEl()?.classList.remove('is-visible');
  }

  function startNow() {
    const mode = getMode();
    if (mode === 'off') {
      syncNavButton();
      return;
    }
    resetIdle();
    if (mode === 'ambient') enterAmbient();
    else if (mode === 'marquee') enterMarquee();
    else if (mode === 'lobbycard') enterLobbyCard();
    else enterCinema();
  }

  function onIdleTick() {
    if (isBlocked() || isPlaying()) {
      // If cinema somehow covered playback, tear it down immediately.
      if (phase !== 'active') hideOverlay({ soft: false });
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
      if (mode === 'marquee' && idleFor >= STAGE1_MS) {
        enterMarquee();
        return;
      }
      if (mode === 'lobbycard' && idleFor >= STAGE1_MS) {
        enterLobbyCard();
        return;
      }
      if ((mode === 'auto' || mode === 'cinema') && idleFor >= STAGE1_MS) {
        enterCinema();
        return;
      }
    }

    if (mode === 'auto') {
      if (phase === 'cinema' && idleFor >= STAGE_MARQUEE_MS) {
        enterMarquee();
        return;
      }
      if ((phase === 'cinema' || phase === 'marquee') && idleFor >= STAGE2_MS) {
        enterAmbient();
      }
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
      void fetchWeatherSummary();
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
    isActive: () => phase !== 'active',
  };
})(window);
