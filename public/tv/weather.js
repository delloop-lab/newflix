/**
 * PicSee Weather — full-screen broadcast-style regional weather map.
 * Depends on Leaflet (global L) and window.WEATHER_REGIONS.
 */
(function () {
  const CACHE_TTL_MS = 15 * 60 * 1000;
  const TILE_URL =
    'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}';
  const TILE_ATTR = 'Tiles &copy; Esri — Source: Esri, HERE, Garmin, FAO, NOAA, USGS';
  const RAINVIEWER_MAPS = 'https://api.rainviewer.com/public/weather-maps.json';
  const RADAR_OPACITY = 0.45;
  const RADAR_FRAME_MS = 600;

  const BADGE_W = 92;
  const BADGE_H = 40;

  /** @type {Map<string, { at: number, cities: Array<Record<string, unknown>> }>} */
  const weatherCache = new Map();

  /** @type {Array<Record<string, unknown>>} */
  let activeCities = [];

  let map = null;
  let markerLayer = null;
  let radarPane = null;
  /** @type {Array<{ time: number, path: string }>} */
  let radarFrames = [];
  let radarHost = '';
  /** @type {Array<import('leaflet').TileLayer>} */
  let radarLayers = [];
  let radarIndex = 0;
  let radarTimer = null;
  let radarEnabled = true;
  let radarBusy = false;

  let activeRegionId = 'europe';
  let clockTimer = null;
  let spotlightCityId = null;
  let lastFocus = null;

  const shell = () => document.getElementById('weather-shell');
  const mapEl = () => document.getElementById('weather-map');
  const regionPills = () => document.getElementById('weather-region-pills');
  const clockEl = () => document.getElementById('weather-clock');
  const regionLabel = () => document.getElementById('weather-region-label');
  const tickerEl = () => document.getElementById('weather-ticker');
  const detailEl = () => document.getElementById('weather-detail');
  const radarToggle = () => document.getElementById('weather-radar-toggle');
  const musicToggle = () => document.getElementById('weather-music-toggle');

  const MUSIC_PREF_KEY = 'picsee.weatherMusic';
  const MUSIC_VOLUME = 0.22;
  let musicEnabled = localStorage.getItem(MUSIC_PREF_KEY) !== 'false';
  /** @type {AudioContext | null} */
  let musicCtx = null;
  let musicMaster = null;
  let musicRunning = false;
  /** @type {number[]} */
  let musicTimers = [];
  /** @type {OscillatorNode[]} */
  let musicDrones = [];

  function regions() {
    return Array.isArray(window.WEATHER_REGIONS) ? window.WEATHER_REGIONS : [];
  }

  function findRegion(id) {
    return regions().find((r) => r.id === id) || regions()[0] || null;
  }

  async function loadEnabledRegions() {
    try {
      const response = await fetch('/api/tv/weather-config');
      if (!response.ok) return;
      const data = await response.json();
      if (Array.isArray(data.regions) && data.regions.length) {
        window.WEATHER_REGIONS = data.regions;
      } else if (Array.isArray(data.enabledIds) && Array.isArray(window.WEATHER_REGIONS)) {
        const enabled = new Set(data.enabledIds.map(String));
        window.WEATHER_REGIONS = window.WEATHER_REGIONS.filter((r) => enabled.has(r.id));
      }
    } catch {
      // Keep static weather-regions.js fallback.
    }
  }

  function wmoIcon(code) {
    const c = Number(code);
    if (c === 0) return { key: 'clear', label: 'Clear' };
    if (c === 1 || c === 2) return { key: 'partly', label: 'Partly cloudy' };
    if (c === 3) return { key: 'overcast', label: 'Overcast' };
    if (c === 45 || c === 48) return { key: 'fog', label: 'Fog' };
    if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) return { key: 'rain', label: 'Rain' };
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return { key: 'snow', label: 'Snow' };
    if (c >= 95 && c <= 99) return { key: 'storm', label: 'Storm' };
    return { key: 'overcast', label: 'Cloudy' };
  }

  function animatedIconHtml(key, sizeClass = '') {
    const cls = `wx-ani ${sizeClass} wx-ani-${key}`.trim();
    if (key === 'clear') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-sun"><circle cx="16" cy="16" r="6"/><g class="wx-sun-rays" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M16 3v4M16 25v4M3 16h4M25 16h4M6.4 6.4l2.8 2.8M22.8 22.8l2.8 2.8M25.6 6.4l-2.8 2.8M9.2 22.8l-2.8 2.8"/></g></g></svg></span>`;
    }
    if (key === 'partly') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-sun wx-sun-small"><circle cx="11" cy="11" r="4.5"/><g class="wx-sun-rays" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M11 2.5v2.6M11 16.9v2.6M2.5 11h2.6M16.9 11h2.6"/></g></g><g class="wx-cloud"><ellipse cx="18" cy="20" rx="8" ry="5.2"/><ellipse cx="12.5" cy="21.2" rx="5.2" ry="3.8"/></g></svg></span>`;
    }
    if (key === 'overcast') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-cloud wx-cloud-back"><ellipse cx="14" cy="15" rx="8" ry="4.6"/></g><g class="wx-cloud"><ellipse cx="18" cy="18.5" rx="8.5" ry="5.4"/><ellipse cx="11.5" cy="19.6" rx="5.4" ry="3.8"/></g></svg></span>`;
    }
    if (key === 'fog') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-fog-lines" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path class="wx-fog-1" d="M5 12h22"/><path class="wx-fog-2" d="M7 17h18"/><path class="wx-fog-3" d="M6 22h20"/></g></svg></span>`;
    }
    if (key === 'rain') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-cloud"><ellipse cx="16" cy="12.5" rx="8.2" ry="5"/><ellipse cx="11" cy="13.6" rx="5" ry="3.5"/></g><g class="wx-drops" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path class="wx-drop d1" d="M10 20v5"/><path class="wx-drop d2" d="M16 21v5"/><path class="wx-drop d3" d="M22 20v5"/></g></svg></span>`;
    }
    if (key === 'snow') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-cloud"><ellipse cx="16" cy="12" rx="8" ry="4.8"/><ellipse cx="11" cy="13.2" rx="5" ry="3.4"/></g><g class="wx-flakes"><circle class="wx-flake f1" cx="10" cy="22" r="1.3"/><circle class="wx-flake f2" cx="16" cy="24" r="1.3"/><circle class="wx-flake f3" cx="22" cy="21.5" r="1.3"/></g></svg></span>`;
    }
    if (key === 'storm') {
      return `<span class="${cls}" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-cloud"><ellipse cx="16" cy="12" rx="8.4" ry="5"/><ellipse cx="11" cy="13.4" rx="5.2" ry="3.5"/></g><polygon class="wx-bolt" points="15,17 11,24 16,24 13,31 22,21 17,21 20,17"/></svg></span>`;
    }
    return `<span class="${cls} wx-ani-overcast" aria-hidden="true"><svg viewBox="0 0 32 32"><g class="wx-cloud"><ellipse cx="16" cy="16" rx="8" ry="5"/></g></svg></span>`;
  }

  function glyphHtml(icon, sizeClass = '') {
    return animatedIconHtml(icon.key, sizeClass);
  }

  function tempBand(tempC) {
    const t = Number(tempC);
    if (!Number.isFinite(t)) return 'cool';
    if (t <= 4) return 'ice';
    if (t <= 13) return 'cool';
    if (t <= 22) return 'warm';
    return 'hot';
  }

  function windCompass(degrees) {
    const d = Number(degrees);
    if (!Number.isFinite(d)) return '--';
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const idx = Math.round((((d % 360) + 360) % 360) / 45) % 8;
    return dirs[idx];
  }

  function fmtTemp(value) {
    return Number.isFinite(Number(value)) ? `${Math.round(Number(value))}°` : '--°';
  }

  function fmtPct(value) {
    return Number.isFinite(Number(value)) ? `${Math.round(Number(value))}%` : '--%';
  }

  function dayName(isoDate) {
    if (!isoDate) return '—';
    const d = new Date(`${isoDate}T12:00:00`);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleDateString(undefined, { weekday: 'short' });
  }

  function localTimeLabel(timezone) {
    try {
      return new Date().toLocaleTimeString(undefined, {
        timeZone: timezone || undefined,
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
    }
  }

  function iconGeometry(anchor) {
    const side = String(anchor || 'center').toLowerCase();
    switch (side) {
      case 'left':
        return { iconSize: [BADGE_W, BADGE_H], iconAnchor: [BADGE_W + 10, BADGE_H / 2] };
      case 'right':
        return { iconSize: [BADGE_W, BADGE_H], iconAnchor: [-10, BADGE_H / 2] };
      case 'top':
        return { iconSize: [BADGE_W, BADGE_H], iconAnchor: [BADGE_W / 2, BADGE_H + 12] };
      case 'bottom':
        return { iconSize: [BADGE_W, BADGE_H], iconAnchor: [BADGE_W / 2, -10] };
      default:
        return { iconSize: [BADGE_W, BADGE_H], iconAnchor: [BADGE_W / 2, BADGE_H / 2] };
    }
  }

  function formatClock(date = new Date()) {
    return date.toLocaleString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function updateClock() {
    const el = clockEl();
    if (el) el.textContent = formatClock();
    if (spotlightCityId) {
      const city = activeCities.find((c) => c.id === spotlightCityId);
      if (city) {
        const timeEl = document.getElementById('wx-spotlight-local-time');
        if (timeEl) timeEl.textContent = localTimeLabel(city.timezone);
      }
    }
  }

  async function fetchRegionWeather(region) {
    const cached = weatherCache.get(region.id);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.cities;
    }

    const lats = region.cities.map((c) => c.lat).join(',');
    const lons = region.cities.map((c) => c.lon).join(',');
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lats)}` +
      `&longitude=${encodeURIComponent(lons)}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=auto` +
      `&forecast_days=4`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(`Weather fetch failed (${res.status})`);
    const payload = await res.json();
    const rows = Array.isArray(payload) ? payload : [payload];

    const cities = region.cities.map((city, index) => {
      const row = rows[index] || {};
      const current = row.current || {};
      const daily = row.daily || {};
      const times = Array.isArray(daily.time) ? daily.time : [];
      const codes = Array.isArray(daily.weather_code) ? daily.weather_code : [];
      const highs = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max : [];
      const lows = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min : [];
      const rain = Array.isArray(daily.precipitation_probability_max)
        ? daily.precipitation_probability_max
        : [];

      const forecast = [];
      for (let i = 1; i <= 3; i += 1) {
        if (!times[i]) continue;
        forecast.push({
          date: times[i],
          weatherCode: codes[i],
          high: highs[i],
          low: lows[i],
        });
      }

      return {
        ...city,
        timezone: row.timezone || null,
        temperature: current.temperature_2m,
        feelsLike: current.apparent_temperature,
        humidity: current.relative_humidity_2m,
        weatherCode: current.weather_code,
        windSpeed: current.wind_speed_10m,
        windDirection: current.wind_direction_10m,
        high: highs[0] ?? null,
        low: lows[0] ?? null,
        rainChance: rain[0] ?? null,
        forecast,
      };
    });

    weatherCache.set(region.id, { at: Date.now(), cities });
    return cities;
  }

  function badgeHtml(city) {
    const icon = wmoIcon(city.weatherCode);
    const band = tempBand(city.temperature);
    const temp = fmtTemp(city.temperature);
    return `
      <button class="wx-badge wx-band-${band}" type="button" data-city-id="${escapeAttr(city.id)}" tabindex="0" aria-label="${escapeAttr(city.name)} ${escapeAttr(temp)} ${escapeAttr(icon.label)}" title="${escapeAttr(city.name)} · ${escapeAttr(icon.label)}">
        <span class="wx-badge-name">${escapeHtml(String(city.name || ''))}</span>
        <span class="wx-badge-row">
          ${glyphHtml(icon)}
          <span class="wx-badge-temp">${escapeHtml(temp)}</span>
        </span>
      </button>`;
  }

  function escapeHtml(value) {
    return String(value || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/'/g, '&#39;');
  }

  function renderRegionPills() {
    const host = regionPills();
    if (!host) return;
    host.innerHTML = regions()
      .map(
        (region) => `
        <button
          class="wx-region-pill${region.id === activeRegionId ? ' is-active' : ''}"
          type="button"
          data-region-id="${escapeAttr(region.id)}"
          tabindex="0"
        >${escapeHtml(region.label)}</button>`,
      )
      .join('');

    host.querySelectorAll('[data-region-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        void selectRegion(btn.getAttribute('data-region-id'));
      });
    });
  }

  function syncRadarToggle() {
    const btn = radarToggle();
    if (!btn) return;
    btn.textContent = radarEnabled ? 'Radar: ON' : 'Radar: OFF';
    btn.setAttribute('aria-pressed', radarEnabled ? 'true' : 'false');
    btn.classList.toggle('is-on', radarEnabled);
  }

  function syncMusicToggle() {
    const btn = musicToggle();
    if (!btn) return;
    btn.textContent = musicEnabled ? 'Music: ON' : 'Music: OFF';
    btn.setAttribute('aria-pressed', musicEnabled ? 'true' : 'false');
    btn.classList.toggle('is-on', musicEnabled);
  }

  const MUSIC_CHORDS = [
    [130.81, 196.0, 261.63, 329.63], // C
    [146.83, 220.0, 293.66, 349.23], // D-
    [164.81, 196.0, 246.94, 329.63], // Em
    [174.61, 220.0, 261.63, 349.23], // F
    [196.0, 246.94, 293.66, 392.0], // G
    [220.0, 261.63, 329.63, 440.0], // Am
  ];
  const MUSIC_MELODY = [261.63, 293.66, 329.63, 349.23, 392.0, 440.0, 523.25, 392.0, 329.63, 293.66];

  function scheduleMusic(fn, ms) {
    const id = window.setTimeout(fn, ms);
    musicTimers.push(id);
    return id;
  }

  function clearMusicTimers() {
    musicTimers.forEach((id) => window.clearTimeout(id));
    musicTimers = [];
  }

  function ensureMusicGraph() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!musicCtx) musicCtx = new Ctor();
    if (musicMaster) return musicCtx;

    const filter = musicCtx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 1100;
    filter.Q.value = 0.7;

    const delay = musicCtx.createDelay(1.2);
    delay.delayTime.value = 0.48;
    const feedback = musicCtx.createGain();
    feedback.gain.value = 0.32;
    const wet = musicCtx.createGain();
    wet.gain.value = 0.28;

    musicMaster = musicCtx.createGain();
    musicMaster.gain.value = 0;

    filter.connect(delay);
    delay.connect(feedback);
    feedback.connect(delay);
    delay.connect(wet);
    filter.connect(musicMaster);
    wet.connect(musicMaster);
    musicMaster.connect(musicCtx.destination);

    musicCtx._wxFilter = filter;
    return musicCtx;
  }

  function voiceAt(freq, type, gain, attack, hold) {
    if (!musicCtx || !musicCtx._wxFilter) return;
    const now = musicCtx.currentTime;
    const osc = musicCtx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    const g = musicCtx.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(Math.max(0.001, gain), now + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, now + attack + hold);
    osc.connect(g);
    g.connect(musicCtx._wxFilter);
    osc.start(now);
    osc.stop(now + attack + hold + 0.05);
  }

  function startChordCycle(index) {
    if (!musicRunning || !musicCtx) return;
    const chord = MUSIC_CHORDS[index % MUSIC_CHORDS.length];
    musicDrones.forEach((osc) => {
      try {
        osc.stop();
      } catch {
        /* already stopped */
      }
    });
    musicDrones = [];
    const now = musicCtx.currentTime;
    chord.forEach((freq, i) => {
      const osc = musicCtx.createOscillator();
      osc.type = i === 0 ? 'sine' : i === 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq * (i === 3 ? 0.5 : 1), now);
      const g = musicCtx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.exponentialRampToValueAtTime(0.035 + i * 0.008, now + 2.4);
      osc.connect(g);
      g.connect(musicCtx._wxFilter);
      osc.start(now);
      musicDrones.push(osc);
    });
    const filter = musicCtx._wxFilter;
    filter.frequency.cancelScheduledValues(now);
    filter.frequency.setValueAtTime(filter.frequency.value, now);
    filter.frequency.linearRampToValueAtTime(700 + (index % 3) * 280, now + 10);

    scheduleMusic(() => startChordCycle(index + 1), 14000);
  }

  function startMelodyLoop(step) {
    if (!musicRunning || !musicCtx) return;
    const freq = MUSIC_MELODY[step % MUSIC_MELODY.length];
    const skip = Math.random() < 0.18;
    if (!skip) {
      voiceAt(freq, 'sine', 0.045, 0.9, 3.6 + Math.random() * 2);
      if (Math.random() < 0.4) {
        voiceAt(freq * 1.5, 'triangle', 0.018, 1.2, 2.8);
      }
    }
    const wait = 2800 + Math.random() * 3200;
    scheduleMusic(() => startMelodyLoop(step + 1), wait);
  }

  function startWeatherMusic() {
    if (!musicEnabled) return;
    const ctx = ensureMusicGraph();
    if (!ctx || !musicMaster) return;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    if (musicRunning) return;
    musicRunning = true;
    const now = ctx.currentTime;
    musicMaster.gain.cancelScheduledValues(now);
    musicMaster.gain.setValueAtTime(musicMaster.gain.value || 0.0001, now);
    musicMaster.gain.linearRampToValueAtTime(MUSIC_VOLUME, now + 1.2);
    startChordCycle(0);
    startMelodyLoop(0);
  }

  function stopWeatherMusic() {
    musicRunning = false;
    clearMusicTimers();
    musicDrones.forEach((osc) => {
      try {
        osc.stop();
      } catch {
        /* ignore */
      }
    });
    musicDrones = [];
    if (musicCtx && musicMaster) {
      const now = musicCtx.currentTime;
      musicMaster.gain.cancelScheduledValues(now);
      musicMaster.gain.setValueAtTime(musicMaster.gain.value, now);
      musicMaster.gain.linearRampToValueAtTime(0.0001, now + 0.5);
    }
  }

  function setMusicEnabled(on) {
    musicEnabled = Boolean(on);
    try {
      localStorage.setItem(MUSIC_PREF_KEY, musicEnabled ? 'true' : 'false');
    } catch {
      /* ignore */
    }
    syncMusicToggle();
    if (musicEnabled && isOpen()) startWeatherMusic();
    else stopWeatherMusic();
  }

  function stopRadarLoop() {
    if (radarTimer) {
      window.clearInterval(radarTimer);
      radarTimer = null;
    }
  }

  function clearRadarLayers() {
    stopRadarLoop();
    radarLayers.forEach((layer) => {
      try {
        map?.removeLayer(layer);
      } catch {
        /* ignore */
      }
    });
    radarLayers = [];
    radarIndex = 0;
  }

  function showRadarFrame(index) {
    if (!radarLayers.length) return;
    radarLayers.forEach((layer, i) => {
      const el = layer.getContainer?.();
      if (el) el.style.opacity = i === index ? String(RADAR_OPACITY) : '0';
    });
  }

  function startRadarLoop() {
    stopRadarLoop();
    if (!radarEnabled || radarLayers.length < 2) {
      if (radarEnabled && radarLayers.length === 1) showRadarFrame(0);
      return;
    }
    showRadarFrame(radarIndex);
    radarTimer = window.setInterval(() => {
      radarIndex = (radarIndex + 1) % radarLayers.length;
      showRadarFrame(radarIndex);
    }, RADAR_FRAME_MS);
  }

  async function loadRadar() {
    if (!map || radarBusy) return;
    radarBusy = true;
    try {
      const res = await fetch(RAINVIEWER_MAPS);
      if (!res.ok) throw new Error('radar catalog failed');
      const data = await res.json();
      radarHost = String(data.host || '').replace(/\/$/, '');
      const past = Array.isArray(data.radar?.past) ? data.radar.past : [];
      radarFrames = past.slice(-12);
      rebuildRadarLayers();
    } catch {
      radarFrames = [];
      clearRadarLayers();
    } finally {
      radarBusy = false;
    }
  }

  function rebuildRadarLayers() {
    if (!map) return;
    clearRadarLayers();
    if (!radarEnabled || !radarHost || !radarFrames.length) return;

    radarLayers = radarFrames.map((frame) => {
      const path = String(frame.path || '').replace(/\/$/, '');
      const layer = L.tileLayer(`${radarHost}${path}/256/{z}/{x}/{y}/2/1_1.png`, {
        pane: 'wxRadar',
        opacity: 0,
        maxZoom: 8,
        minZoom: 2,
        tileSize: 256,
      });
      layer.addTo(map);
      return layer;
    });
    startRadarLoop();
  }

  function setRadarEnabled(on) {
    radarEnabled = Boolean(on);
    syncRadarToggle();
    if (radarEnabled) {
      if (radarLayers.length) startRadarLoop();
      else void loadRadar();
    } else {
      clearRadarLayers();
    }
  }

  function setBadgeSpotlight(cityId) {
    document.querySelectorAll('.wx-badge.is-spotlight').forEach((el) => {
      el.classList.remove('is-spotlight');
    });
    if (!cityId) return;
    const id = String(cityId);
    document.querySelectorAll('.wx-badge[data-city-id]').forEach((btn) => {
      if (btn.getAttribute('data-city-id') === id) btn.classList.add('is-spotlight');
    });
  }

  function cityFromEventTarget(target) {
    const badge = target?.closest?.('.wx-badge[data-city-id]');
    if (!badge) return null;
    const id = badge.getAttribute('data-city-id');
    return activeCities.find((c) => c.id === id) || null;
  }

  function renderSpotlight(city) {
    const el = detailEl();
    if (!el || !city) return;

    spotlightCityId = city.id;
    setBadgeSpotlight(city.id);
    el.removeAttribute('hidden');
    el.classList.add('is-visible');

    const icon = wmoIcon(city.weatherCode);
    const band = tempBand(city.temperature);
    const temp = fmtTemp(city.temperature);
    const feels = fmtTemp(city.feelsLike);
    const high = fmtTemp(city.high);
    const low = fmtTemp(city.low);
    const windSpeed = Number.isFinite(Number(city.windSpeed))
      ? `${Math.round(Number(city.windSpeed))} km/h`
      : '--';
    const windDir = windCompass(city.windDirection);
    const humidity = fmtPct(city.humidity);
    const rain = fmtPct(city.rainChance);
    const localTime = localTimeLabel(city.timezone);

    const forecastHtml = (Array.isArray(city.forecast) ? city.forecast : [])
      .map((day) => {
        const dayIcon = wmoIcon(day.weatherCode);
        return `
          <div class="wx-forecast-day">
            <span class="wx-forecast-name">${escapeHtml(dayName(day.date))}</span>
            <span class="wx-forecast-glyph">${glyphHtml(dayIcon, 'wx-ani-sm')}</span>
            <span class="wx-forecast-temps">${escapeHtml(fmtTemp(day.high))}<span class="wx-forecast-low">/${escapeHtml(fmtTemp(day.low))}</span></span>
          </div>`;
      })
      .join('');

    el.innerHTML = `
      <div class="wx-detail-card wx-band-${band}" role="status" aria-live="polite">
        <div class="wx-detail-kicker">CITY SPOTLIGHT</div>
        <div class="wx-detail-head">
          <strong>${escapeHtml(String(city.name).toUpperCase())}</strong>
          <span id="wx-spotlight-local-time" class="wx-detail-local">${escapeHtml(localTime)}</span>
        </div>
        <div class="wx-detail-temp-row">
          <span class="wx-detail-glyph">${glyphHtml(icon, 'wx-ani-lg')}</span>
          <span class="wx-detail-temp">${escapeHtml(temp)}</span>
          <span class="wx-detail-cond">${escapeHtml(icon.label)}</span>
        </div>
        <div class="wx-detail-stats">
          <span>Feels ${escapeHtml(feels)}</span>
          <span>High ${escapeHtml(high)}</span>
          <span>Low ${escapeHtml(low)}</span>
          <span>Wind ${escapeHtml(windSpeed)} ${escapeHtml(windDir)}</span>
          <span>Humidity ${escapeHtml(humidity)}</span>
          <span>Rain ${escapeHtml(rain)}</span>
        </div>
        ${
          forecastHtml
            ? `<div class="wx-forecast-row" aria-label="Three day forecast">${forecastHtml}</div>`
            : ''
        }
      </div>`;
  }

  function hideSpotlight() {
    const el = detailEl();
    if (!el) return;
    el.classList.remove('is-visible');
    el.setAttribute('hidden', '');
    el.innerHTML = '';
    spotlightCityId = null;
    setBadgeSpotlight(null);
  }

  function clearMarkers() {
    if (markerLayer) {
      markerLayer.clearLayers();
    }
    activeCities = [];
  }

  function bindBadgeInteractions() {
    const mapNode = mapEl();
    if (!mapNode || mapNode.dataset.wxBound === '1') return;
    mapNode.dataset.wxBound = '1';
    const activateFromEvent = (event) => {
      const city = cityFromEventTarget(event.target);
      if (!city) return;
      event.preventDefault();
      event.stopPropagation();
      renderSpotlight(city);
    };
    mapNode.addEventListener('click', activateFromEvent, true);
    mapNode.addEventListener('mouseover', activateFromEvent, true);
    mapNode.addEventListener('focusin', activateFromEvent, true);
  }

  function placeMarkers(cities) {
    if (!map || !markerLayer) return;
    clearMarkers();
    activeCities = cities;

    for (const city of cities) {
      const geom = iconGeometry(city.anchor);
      const icon = L.divIcon({
        className: `wx-marker-wrap wx-anchor-${String(city.anchor || 'center').toLowerCase()}`,
        html: badgeHtml(city),
        iconSize: geom.iconSize,
        iconAnchor: geom.iconAnchor,
      });
      const marker = L.marker([city.lat, city.lon], {
        icon,
        interactive: true,
        keyboard: true,
        title: city.name,
        zIndexOffset: 800,
      });
      marker.on('click', () => renderSpotlight(city));
      marker.on('mouseover', () => renderSpotlight(city));
      markerLayer.addLayer(marker);
    }

    bindBadgeInteractions();
    if (cities[0]) renderSpotlight(cities[0]);

    updateTicker(cities);
  }

  function updateTicker(cities) {
    const el = tickerEl();
    if (!el) return;
    const bits = cities
      .slice()
      .sort((a, b) => Number(b.temperature) - Number(a.temperature))
      .slice(0, 6)
      .map((city) => {
        const icon = wmoIcon(city.weatherCode);
        return `${String(city.name).toUpperCase()} ${fmtTemp(city.temperature)} ${icon.label}`;
      });
    el.textContent = bits.length
      ? `LIVE · ${bits.join('   ·   ')}`
      : 'LIVE · Waiting for regional weather…';
  }

  function ensureMap() {
    if (map || typeof L === 'undefined') return map;
    const el = mapEl();
    if (!el) return null;

    map = L.map(el, {
      zoomControl: false,
      attributionControl: true,
      zoomSnap: 0.25,
      zoomDelta: 0.25,
      dragging: false,
      scrollWheelZoom: false,
      doubleClickZoom: false,
      boxZoom: false,
      keyboard: false,
      touchZoom: false,
      tap: false,
    });

    map.attributionControl.setPosition('bottomright');

    radarPane = map.createPane('wxRadar');
    radarPane.style.zIndex = '450';
    radarPane.style.pointerEvents = 'none';

    L.tileLayer(TILE_URL, {
      attribution: TILE_ATTR,
      maxZoom: 8,
      minZoom: 2,
    }).addTo(map);

    markerLayer = L.layerGroup().addTo(map);
    return map;
  }

  async function selectRegion(regionId) {
    const region = findRegion(regionId);
    if (!region) return;
    activeRegionId = region.id;
    renderRegionPills();
    const label = regionLabel();
    if (label) label.textContent = region.label.toUpperCase();

    ensureMap();
    if (!map) {
      if (tickerEl()) tickerEl().textContent = 'Map library failed to load.';
      return;
    }

    map.setView(region.center, region.zoom, { animate: false });
    if (tickerEl()) tickerEl().textContent = `LIVE · Loading ${region.label}…`;

    try {
      const cities = await fetchRegionWeather(region);
      if (activeRegionId !== region.id) return;
      placeMarkers(cities);
      window.setTimeout(() => map.invalidateSize(), 40);
      if (radarEnabled && !radarLayers.length) void loadRadar();
    } catch (error) {
      if (tickerEl()) {
        tickerEl().textContent =
          error instanceof Error ? `LIVE · ${error.message}` : 'LIVE · Weather unavailable';
      }
    }
  }

  function isOpen() {
    const el = shell();
    return Boolean(el && !el.classList.contains('hidden'));
  }

  async function openWeatherMap(regionId) {
    const el = shell();
    if (!el) return;
    lastFocus = document.activeElement;
    el.classList.remove('hidden');
    el.setAttribute('aria-hidden', 'false');
    updateClock();
    syncRadarToggle();
    syncMusicToggle();
    startWeatherMusic();
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = window.setInterval(updateClock, 30_000);

    await loadEnabledRegions();
    const list = regions();
    if (!list.length) {
      renderRegionPills();
      const label = regionLabel();
      if (label) label.textContent = 'NO MAPS';
      if (tickerEl()) {
        tickerEl().textContent =
          'LIVE · No maps enabled — choose regions in Admin → Settings → Live Weather maps';
      }
      return;
    }

    const preferred =
      (regionId && findRegion(regionId)?.id) ||
      (findRegion(activeRegionId)?.id) ||
      list[0].id;
    await selectRegion(preferred);
    window.setTimeout(() => {
      regionPills()?.querySelector('.wx-region-pill.is-active')?.focus();
    }, 80);
  }

  function closeWeatherMap({ force = false } = {}) {
    void force;
    const el = shell();
    if (!el) return;
    el.classList.add('hidden');
    el.setAttribute('aria-hidden', 'true');
    hideSpotlight();
    stopRadarLoop();
    stopWeatherMusic();
    if (clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try {
        lastFocus.focus({ preventScroll: true });
      } catch {
        lastFocus.focus();
      }
    }
  }

  function bindChrome() {
    document.getElementById('weather-back-movies')?.addEventListener('click', () =>
      closeWeatherMap({ force: true }),
    );
    radarToggle()?.addEventListener('click', () => {
      setRadarEnabled(!radarEnabled);
    });
    musicToggle()?.addEventListener('click', () => {
      setMusicEnabled(!musicEnabled);
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindChrome);
  } else {
    bindChrome();
  }

  window.openPicSeeWeather = openWeatherMap;
  window.closePicSeeWeather = closeWeatherMap;
  window.isPicSeeWeatherOpen = isOpen;
})();
