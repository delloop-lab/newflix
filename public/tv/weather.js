/**
 * PicSee Weather — full-screen broadcast-style regional weather map.
 * Depends on Leaflet (global L) and window.WEATHER_REGIONS.
 */
(function () {
  const CACHE_TTL_MS = 15 * 60 * 1000;
  const TILE_URL =
    'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
  const TILE_ATTR = 'Tiles &copy; Esri — Source: Esri, Maxar, Earthstar Geographics';
  const RAINVIEWER_MAPS = 'https://api.rainviewer.com/public/weather-maps.json';
  const RADAR_OPACITY = 0.32;
  const RADAR_FRAME_MS = 600;
  const RADAR_FRAME_COUNT = 8;
  const RADAR_CATALOG_TTL_MS = 5 * 60 * 1000;
  const RADAR_LAYER_TIMEOUT_MS = 4000;

  const BADGE_W = 118;
  const BADGE_H = 34;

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
  let radarFetchedAt = 0;
  let radarGeneration = 0;

  let activeRegionId = 'local-area';
  let activeRegionLabel = 'Local Area';
  let spotlightCityId = null;
  let lastFocus = null;

  const shell = () => document.getElementById('weather-shell');
  const mapEl = () => document.getElementById('weather-map');
  const regionMenu = () => document.getElementById('weather-region-menu');
  const regionTrigger = () => document.getElementById('weather-region-trigger');
  const regionLabel = () => document.getElementById('weather-region-label');
  const statusEl = () => document.getElementById('weather-status');
  const heroEl = () => document.getElementById('weather-hero');
  const radarToggle = () => document.getElementById('weather-radar-toggle');
  const musicToggle = () => document.getElementById('weather-music-toggle');
  const forecastDrawer = () => document.getElementById('weather-forecast-drawer');
  const forecastBody = () => document.getElementById('weather-forecast-body');
  const searchPanel = () => document.getElementById('weather-search-panel');
  const searchInput = () => document.getElementById('weather-search-input');
  const searchResults = () => document.getElementById('weather-search-results');

  const MUSIC_PREF_KEY = 'picsee.weatherMusic';
  const HOME_CITY_KEY = 'picsee.weatherHomeCity';
  const MUSIC_VOLUME = 0.22;
  const LOCAL_RADIUS_KM = 110;
  const LOCAL_MIN_SEP_KM = 25;
  const LOCAL_NEARBY_COUNT = 7;
  let musicEnabled = localStorage.getItem(MUSIC_PREF_KEY) !== 'false';
  /** @type {AudioContext | null} */
  let musicCtx = null;
  let musicMaster = null;
  let musicRunning = false;
  /** @type {number[]} */
  let musicTimers = [];
  /** @type {OscillatorNode[]} */
  let musicDrones = [];
  /** @type {{ name: string, lat: number, lon: number, country?: string, admin1?: string } | null} */
  let configHomeCity = null;
  /** @type {{ key: string, region: Record<string, unknown> } | null} */
  let localAreaResolved = null;

  /** Dense pool for Local Area nearby badges (catalog cities are merged in at runtime). */
  const LOCAL_CITY_POOL = [
    ['Birmingham', 52.48, -1.9], ['Leeds', 53.8, -1.55], ['Liverpool', 53.41, -2.99],
    ['Bristol', 51.45, -2.59], ['Newcastle', 54.98, -1.61], ['Southampton', 50.91, -1.4],
    ['Norwich', 52.63, 1.3], ['Plymouth', 50.38, -4.14], ['Nottingham', 52.95, -1.15],
    ['Sheffield', 53.38, -1.47], ['Galway', 53.27, -9.05], ['Limerick', 52.66, -8.63],
    ['Aberdeen', 57.15, -2.11], ['Inverness', 57.48, -4.23], ['Swansea', 51.62, -3.94],
    ['Porto', 41.15, -8.61], ['Barcelona', 41.39, 2.17], ['Lyon', 45.76, 4.84],
    ['Marseille', 43.3, 5.37], ['Brussels', 50.85, 4.35], ['Zurich', 47.38, 8.54],
    ['Milan', 45.46, 9.19], ['Munich', 48.14, 11.58], ['Hamburg', 53.55, 9.99],
    ['Prague', 50.08, 14.44], ['Warsaw', 52.23, 21.01], ['Budapest', 47.5, 19.04],
    ['Copenhagen', 55.68, 12.57], ['Oslo', 59.91, 10.75], ['Helsinki', 60.17, 24.94],
    ['Dublin', 53.35, -6.26], ['London', 51.51, -0.13], ['Paris', 48.86, 2.35],
    ['Madrid', 40.42, -3.7], ['Lisbon', 38.72, -9.14], ['Rome', 41.9, 12.5],
    ['Athens', 37.98, 23.73], ['Istanbul', 41.01, 28.98], ['Ankara', 39.93, 32.86],
    ['Valencia', 39.47, -0.38], ['Seville', 37.39, -5.99], ['Nice', 43.71, 7.26],
    ['Geneva', 46.2, 6.14], ['Frankfurt', 50.11, 8.68], ['Cologne', 50.94, 6.96],
    ['Rotterdam', 51.92, 4.48], ['Antwerp', 51.22, 4.4], ['Gdansk', 54.35, 18.65],
    ['Krakow', 50.06, 19.94], ['Belgrade', 44.79, 20.45], ['Zagreb', 45.81, 15.98],
    ['Sofia', 42.7, 23.32], ['Bucharest', 44.43, 26.1], ['Kyiv', 50.45, 30.52],
    ['Boston', 42.36, -71.06], ['Philadelphia', 39.95, -75.17], ['Washington', 38.91, -77.04],
    ['Atlanta', 33.75, -84.39], ['Detroit', 42.33, -83.05], ['Minneapolis', 44.98, -93.27],
    ['St Louis', 38.63, -90.2], ['Kansas City', 39.1, -94.58], ['Houston', 29.76, -95.37],
    ['San Antonio', 29.42, -98.49], ['Austin', 30.27, -97.74], ['San Diego', 32.72, -117.16],
    ['San Francisco', 37.77, -122.42], ['Portland', 45.52, -122.68], ['Salt Lake City', 40.76, -111.89],
    ['Las Vegas', 36.17, -115.14], ['Albuquerque', 35.08, -106.65], ['Oklahoma City', 35.47, -97.52],
    ['New Orleans', 29.95, -90.07], ['Tampa', 27.95, -82.46], ['Orlando', 28.54, -81.38],
    ['Charlotte', 35.23, -80.84], ['Nashville', 36.16, -86.78], ['Indianapolis', 39.77, -86.16],
    ['Columbus', 39.96, -82.999], ['Cleveland', 41.5, -81.69], ['Pittsburgh', 40.44, -79.99],
    ['Montreal', 45.5, -73.57], ['Ottawa', 45.42, -75.7], ['Calgary', 51.05, -114.07],
    ['Edmonton', 53.55, -113.49], ['Winnipeg', 49.9, -97.14], ['Quebec City', 46.81, -71.21],
    ['Guadalajara', 20.67, -103.35], ['Monterrey', 25.69, -100.32], ['Tijuana', 32.51, -117.04],
    ['Cancun', 21.16, -86.85], ['Havana', 23.11, -82.37], ['San Juan', 18.47, -66.11],
    ['Caracas', 10.48, -66.9], ['Quito', 0.18, -78.47], ['Medellin', 6.25, -75.56],
    ['Cali', 3.45, -76.53], ['Guayaquil', -2.17, -79.92], ['Asuncion', -25.26, -57.58],
    ['Montevideo', -34.9, -56.16], ['Cordoba', -31.42, -64.18], ['Rosario', -32.95, -60.65],
    ['Recife', -8.05, -34.88], ['Salvador', -12.97, -38.5], ['Fortaleza', -3.72, -38.54],
    ['Belo Horizonte', -19.92, -43.94], ['Curitiba', -25.43, -49.27], ['Porto Alegre', -30.03, -51.23],
    ['Alexandria', 31.2, 29.92], ['Luxor', 25.69, 32.64], ['Khartoum', 15.5, 32.56],
    ['Addis Ababa', 9.03, 38.74], ['Dar es Salaam', -6.79, 39.21], ['Kampala', 0.35, 32.58],
    ['Accra', 5.56, -0.19], ['Abidjan', 5.36, -4.01], ['Algiers', 36.75, 3.06],
    ['Tunis', 36.81, 10.18], ['Tripoli', 32.89, 13.19], ['Rabat', 34.02, -6.84],
    ['Marrakech', 31.63, -8.0], ['Pretoria', -25.75, 28.19], ['Durban', -29.86, 31.03],
    ['Port Elizabeth', -33.96, 25.6], ['Maputo', -25.97, 32.57], ['Harare', -17.83, 31.05],
    ['Luanda', -8.84, 13.23], ['Windhoek', -22.56, 17.08], ['Gaborone', -24.63, 25.91],
    ['Jeddah', 21.49, 39.19], ['Dammam', 26.42, 50.09], ['Kuwait City', 29.38, 47.98],
    ['Doha', 25.29, 51.53], ['Abu Dhabi', 24.45, 54.38], ['Manama', 26.23, 50.59],
    ['Sanaa', 15.37, 44.19], ['Jerusalem', 31.77, 35.21], ['Damascus', 33.51, 36.29],
    ['Aleppo', 36.2, 37.16], ['Erbil', 36.19, 44.01], ['Basra', 30.51, 47.78],
    ['Isfahan', 32.65, 51.67], ['Shiraz', 29.59, 52.58], ['Mashhad', 36.26, 59.62],
    ['Karachi', 24.86, 67.01], ['Lahore', 31.55, 74.34], ['Islamabad', 33.68, 73.05],
    ['Dhaka', 23.81, 90.41], ['Colombo', 6.93, 79.85], ['Kathmandu', 27.72, 85.32],
    ['Kolkata', 22.57, 88.36], ['Chennai', 13.08, 80.27], ['Bengaluru', 12.97, 77.59],
    ['Hyderabad', 17.39, 78.49], ['Pune', 18.52, 73.86], ['Ahmedabad', 23.02, 72.57],
    ['Jaipur', 26.91, 75.79], ['Kochi', 9.93, 76.27], ['Yangon', 16.87, 96.2],
    ['Hanoi', 21.03, 105.85], ['Ho Chi Minh City', 10.82, 106.63], ['Phnom Penh', 11.56, 104.93],
    ['Jakarta', -6.21, 106.85], ['Kuala Lumpur', 3.14, 101.69], ['Manila', 14.6, 120.98],
    ['Cebu', 10.32, 123.89], ['Makassar', -5.15, 119.43], ['Surabaya', -7.26, 112.75],
    ['Guangzhou', 23.13, 113.26], ['Shenzhen', 22.54, 114.06], ['Chengdu', 30.57, 104.07],
    ['Chongqing', 29.56, 106.55], ['Wuhan', 30.59, 114.31], ['Xi\'an', 34.34, 108.94],
    ['Nanjing', 32.06, 118.8], ['Hangzhou', 30.27, 120.16], ['Tianjin', 39.13, 117.2],
    ['Busan', 35.18, 129.08], ['Osaka', 34.69, 135.5], ['Nagoya', 35.18, 136.91],
    ['Sapporo', 43.06, 141.35], ['Fukuoka', 33.59, 130.4], ['Kyoto', 35.01, 135.77],
    ['Hobart', -42.88, 147.33], ['Canberra', -35.28, 149.13], ['Darwin', -12.46, 130.84],
    ['Cairns', -16.92, 145.78], ['Gold Coast', -28.02, 153.4], ['Newcastle AU', -32.93, 151.78],
    ['Geelong', -38.15, 144.36], ['Wollongong', -34.43, 150.89], ['Townsville', -19.26, 146.82],
    ['Hamilton NZ', -37.79, 175.28], ['Dunedin', -45.88, 170.5], ['Tauranga', -37.69, 176.17],
    ['Faro', 37.02, -7.93], ['Malaga', 36.72, -4.42], ['Palermo', 38.12, 13.36],
    ['Dubrovnik', 42.65, 18.09], ['Antalya', 36.9, 30.71], ['Beirut', 33.89, 35.5],
    ['Amman', 31.95, 35.93], ['Tel Aviv', 32.09, 34.78], ['Baghdad', 33.31, 44.37],
    ['Tehran', 35.69, 51.39], ['Riyadh', 24.71, 46.68], ['Dubai', 25.2, 55.27],
    ['Muscat', 23.59, 58.41], ['Casablanca', 33.57, -7.59], ['Cairo', 30.04, 31.24],
    ['Dakar', 14.72, -17.47], ['Lagos', 6.52, 3.38], ['Nairobi', -1.29, 36.82],
    ['Kinshasa', -4.44, 15.27], ['Johannesburg', -26.2, 28.05], ['Cape Town', -33.92, 18.42],
    ['Mumbai', 19.08, 72.88], ['New Delhi', 28.61, 77.21], ['Bangkok', 13.76, 100.5],
    ['Singapore', 1.35, 103.82], ['Hong Kong', 22.32, 114.17], ['Taipei', 25.03, 121.57],
    ['Shanghai', 31.23, 121.47], ['Beijing', 39.9, 116.41], ['Seoul', 37.57, 126.98],
    ['Tokyo', 35.68, 139.65], ['Perth', -31.95, 115.86], ['Adelaide', -34.93, 138.6],
    ['Melbourne', -37.81, 144.96], ['Sydney', -33.87, 151.21], ['Brisbane', -27.47, 153.03],
    ['Auckland', -36.85, 174.76], ['Wellington', -41.29, 174.78], ['Christchurch', -43.53, 172.64],
    ['Vancouver', 49.28, -123.12], ['Seattle', 47.61, -122.33], ['Los Angeles', 34.05, -118.24],
    ['Phoenix', 33.45, -112.07], ['Denver', 39.74, -104.99], ['Dallas', 32.78, -96.8],
    ['Chicago', 41.88, -87.63], ['Toronto', 43.65, -79.38], ['New York', 40.71, -74.01],
    ['Miami', 25.76, -80.19], ['Mexico City', 19.43, -99.13], ['Bogota', 4.71, -74.07],
    ['Lima', -12.05, -77.04], ['La Paz', -16.5, -68.15], ['Santiago', -33.45, -70.67],
    ['Buenos Aires', -34.6, -58.38], ['Sao Paulo', -23.55, -46.63], ['Rio de Janeiro', -22.91, -43.17],
    ['Brasilia', -15.79, -47.88], ['Manchester', 53.48, -2.24], ['Edinburgh', 55.95, -3.19],
    ['Glasgow', 55.86, -4.25], ['Belfast', 54.6, -5.93], ['Cardiff', 51.48, -3.18],
    ['Cork', 51.9, -8.47], ['Amsterdam', 52.37, 4.9], ['Berlin', 52.52, 13.41],
    ['Vienna', 48.21, 16.37], ['Stockholm', 59.33, 18.07],
  ];

  function regions() {
    return Array.isArray(window.WEATHER_REGIONS) ? window.WEATHER_REGIONS : [];
  }

  function findRegion(id) {
    return regions().find((r) => r.id === id) || regions()[0] || null;
  }

  function readHomeCityLocal() {
    try {
      const raw = localStorage.getItem(HOME_CITY_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      const name = String(parsed?.name || '').trim();
      const lat = Number(parsed?.lat);
      const lon = Number(parsed?.lon);
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
      return {
        name,
        lat,
        lon,
        country: parsed.country ? String(parsed.country) : undefined,
        admin1: parsed.admin1 ? String(parsed.admin1) : undefined,
      };
    } catch {
      return null;
    }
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
      if (data.homeCity && Number.isFinite(Number(data.homeCity.lat))) {
        configHomeCity = {
          name: String(data.homeCity.name || '').trim(),
          lat: Number(data.homeCity.lat),
          lon: Number(data.homeCity.lon),
          country: data.homeCity.country ? String(data.homeCity.country) : undefined,
          admin1: data.homeCity.admin1 ? String(data.homeCity.admin1) : undefined,
        };
        try {
          localStorage.setItem(HOME_CITY_KEY, JSON.stringify(configHomeCity));
        } catch {
          /* ignore */
        }
      } else {
        configHomeCity = null;
      }
    } catch {
      // Keep static weather-regions.js fallback.
    }
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const R = 6371;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function bearingDeg(lat1, lon1, lat2, lon2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const toDeg = (r) => (r * 180) / Math.PI;
    const φ1 = toRad(lat1);
    const φ2 = toRad(lat2);
    const Δλ = toRad(lon2 - lon1);
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  function anchorFromBearing(deg) {
    if (deg >= 315 || deg < 45) return 'top';
    if (deg < 135) return 'right';
    if (deg < 225) return 'bottom';
    return 'left';
  }

  function slugCityId(name, lat, lon) {
    const base = String(name || 'city')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'city';
    return `${base}-${Math.round(lat * 100)}-${Math.round(lon * 100)}`;
  }

  function buildLocalCityPool() {
    /** @type {Map<string, { id: string, name: string, lat: number, lon: number }>} */
    const map = new Map();
    const add = (name, lat, lon, id) => {
      if (!name || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
      if (map.has(key)) return;
      map.set(key, {
        id: id || slugCityId(name, lat, lon),
        name: String(name),
        lat,
        lon,
      });
    };
    for (const row of LOCAL_CITY_POOL) add(row[0], row[1], row[2]);
    for (const region of regions()) {
      for (const city of region.cities || []) {
        add(city.name, Number(city.lat), Number(city.lon), city.id);
      }
    }
    return [...map.values()];
  }

  function pickLocalCities(origin) {
    const home = {
      id: slugCityId(origin.name, origin.lat, origin.lon),
      name: origin.name,
      lat: origin.lat,
      lon: origin.lon,
      anchor: 'bottom',
    };
    const candidates = buildLocalCityPool()
      .map((city) => ({
        ...city,
        dist: haversineKm(origin.lat, origin.lon, city.lat, city.lon),
      }))
      .filter((city) => city.dist > 12 && city.dist <= LOCAL_RADIUS_KM)
      .sort((a, b) => a.dist - b.dist);

    const picked = [];
    for (const city of candidates) {
      if (picked.length >= LOCAL_NEARBY_COUNT) break;
      const tooClose = picked.some(
        (other) => haversineKm(city.lat, city.lon, other.lat, other.lon) < LOCAL_MIN_SEP_KM,
      );
      if (tooClose) continue;
      picked.push({
        id: city.id,
        name: city.name,
        lat: city.lat,
        lon: city.lon,
        anchor: anchorFromBearing(bearingDeg(origin.lat, origin.lon, city.lat, city.lon)),
      });
    }
    return [home, ...picked];
  }

  function withTimeout(promise, ms, label = 'timeout') {
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(label)), ms);
      promise.then(
        (value) => {
          window.clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          window.clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  function getBrowserPosition(timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('geolocation unavailable'));
        return;
      }
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        enableHighAccuracy: false,
        timeout: timeoutMs,
        maximumAge: 10 * 60 * 1000,
      });
    });
  }

  async function reverseGeocodeName(lat, lon) {
    try {
      const response = await fetch(
        `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}&localityLanguage=en`,
      );
      if (!response.ok) return 'Your location';
      const data = await response.json();
      return (
        data.city ||
        data.locality ||
        data.principalSubdivision ||
        data.countryName ||
        'Your location'
      );
    } catch {
      return 'Your location';
    }
  }

  async function resolveLocalOrigin() {
    const localHome = readHomeCityLocal();
    if (localHome) {
      return {
        name: String(localHome.name || '').trim() || 'Your location',
        lat: localHome.lat,
        lon: localHome.lon,
        country: localHome.country,
        source: 'home',
      };
    }
    if (configHomeCity?.name) {
      return {
        name: String(configHomeCity.name || '').trim() || 'Your location',
        lat: configHomeCity.lat,
        lon: configHomeCity.lon,
        country: configHomeCity.country,
        source: 'home',
      };
    }

    try {
      const pos = await withTimeout(getBrowserPosition(4000), 4200, 'geo-timeout');
      const lat = Number(pos.coords.latitude);
      const lon = Number(pos.coords.longitude);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        const name = await reverseGeocodeName(lat, lon);
        return { name, lat, lon, source: 'geo' };
      }
    } catch {
      /* fall through to IP */
    }

    const response = await withTimeout(fetch('https://ipwho.is/'), 5000, 'ip-timeout');
    if (!response.ok) throw new Error(`IP location failed (${response.status})`);
    const data = await withTimeout(response.json(), 4000, 'ip-json-timeout');
    if (!data?.success) throw new Error('IP location unavailable');
    const lat = Number(data.latitude);
    const lon = Number(data.longitude);
    const name = String(data.city || data.region || data.country || 'Your location');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('IP location incomplete');
    return { name, lat, lon, source: 'ip' };
  }

  async function resolveLocalAreaRegion(baseRegion) {
    const origin = await resolveLocalOrigin();
    const key = `${origin.lat.toFixed(3)},${origin.lon.toFixed(3)},${origin.name}`;
    if (localAreaResolved && localAreaResolved.key === key) {
      return localAreaResolved.region;
    }
    const cities = pickLocalCities(origin);
    const region = {
      ...baseRegion,
      id: 'local-area',
      label: 'Local Area',
      headerLabel: `LOCAL AREA — ${origin.name}`,
      center: [origin.lat, origin.lon],
      zoom: 10,
      cities,
      dynamic: true,
      _localName: origin.name,
      _localKey: key,
    };
    localAreaResolved = { key, region };
    weatherCache.delete('local-area');
    return region;
  }

  async function materializeRegion(region) {
    if (!region) return null;
    if (region.dynamic || region.id === 'local-area') {
      return resolveLocalAreaRegion(region);
    }
    return region;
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
    if (!Number.isFinite(t)) return 'mild';
    if (t <= 2) return 'ice';
    if (t <= 10) return 'cool';
    if (t <= 18) return 'mild';
    if (t <= 26) return 'warm';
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
    return Number.isFinite(Number(value)) ? `${Math.round(Number(value))}%` : '—';
  }

  function fmtUv(value) {
    if (!Number.isFinite(Number(value))) return '—';
    const n = Math.round(Number(value));
    let band = 'Low';
    if (n >= 11) band = 'Extreme';
    else if (n >= 8) band = 'Very high';
    else if (n >= 6) band = 'High';
    else if (n >= 3) band = 'Moderate';
    return `${n} · ${band}`;
  }

  function fmtSunTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  }

  function fmtWind(speed, direction) {
    if (!Number.isFinite(Number(speed))) return '—';
    const dir = windCompass(direction);
    return `${Math.round(Number(speed))} km/h${dir && dir !== '--' ? ` ${dir}` : ''}`;
  }

  function fmtPrecipMm(value) {
    if (!Number.isFinite(Number(value)) || Number(value) <= 0) return null;
    const n = Number(value);
    return n < 1 ? `${n.toFixed(1)} mm` : `${Math.round(n)} mm`;
  }

  function weatherFact(label, value) {
    if (value == null || value === '' || value === '—' || value === '--' || value === '--%' || value === '--°') {
      return '';
    }
    return `<div class="wx-fact" role="listitem"><span class="wx-fact-label">${escapeHtml(label)}</span><span class="wx-fact-value">${escapeHtml(String(value))}</span></div>`;
  }

  function dayName(isoDate, { todayLabel = false } = {}) {
    if (!isoDate) return '—';
    const d = new Date(`${isoDate}T12:00:00`);
    if (Number.isNaN(d.getTime())) return '—';
    if (todayLabel) {
      const now = new Date();
      if (
        d.getFullYear() === now.getFullYear() &&
        d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate()
      ) {
        return 'Today';
      }
    }
    return d.toLocaleDateString(undefined, { weekday: 'short' });
  }

  function hourLabel(isoTime, idx = 0) {
    if (!isoTime) return '—';
    const d = new Date(isoTime);
    if (Number.isNaN(d.getTime())) return '—';
    if (idx === 0) return 'Now';
    return d.toLocaleTimeString(undefined, { hour: 'numeric' });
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

  function setStatus(message) {
    const el = statusEl();
    if (!el) return;
    const text = String(message || '').trim();
    el.textContent = text;
    if (text) el.removeAttribute('hidden');
    else el.setAttribute('hidden', '');
  }

  async function fetchRegionWeather(region) {
    const cacheKey = region._localKey ? `local-area:${region._localKey}` : region.id;
    const cached = weatherCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      const hasHourly = Array.isArray(cached.cities) &&
        cached.cities.some((c) => Array.isArray(c.hourlyNext) && c.hourlyNext.length);
      if (hasHourly) return cached.cities;
    }

    if (!Array.isArray(region.cities) || !region.cities.length) {
      throw new Error(`No cities configured for ${region.label || region.id}`);
    }

    const lats = region.cities.map((c) => c.lat).join(',');
    const lons = region.cities.map((c) => c.lon).join(',');
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lats)}` +
      `&longitude=${encodeURIComponent(lons)}` +
      `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,wind_direction_10m` +
      `&hourly=temperature_2m,weather_code,precipitation_probability,precipitation` +
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,sunrise,sunset,uv_index_max,wind_speed_10m_max,wind_gusts_10m_max` +
      `&timezone=auto` +
      `&forecast_days=10` +
      `&forecast_hours=24`;

    const res = await fetch(url);
    if (!res.ok) throw new Error(`Weather fetch failed (${res.status})`);
    const payload = await res.json();
    const rows = Array.isArray(payload) ? payload : [payload];

    const cities = region.cities.map((city, index) => {
      const row = rows[index] || {};
      const current = row.current || {};
      const daily = row.daily || {};
      const hourly = row.hourly || {};
      const times = Array.isArray(daily.time) ? daily.time : [];
      const codes = Array.isArray(daily.weather_code) ? daily.weather_code : [];
      const highs = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max : [];
      const lows = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min : [];
      const rain = Array.isArray(daily.precipitation_probability_max)
        ? daily.precipitation_probability_max
        : [];
      const precip = Array.isArray(daily.precipitation_sum) ? daily.precipitation_sum : [];
      const sunrises = Array.isArray(daily.sunrise) ? daily.sunrise : [];
      const sunsets = Array.isArray(daily.sunset) ? daily.sunset : [];
      const uvMax = Array.isArray(daily.uv_index_max) ? daily.uv_index_max : [];
      const windMax = Array.isArray(daily.wind_speed_10m_max) ? daily.wind_speed_10m_max : [];
      const gustMax = Array.isArray(daily.wind_gusts_10m_max) ? daily.wind_gusts_10m_max : [];

      const hTimes = Array.isArray(hourly.time) ? hourly.time : [];
      const hTemps = Array.isArray(hourly.temperature_2m) ? hourly.temperature_2m : [];
      const hCodes = Array.isArray(hourly.weather_code) ? hourly.weather_code : [];
      const hRain = Array.isArray(hourly.precipitation_probability)
        ? hourly.precipitation_probability
        : [];
      const hPrecip = Array.isArray(hourly.precipitation) ? hourly.precipitation : [];
      const nowMs = Date.now();
      let hourStart = 0;
      for (let i = 0; i < hTimes.length; i += 1) {
        const t = new Date(hTimes[i]).getTime();
        if (!Number.isFinite(t)) continue;
        if (t <= nowMs) hourStart = i;
        else break;
      }
      const hourlyNext = [];
      for (let i = hourStart; i < hourStart + 12 && i < hTimes.length; i += 1) {
        hourlyNext.push({
          time: hTimes[i],
          temperature: hTemps[i] ?? null,
          weatherCode: hCodes[i] ?? null,
          rainChance: hRain[i] ?? null,
          precip: hPrecip[i] ?? null,
        });
      }

      const forecast = [];
      for (let i = 0; i < 10; i += 1) {
        if (!times[i]) continue;
        forecast.push({
          date: times[i],
          weatherCode: codes[i],
          high: highs[i],
          low: lows[i],
          rainChance: rain[i] ?? null,
          precipSum: precip[i] ?? null,
          sunrise: sunrises[i] ?? null,
          sunset: sunsets[i] ?? null,
          uvIndexMax: uvMax[i] ?? null,
          windMax: windMax[i] ?? null,
          gustMax: gustMax[i] ?? null,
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
        sunrise: sunrises[0] ?? null,
        sunset: sunsets[0] ?? null,
        uvIndexMax: uvMax[0] ?? null,
        hourlyNext,
        forecast,
      };
    });

    weatherCache.set(cacheKey, { at: Date.now(), cities });
    return cities;
  }

  function badgeHtml(city) {
    const icon = wmoIcon(city.weatherCode);
    const temp = fmtTemp(city.temperature);
    return `
      <button class="wx-badge" type="button" data-city-id="${escapeAttr(city.id)}" tabindex="0" aria-label="${escapeAttr(city.name)} ${escapeAttr(temp)} ${escapeAttr(icon.label)}" title="${escapeAttr(city.name)} · ${escapeAttr(icon.label)}">
        ${glyphHtml(icon)}
        <span class="wx-badge-name">${escapeHtml(String(city.name || ''))}</span>
        <span class="wx-badge-temp">${escapeHtml(temp)}</span>
      </button>`;
  }

  function forecastBlurb(city, regionName) {
    const icon = wmoIcon(city.weatherCode);
    const area = String(regionName || activeRegionLabel || 'Local Area').trim();
    const rain = Number.isFinite(Number(city.rainChance))
      ? ` Rain chance ${fmtPct(city.rainChance)}.`
      : '';
    return `${icon.label} across ${area}.${rain}`;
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

  function closeRegionMenu() {
    const menu = regionMenu();
    const trigger = regionTrigger();
    if (menu) menu.hidden = true;
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  }

  function openRegionMenu() {
    const menu = regionMenu();
    const trigger = regionTrigger();
    if (!menu || !trigger) return;
    renderRegionMenu();
    menu.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
  }

  function renderRegionMenu() {
    const host = regionMenu();
    const label = regionLabel();
    if (!host) return;
    const active = findRegion(activeRegionId);
    // Keep the trigger short like Movies Genres — city belongs in the hero.
    if (label) label.textContent = String(active?.label || 'Region');

    host.innerHTML = regions()
      .map(
        (region) => `
        <button
          class="weather-region-option${region.id === activeRegionId ? ' is-active' : ''}"
          type="button"
          role="menuitemradio"
          aria-checked="${region.id === activeRegionId ? 'true' : 'false'}"
          data-region-id="${escapeAttr(region.id)}"
          tabindex="0"
        >${escapeHtml(region.label)}</button>`,
      )
      .join('');

    host.querySelectorAll('[data-region-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        closeRegionMenu();
        void selectRegion(btn.getAttribute('data-region-id'));
      });
    });
  }

  function syncRadarToggle() {
    const btn = radarToggle();
    if (!btn) return;
    btn.setAttribute('aria-pressed', radarEnabled ? 'true' : 'false');
    btn.classList.toggle('is-active', radarEnabled);
  }

  function syncMusicToggle() {
    const btn = musicToggle();
    if (!btn) return;
    btn.setAttribute('aria-pressed', musicEnabled ? 'true' : 'false');
    btn.classList.toggle('is-active', musicEnabled);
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
    radarGeneration += 1;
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
      radarFrames = past.slice(-RADAR_FRAME_COUNT);
      radarFetchedAt = Date.now();
      void rebuildRadarLayers();
    } catch {
      radarFrames = [];
      clearRadarLayers();
    } finally {
      radarBusy = false;
    }
  }

  function addRadarLayer(frame) {
    return new Promise((resolve) => {
      const path = String(frame.path || '').replace(/\/$/, '');
      const layer = L.tileLayer(`${radarHost}${path}/512/{z}/{x}/{y}/4/1_1.png`, {
        pane: 'wxRadar',
        opacity: 0,
        maxNativeZoom: 8,
        maxZoom: 14,
        minZoom: 2,
        tileSize: 512,
        zoomOffset: -1,
        keepBuffer: 0,
        updateWhenIdle: true,
      });
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve(layer);
      };
      layer.once('load', finish);
      window.setTimeout(finish, RADAR_LAYER_TIMEOUT_MS);
      layer.addTo(map);
    });
  }

  function dropRadarLayer(layer) {
    try {
      map?.removeLayer(layer);
    } catch {
      /* ignore */
    }
  }

  /** Newest frame first so radar appears quickly, then older frames one at a time. */
  async function rebuildRadarLayers() {
    if (!map) return;
    clearRadarLayers();
    if (!radarEnabled || !radarHost || !radarFrames.length) return;
    const generation = radarGeneration;
    const frames = radarFrames.slice();

    const latest = await addRadarLayer(frames[frames.length - 1]);
    if (generation !== radarGeneration) {
      dropRadarLayer(latest);
      return;
    }
    radarLayers = [latest];
    radarIndex = 0;
    showRadarFrame(0);

    const older = [];
    for (const frame of frames.slice(0, -1)) {
      const layer = await addRadarLayer(frame);
      if (generation !== radarGeneration) {
        dropRadarLayer(layer);
        older.forEach(dropRadarLayer);
        return;
      }
      older.push(layer);
    }
    radarLayers = [...older, latest];
    radarIndex = radarLayers.length - 1;
    startRadarLoop();
  }

  function refreshRadar() {
    if (!radarEnabled) return;
    if (radarHost && radarFrames.length && Date.now() - radarFetchedAt < RADAR_CATALOG_TTL_MS) {
      void rebuildRadarLayers();
    } else {
      void loadRadar();
    }
  }

  function setRadarEnabled(on) {
    radarEnabled = Boolean(on);
    syncRadarToggle();
    if (radarEnabled) {
      if (radarLayers.length) startRadarLoop();
      else refreshRadar();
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

  function hourlyStripHtml(hours) {
    const list = (Array.isArray(hours) ? hours : []).slice(0, 12);
    if (!list.length) return '';
    return `<div class="wx-forecast-section">
      <div class="wx-forecast-section-label">Next 12 hours</div>
      <div class="wx-forecast-grid wx-forecast-grid--hourly">${list
        .map((hour, idx) => {
          const hourIcon = wmoIcon(hour.weatherCode);
          const rain =
            Number.isFinite(Number(hour.rainChance)) && Number(hour.rainChance) > 0
              ? `<span class="wx-forecast-rain">${escapeHtml(fmtPct(hour.rainChance))}</span>`
              : '<span class="wx-forecast-rain is-empty"></span>';
          return `
            <div class="wx-forecast-day${idx === 0 ? ' is-today' : ''}" title="${escapeHtml(hourIcon.label)}">
              <span class="wx-forecast-name">${escapeHtml(hourLabel(hour.time, idx))}</span>
              <span class="wx-forecast-glyph">${glyphHtml(hourIcon, 'wx-ani-forecast')}</span>
              <span class="wx-forecast-temps">${escapeHtml(fmtTemp(hour.temperature))}</span>
              ${rain}
            </div>`;
        })
        .join('')}
      </div>
    </div>`;
  }

  function renderSpotlight(city) {
    const el = heroEl();
    if (!el || !city) return;

    spotlightCityId = city.id;
    setBadgeSpotlight(city.id);
    setStatus('');

    const icon = wmoIcon(city.weatherCode);
    const temp = fmtTemp(city.temperature);
    const feels = fmtTemp(city.feelsLike);
    const high = fmtTemp(city.high);
    const low = fmtTemp(city.low);
    const blurb = forecastBlurb(city, activeRegionLabel);
    const daylight =
      city.sunrise || city.sunset
        ? `${fmtSunTime(city.sunrise)} – ${fmtSunTime(city.sunset)}`
        : null;

    const facts = [
      weatherFact('Condition', icon.label),
      weatherFact('Feels like', feels),
      weatherFact('High / Low', `${high} / ${low}`),
      weatherFact(
        'Rain chance',
        Number.isFinite(Number(city.rainChance)) ? fmtPct(city.rainChance) : null,
      ),
      weatherFact('Wind', fmtWind(city.windSpeed, city.windDirection)),
      weatherFact('Humidity', Number.isFinite(Number(city.humidity)) ? fmtPct(city.humidity) : null),
      weatherFact('UV', Number.isFinite(Number(city.uvIndexMax)) ? fmtUv(city.uvIndexMax) : null),
      weatherFact('Daylight', daylight),
    ]
      .filter(Boolean)
      .join('');

    el.innerHTML = `
      <header class="weather-panel-head">
        <h1 class="weather-hero-title">
          <span class="weather-hero-city">${escapeHtml(String(city.name))}</span>
          <span class="weather-hero-temp">${escapeHtml(temp)}</span>
        </h1>
        <p class="weather-hero-overview">${escapeHtml(blurb)}</p>
      </header>
      <div class="weather-panel">
        <div class="wx-facts" role="list">${facts}</div>
        <div class="weather-hero-actions hero-actions">
          <button id="weather-hero-hourly" class="btn btn-secondary glass-btn glass-btn--sm" type="button" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 11H7v-2h4V7h2v6z"/></svg>
            <span>Next 12 Hours</span>
          </button>
          <button id="weather-hero-forecast" class="btn btn-secondary glass-btn glass-btn--sm" type="button" tabindex="0">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/></svg>
            <span>10-Day Forecast</span>
          </button>
        </div>
      </div>
      <div id="weather-status" class="weather-status" hidden></div>`;

    document.getElementById('weather-hero-hourly')?.addEventListener('click', () => {
      openForecastDrawer(city, 'hourly');
    });
    document.getElementById('weather-hero-forecast')?.addEventListener('click', () => {
      openForecastDrawer(city, 'daily');
    });
  }

  function hideSpotlight() {
    const el = heroEl();
    if (el) {
      el.innerHTML = `<div id="weather-status" class="weather-status">Loading weather…</div>`;
    }
    spotlightCityId = null;
    setBadgeSpotlight(null);
  }

  function openForecastDrawer(city, mode = 'daily') {
    const drawer = forecastDrawer();
    const body = forecastBody();
    const title = document.getElementById('weather-forecast-title');
    if (!drawer || !body || !city) return;
    const showHourly = mode === 'hourly';
    if (title) {
      title.textContent = showHourly
        ? `${city.name} · Next 12 Hours`
        : `${city.name} · 10-Day Forecast`;
    }
    const days = (Array.isArray(city.forecast) ? city.forecast : []).slice(0, 10);
    const hours = (Array.isArray(city.hourlyNext) ? city.hourlyNext : []).slice(0, 12);
    const nowStrip = `
      <div class="wx-forecast-now">
        <div class="wx-forecast-now-main">
          <span class="wx-forecast-now-temp">${escapeHtml(fmtTemp(city.temperature))}</span>
          <span class="wx-forecast-now-label">${escapeHtml(wmoIcon(city.weatherCode).label)} · Feels ${escapeHtml(fmtTemp(city.feelsLike))}</span>
        </div>
        <div class="wx-forecast-now-facts">
          ${weatherFact('Rain', Number.isFinite(Number(city.rainChance)) ? fmtPct(city.rainChance) : null)}
          ${weatherFact('Wind', fmtWind(city.windSpeed, city.windDirection))}
          ${weatherFact('Humidity', Number.isFinite(Number(city.humidity)) ? fmtPct(city.humidity) : null)}
          ${weatherFact('UV', Number.isFinite(Number(city.uvIndexMax)) ? fmtUv(city.uvIndexMax) : null)}
          ${weatherFact('Sunrise', city.sunrise ? fmtSunTime(city.sunrise) : null)}
          ${weatherFact('Sunset', city.sunset ? fmtSunTime(city.sunset) : null)}
        </div>
      </div>`;
    const hourlyStrip = showHourly ? hourlyStripHtml(hours) : '';
    const dailyStrip =
      !showHourly && days.length
        ? `<div class="wx-forecast-section">
          <div class="wx-forecast-section-label">10-Day</div>
          <div class="wx-forecast-grid">${days
            .map((day, idx) => {
              const dayIcon = wmoIcon(day.weatherCode);
              const rain =
                Number.isFinite(Number(day.rainChance)) && Number(day.rainChance) > 0
                  ? `<span class="wx-forecast-rain">${escapeHtml(fmtPct(day.rainChance))}</span>`
                  : '<span class="wx-forecast-rain is-empty"></span>';
              const precip = fmtPrecipMm(day.precipSum);
              const uv =
                Number.isFinite(Number(day.uvIndexMax)) && Number(day.uvIndexMax) >= 3
                  ? `<span class="wx-forecast-uv">UV ${escapeHtml(String(Math.round(Number(day.uvIndexMax))))}</span>`
                  : '';
              return `
                <div class="wx-forecast-day${idx === 0 ? ' is-today' : ''}" title="${escapeHtml(
                  [
                    dayIcon.label,
                    precip ? `Precip ${precip}` : null,
                    Number.isFinite(Number(day.gustMax))
                      ? `Gusts ${Math.round(Number(day.gustMax))} km/h`
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · '),
                )}">
                  <span class="wx-forecast-name">${escapeHtml(dayName(day.date, { todayLabel: true }))}</span>
                  <span class="wx-forecast-glyph">${glyphHtml(dayIcon, 'wx-ani-forecast')}</span>
                  <span class="wx-forecast-temps">${escapeHtml(fmtTemp(day.high))}<span class="wx-forecast-low">/${escapeHtml(fmtTemp(day.low))}</span></span>
                  ${rain}
                  ${uv}
                </div>`;
            })
            .join('')}
          </div>
        </div>`
        : '';
    const hasContent = showHourly ? hours.length : days.length;
    body.innerHTML = hasContent
      ? `${nowStrip}${hourlyStrip}${dailyStrip}`
      : `<div class="empty">No forecast available for ${escapeHtml(city.name)}.</div>`;
    drawer.classList.remove('hidden');
    drawer.setAttribute('aria-hidden', 'false');
    document.getElementById('weather-forecast-close')?.focus({ preventScroll: true });
  }

  function closeForecastDrawer() {
    const drawer = forecastDrawer();
    if (!drawer) return;
    drawer.classList.add('hidden');
    drawer.setAttribute('aria-hidden', 'true');
  }

  function openSearchPanel() {
    const panel = searchPanel();
    if (!panel) return;
    panel.classList.remove('hidden');
    panel.setAttribute('aria-hidden', 'false');
    renderSearchResults('');
    const input = searchInput();
    input?.focus({ preventScroll: true });
  }

  function closeSearchPanel() {
    const panel = searchPanel();
    if (!panel) return;
    panel.classList.add('hidden');
    panel.setAttribute('aria-hidden', 'true');
    const input = searchInput();
    if (input) input.value = '';
  }

  function renderSearchResults(query) {
    const host = searchResults();
    if (!host) return;
    const q = String(query || '').trim().toLowerCase();
    const matches = activeCities.filter((city) => {
      if (!q) return true;
      return String(city.name || '').toLowerCase().includes(q);
    });
    host.innerHTML = matches.length
      ? matches
          .map((city) => {
            const icon = wmoIcon(city.weatherCode);
            return `<button class="weather-search-result" type="button" data-city-id="${escapeAttr(city.id)}" tabindex="0">${glyphHtml(icon)} <span>${escapeHtml(city.name)}</span> <strong>${escapeHtml(fmtTemp(city.temperature))}</strong></button>`;
          })
          .join('')
      : `<div class="empty">No cities match “${escapeHtml(query)}”.</div>`;
    host.querySelectorAll('[data-city-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const city = activeCities.find((c) => c.id === btn.getAttribute('data-city-id'));
        if (!city) return;
        closeSearchPanel();
        renderSpotlight(city);
        shell()?.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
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
      className: 'wx-basemap',
      maxZoom: 14,
      minZoom: 2,
      keepBuffer: 1,
    }).addTo(map);

    // Tint with a vector layer, not a CSS filter: filters repaint on every radar frame on Fire TV.
    const shadePane = map.createPane('wxShade');
    shadePane.style.zIndex = '250';
    shadePane.style.pointerEvents = 'none';
    L.rectangle(
      [
        [-85, -540],
        [85, 540],
      ],
      {
        pane: 'wxShade',
        stroke: false,
        fillColor: '#03102a',
        fillOpacity: 0.22,
        interactive: false,
      },
    ).addTo(map);

    markerLayer = L.layerGroup().addTo(map);
    return map;
  }

  async function selectRegion(regionId) {
    const base = findRegion(regionId);
    if (!base) return;
    activeRegionId = base.id;
    activeRegionLabel = String(base.label || 'Weather');
    renderRegionMenu();
    closeRegionMenu();

    ensureMap();
    if (!map) {
      setStatus('Map library failed to load.');
      return;
    }

    if (base.dynamic || base.id === 'local-area') {
      setStatus('Finding local area…');
      hideSpotlight();
    }

    let region;
    try {
      region = await materializeRegion(base);
    } catch (error) {
      if (activeRegionId !== base.id) return;
      setStatus(error instanceof Error ? error.message : 'Local area unavailable');
      return;
    }
    if (!region || activeRegionId !== base.id) return;

    // Short trigger label (Local Area) — never headerLabel / city name.
    activeRegionLabel = String(base.label || region.label || 'Weather');
    const label = regionLabel();
    if (label) label.textContent = activeRegionLabel;

    clearRadarLayers();
    map.setView(region.center, region.zoom, { animate: false });
    const cacheKey = region._localKey ? `local-area:${region._localKey}` : region.id;
    if (!weatherCache.has(cacheKey)) {
      setStatus(`Loading ${region.label}…`);
    }

    try {
      const cities = await fetchRegionWeather(region);
      if (activeRegionId !== region.id) return;
      placeMarkers(cities);
      window.setTimeout(() => map.invalidateSize(), 40);
      refreshRadar();
      prefetchOtherRegions(region.id);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Weather unavailable');
    }
  }

  let prefetching = false;

  async function prefetchOtherRegions(currentId) {
    if (prefetching) return;
    prefetching = true;
    try {
      for (const region of regions()) {
        if (region.id === currentId) continue;
        if (region.dynamic || region.id === 'local-area') continue;
        try {
          await fetchRegionWeather(region);
        } catch {
          /* fetched again on demand */
        }
      }
    } finally {
      prefetching = false;
    }
  }

  function isOpen() {
    const el = shell();
    return Boolean(el && !el.classList.contains('hidden'));
  }

  function focusWeatherChrome() {
    const target = regionTrigger() || radarToggle() || musicToggle();
    if (!target || typeof target.focus !== 'function') return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus();
    }
  }

  async function openWeatherMap(regionId) {
    const el = shell();
    if (!el) return;
    lastFocus = document.activeElement;
    document.documentElement.classList.add('weather-open');
    document.body.classList.add('weather-open');
    window.__picseeMarkWeatherNav?.();
    window.__picseeSyncTopnavMetrics?.();
    el.classList.remove('hidden');
    el.setAttribute('aria-hidden', 'false');
    el.scrollTop = 0;
    syncRadarToggle();
    syncMusicToggle();
    startWeatherMusic();
    // Leave the topnav pill immediately so Weather doesn't keep the :focus cursor/halo.
    focusWeatherChrome();

    await loadEnabledRegions();
    const list = regions();
    if (!list.length) {
      activeRegionLabel = 'Weather';
      renderRegionMenu();
      setStatus('No maps enabled — choose regions in Admin → Settings → Weather maps');
      focusWeatherChrome();
      return;
    }

    // Always open on Local Area unless a specific region was requested.
    const preferred =
      (regionId && findRegion(regionId)?.id) ||
      (findRegion('local-area')?.id) ||
      list[0].id;
    await selectRegion(preferred);
    window.setTimeout(focusWeatherChrome, 80);
  }

  function closeWeatherMap({ force = false } = {}) {
    void force;
    const el = shell();
    if (!el) return;
    document.documentElement.classList.remove('weather-open');
    document.body.classList.remove('weather-open');
    el.classList.add('hidden');
    el.setAttribute('aria-hidden', 'true');
    closeRegionMenu();
    closeForecastDrawer();
    closeSearchPanel();
    hideSpotlight();
    stopRadarLoop();
    stopWeatherMusic();
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try {
        lastFocus.focus({ preventScroll: true });
      } catch {
        lastFocus.focus();
      }
    }
  }

  function bindChrome() {
    radarToggle()?.addEventListener('click', () => {
      setRadarEnabled(!radarEnabled);
    });
    musicToggle()?.addEventListener('click', () => {
      setMusicEnabled(!musicEnabled);
    });
    regionTrigger()?.addEventListener('click', () => {
      const menu = regionMenu();
      if (!menu) return;
      if (menu.hidden) openRegionMenu();
      else closeRegionMenu();
    });
    document.getElementById('weather-search-jump')?.addEventListener('click', () => {
      closeRegionMenu();
      openSearchPanel();
    });
    document.getElementById('weather-forecast-close')?.addEventListener('click', () => {
      closeForecastDrawer();
    });
    document.getElementById('weather-search-close')?.addEventListener('click', () => {
      closeSearchPanel();
    });
    searchInput()?.addEventListener('input', (event) => {
      renderSearchResults(event.target?.value || '');
    });
  }

  function handleEscape() {
    if (!isOpen()) return false;
    if (forecastDrawer() && !forecastDrawer().classList.contains('hidden')) {
      closeForecastDrawer();
      return true;
    }
    if (searchPanel() && !searchPanel().classList.contains('hidden')) {
      closeSearchPanel();
      return true;
    }
    if (regionMenu() && !regionMenu().hidden) {
      closeRegionMenu();
      return true;
    }
    return false;
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindChrome);
  } else {
    bindChrome();
  }

  window.openPicSeeWeather = openWeatherMap;
  window.closePicSeeWeather = closeWeatherMap;
  window.isPicSeeWeatherOpen = isOpen;
  window.handlePicSeeWeatherEscape = handleEscape;
})();
