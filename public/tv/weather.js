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
  const RADAR_OPACITY = 0.6;
  const RADAR_FRAME_MS = 600;
  const RADAR_FRAME_COUNT = 8;
  const RADAR_CATALOG_TTL_MS = 5 * 60 * 1000;
  const RADAR_LAYER_TIMEOUT_MS = 4000;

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
  let radarFetchedAt = 0;
  let radarGeneration = 0;

  let activeRegionId = 'europe';
  let clockTimer = null;
  let spotlightCityId = null;
  let lastFocus = null;
  /** @type {{ left: number, top: number } | null} */
  let spotlightDragPos = null;
  let spotlightDragging = false;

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
      return { name: localHome.name, lat: localHome.lat, lon: localHome.lon, source: 'home' };
    }
    if (configHomeCity?.name) {
      return {
        name: configHomeCity.name,
        lat: configHomeCity.lat,
        lon: configHomeCity.lon,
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

    const response = await fetch('https://ipwho.is/');
    if (!response.ok) throw new Error(`IP location failed (${response.status})`);
    const data = await response.json();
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
    const cacheKey = region._localKey ? `local-area:${region._localKey}` : region.id;
    const cached = weatherCache.get(cacheKey);
    if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
      return cached.cities;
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
      `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
      `&timezone=auto` +
      `&forecast_days=11`;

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
      for (let i = 1; i <= 10; i += 1) {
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

    weatherCache.set(cacheKey, { at: Date.now(), cities });
    return cities;
  }

  function badgeHtml(city) {
    const icon = wmoIcon(city.weatherCode);
    const band = tempBand(city.temperature);
    const temp = fmtTemp(city.temperature);
    return `
      <button class="wx-badge" type="button" data-city-id="${escapeAttr(city.id)}" tabindex="0" aria-label="${escapeAttr(city.name)} ${escapeAttr(temp)} ${escapeAttr(icon.label)}" title="${escapeAttr(city.name)} · ${escapeAttr(icon.label)}">
        <span class="wx-badge-name">${escapeHtml(String(city.name || ''))}</span>
        <span class="wx-badge-row">
          ${glyphHtml(icon)}
          <span class="wx-badge-temp wx-temp-pill wx-band-${band}">${escapeHtml(temp)}</span>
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

  function placeSpotlightPanel(city) {
    const el = detailEl();
    if (!el) return;
    const stage = el.parentElement;
    if (!stage) return;

    if (spotlightDragPos) {
      el.classList.remove('is-right');
      el.style.left = `${spotlightDragPos.left}px`;
      el.style.right = 'auto';
      el.style.top = `${spotlightDragPos.top}px`;
      el.style.bottom = 'auto';
      return;
    }

    el.style.left = '';
    el.style.right = '';
    el.style.top = '';
    el.style.bottom = '';
    el.classList.add('is-right');
  }

  function bindSpotlightDrag(el) {
    const card = el.querySelector('.wx-detail-card');
    if (!card || card.dataset.dragBound === '1') return;
    card.dataset.dragBound = '1';
    card.addEventListener('pointerdown', (event) => {
      if (event.button != null && event.button !== 0) return;
      const stage = el.parentElement;
      if (!stage) return;
      const start = el.getBoundingClientRect();
      const stageBox = stage.getBoundingClientRect();
      const offsetX = event.clientX - start.left;
      const offsetY = event.clientY - start.top;
      spotlightDragging = true;
      el.classList.add('is-dragging');
      try {
        card.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }

      const onMove = (moveEvent) => {
        const maxLeft = Math.max(8, stageBox.width - start.width - 8);
        const maxTop = Math.max(8, stageBox.height - start.height - 8);
        const left = Math.min(maxLeft, Math.max(8, moveEvent.clientX - stageBox.left - offsetX));
        const top = Math.min(maxTop, Math.max(8, moveEvent.clientY - stageBox.top - offsetY));
        spotlightDragPos = { left, top };
        el.classList.remove('is-right');
        el.style.left = `${left}px`;
        el.style.right = 'auto';
        el.style.top = `${top}px`;
        el.style.bottom = 'auto';
      };
      const onUp = () => {
        spotlightDragging = false;
        el.classList.remove('is-dragging');
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }

  function renderSpotlight(city) {
    const el = detailEl();
    if (!el || !city) return;

    spotlightCityId = city.id;
    setBadgeSpotlight(city.id);
    el.removeAttribute('hidden');
    el.classList.add('is-visible');
    placeSpotlightPanel(city);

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
      <div class="wx-detail-card" role="status" aria-live="polite">
        <div class="wx-detail-kicker">CITY SPOTLIGHT</div>
        <div class="wx-detail-head">
          <strong>${escapeHtml(String(city.name).toUpperCase())}</strong>
          <span id="wx-spotlight-local-time" class="wx-detail-local">${escapeHtml(localTime)}</span>
        </div>
        <div class="wx-detail-temp-row">
          <span class="wx-detail-glyph">${glyphHtml(icon, 'wx-ani-lg')}</span>
          <span class="wx-detail-temp wx-temp-pill wx-band-${band}">${escapeHtml(temp)}</span>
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
            ? `<div class="wx-forecast-row" aria-label="Ten day forecast">${forecastHtml}</div>`
            : ''
        }
      </div>`;
    bindSpotlightDrag(el);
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
        const band = tempBand(city.temperature);
        return `<span class="wx-ticker-item">${escapeHtml(String(city.name).toUpperCase())} <span class="wx-temp-pill wx-band-${band}">${escapeHtml(fmtTemp(city.temperature))}</span> ${escapeHtml(icon.label)}</span>`;
      });
    el.innerHTML = bits.length
      ? `LIVE · ${bits.join('<span class="wx-ticker-dot">·</span>')}`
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
        fillOpacity: 0.42,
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
    renderRegionPills();
    const label = regionLabel();
    if (label) {
      label.textContent =
        base.id === 'local-area' ? 'LOCAL AREA' : String(base.label || '').toUpperCase();
    }

    ensureMap();
    if (!map) {
      if (tickerEl()) tickerEl().textContent = 'Map library failed to load.';
      return;
    }

    if (tickerEl() && (base.dynamic || base.id === 'local-area')) {
      tickerEl().textContent = 'LIVE · Finding local area…';
    }

    let region;
    try {
      region = await materializeRegion(base);
    } catch (error) {
      if (activeRegionId !== base.id) return;
      if (tickerEl()) {
        tickerEl().textContent =
          error instanceof Error ? `LIVE · ${error.message}` : 'LIVE · Local area unavailable';
      }
      return;
    }
    if (!region || activeRegionId !== base.id) return;

    if (label) {
      label.textContent = region.headerLabel
        ? String(region.headerLabel).toUpperCase()
        : String(region.label || '').toUpperCase();
    }

    clearRadarLayers();
    map.setView(region.center, region.zoom, { animate: false });
    const cacheKey = region._localKey ? `local-area:${region._localKey}` : region.id;
    if (!weatherCache.has(cacheKey) && tickerEl()) {
      tickerEl().textContent = `LIVE · Loading ${region.label}…`;
    }

    try {
      const cities = await fetchRegionWeather(region);
      if (activeRegionId !== region.id) return;
      placeMarkers(cities);
      window.setTimeout(() => map.invalidateSize(), 40);
      refreshRadar();
      prefetchOtherRegions(region.id);
    } catch (error) {
      if (tickerEl()) {
        tickerEl().textContent =
          error instanceof Error ? `LIVE · ${error.message}` : 'LIVE · Weather unavailable';
      }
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
