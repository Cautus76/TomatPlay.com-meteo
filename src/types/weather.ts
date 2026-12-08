export type RadarProduct = 'cappi' | 'maxz';
export type RadarFrameType = 'history' | 'forecast';
export type RadarMode = 'chmi' | 'rainviewer';

export interface RadarFrame {
  id: string;
  filename: string;
  timestamp: number;
  type: RadarFrameType;
  offsetMinutes: number;
  tilePath: string;
  cloudTilePath: string | null;
  xyzTemplate?: string;
}

export interface RadarPayload {
  source: string;
  mode: RadarMode;
  product: RadarProduct;
  bounds: [[number, number], [number, number]];
  cloudBounds: [[number, number], [number, number]];
  generatedAt: string;
  nowTimestamp: number;
  frames: RadarFrame[];
}

export interface HourlyPoint {
  time: string;
  localHour: number;
  temp: number;
  precip: number;
  windSpeed: number;
  windDir: number;
  humidity: number;
  pressure: number;
  cloudArea: number;
  symbolCode: string;
  isSnowLikely: boolean;
}

export interface DayForecast {
  date: string;
  dayTitle: string;
  dateFormatted: string;
  tempMin: number;
  tempMax: number;
  precipTotal: number;
  snowTotal: number;
  maxWind: number;
  dominantSymbol: string;
  hourly: HourlyPoint[];
}

export interface ForecastPayload {
  source: string;
  updatedAt: string;
  location: {
    name: string;
    region: string;
    country: string;
    countryCode?: string;
    lat: number;
    lon: number;
    elevation: number;
    timeZone: string;
  };
  current: {
    time: string;
    temp: number;
    precip1h: number;
    windSpeed: number;
    windDir: number;
    humidity: number;
    pressure: number;
    cloudArea: number;
    symbolCode: string;
    precipPhase: 'snow' | 'sleet' | 'rain';
  };
  days: DayForecast[];
}

export interface SavedLocation {
  name: string;
  region: string;
  country: string;
  countryCode?: string;
  osmKey?: string;
  nameLocale?: string;
  isCustomName?: boolean;
  lat: number;
  lon: number;
  timeZone?: string;
}

export interface LocationSearchResult {
  id: string;
  osmKey?: string;
  name: string;
  region: string;
  country: string;
  countryCode?: string;
  displayName: string;
  lat: number;
  lon: number;
}

export const DEFAULT_LOCATION: SavedLocation = {
  name: 'Trávník',
  region: 'Liberecký kraj',
  country: 'Česká republika',
  countryCode: 'CZ',
  osmKey: 'N1587521917',
  nameLocale: 'cs-CZ',
  lat: 50.8016,
  lon: 14.6515,
  timeZone: 'Europe/Prague',
};

const SAVED_LOCATION_STORAGE_KEY = 'tomatplay_meteo_location_v1';
const SAVED_LOCATION_COOKIE_KEY = 'tomatplay_meteo_loc';

function sanitizeSavedLocation(
  raw: Partial<SavedLocation> | null | undefined,
): SavedLocation | null {
  if (!raw) return null;
  const lat = Number(raw.lat);
  const lon = Number(raw.lon);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (
    !name ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lon) ||
    lat < -90 ||
    lat > 90 ||
    lon < -180 ||
    lon > 180
  ) {
    return null;
  }
  return {
    name: name.slice(0, 80),
    region: typeof raw.region === 'string' ? raw.region.trim().slice(0, 80) : '',
    country: typeof raw.country === 'string' ? raw.country.trim().slice(0, 80) : '',
    countryCode:
      typeof raw.countryCode === 'string' && raw.countryCode.trim()
        ? raw.countryCode.trim().toUpperCase().slice(0, 2)
        : undefined,
    osmKey:
      typeof raw.osmKey === 'string' && /^[NRW]\d+$/.test(raw.osmKey.trim())
        ? raw.osmKey.trim()
        : undefined,
    nameLocale:
      typeof raw.nameLocale === 'string' && raw.nameLocale.trim()
        ? raw.nameLocale.trim()
        : undefined,
    isCustomName: raw.isCustomName === true ? true : undefined,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    timeZone:
      typeof raw.timeZone === 'string' && raw.timeZone.trim()
        ? raw.timeZone.trim()
        : undefined,
  };
}

function readCookieLocation(): SavedLocation | null {
  if (typeof document === 'undefined') return null;
  try {
    const cookies = document.cookie ? document.cookie.split('; ') : [];
    const prefix = `${SAVED_LOCATION_COOKIE_KEY}=`;
    const match = cookies.find((c) => c.startsWith(prefix));
    if (!match) return null;
    const json = decodeURIComponent(match.slice(prefix.length));
    return sanitizeSavedLocation(JSON.parse(json) as Partial<SavedLocation>);
  } catch {
    return null;
  }
}

function readUrlLocation(): SavedLocation | null {
  if (typeof window === 'undefined') return null;
  try {
    const params = new URLSearchParams(window.location.search);
    if (!params.has('lat') || !params.has('lon')) return null;
    return sanitizeSavedLocation({
      lat: Number(params.get('lat')),
      lon: Number(params.get('lon')),
      name: params.get('name') || '',
      region: params.get('region') || '',
      country: params.get('country') || '',
      countryCode: params.get('cc') || undefined,
      osmKey: params.get('osm') || undefined,
      nameLocale: params.get('nl') || undefined,
      timeZone: params.get('tz') || undefined,
    });
  } catch {
    return null;
  }
}

export function syncLocationToUrl(loc: SavedLocation): void {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    const isDefault =
      Math.abs(loc.lat - DEFAULT_LOCATION.lat) < 0.0005 &&
      Math.abs(loc.lon - DEFAULT_LOCATION.lon) < 0.0005 &&
      loc.name === DEFAULT_LOCATION.name;

    if (isDefault) {
      url.searchParams.delete('lat');
      url.searchParams.delete('lon');
      url.searchParams.delete('name');
      url.searchParams.delete('region');
      url.searchParams.delete('country');
      url.searchParams.delete('cc');
      url.searchParams.delete('osm');
      url.searchParams.delete('nl');
      url.searchParams.delete('tz');
    } else {
      url.searchParams.set('lat', String(loc.lat));
      url.searchParams.set('lon', String(loc.lon));
      url.searchParams.set('name', loc.name);
      if (loc.region) url.searchParams.set('region', loc.region);
      else url.searchParams.delete('region');
      if (loc.countryCode) url.searchParams.set('cc', loc.countryCode);
      else url.searchParams.delete('cc');
      if (loc.osmKey) url.searchParams.set('osm', loc.osmKey);
      else url.searchParams.delete('osm');
      if (loc.nameLocale) url.searchParams.set('nl', loc.nameLocale);
      else url.searchParams.delete('nl');
      if (loc.timeZone) url.searchParams.set('tz', loc.timeZone);
      else url.searchParams.delete('tz');
    }
    const nextRelative = `${url.pathname}${url.search}${url.hash}`;
    const currRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextRelative !== currRelative) {
      window.history.replaceState(null, '', nextRelative);
    }
  } catch {
    // Ignore history API restrictions
  }
}

export function loadSavedLocation(): SavedLocation {
  if (typeof window === 'undefined') return DEFAULT_LOCATION;

  const fromUrl = readUrlLocation();
  if (fromUrl) {
    saveLocation(fromUrl);
    return fromUrl;
  }

  try {
    const raw = window.localStorage.getItem(SAVED_LOCATION_STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeSavedLocation(
        JSON.parse(raw) as Partial<SavedLocation>,
      );
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to cookie fallback
  }

  const fromCookie = readCookieLocation();
  if (fromCookie) return fromCookie;

  return DEFAULT_LOCATION;
}

export function saveLocation(loc: SavedLocation): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SAVED_LOCATION_STORAGE_KEY, JSON.stringify(loc));
  } catch {
    // Ignore storage quota errors
  }
  try {
    const compact = {
      name: loc.name,
      region: loc.region,
      country: loc.country,
      countryCode: loc.countryCode,
      osmKey: loc.osmKey,
      nameLocale: loc.nameLocale,
      isCustomName: loc.isCustomName,
      lat: loc.lat,
      lon: loc.lon,
      timeZone: loc.timeZone,
    };
    const isHttps = window.location.protocol === 'https:';
    const sameSite = isHttps ? 'SameSite=None; Secure' : 'SameSite=Lax';
    document.cookie = `${SAVED_LOCATION_COOKIE_KEY}=${encodeURIComponent(JSON.stringify(compact))}; max-age=31536000; path=/; ${sameSite}`;
  } catch {
    // Ignore cookie errors
  }
}

const API_BASE_STORAGE_KEY = 'tomatplay_meteo_api_base_v1';

function normalizeApiBase(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.pathname === '' || parsed.pathname === '/') {
        return `${parsed.origin}/api`;
      }
      return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
    } catch {
      return '';
    }
  }
  return trimmed;
}

export function getApiBase(): string {
  if (typeof window !== 'undefined') {
    try {
      const url = new URL(window.location.href);
      const apiParam = url.searchParams.get('api');
      if (apiParam !== null) {
        const cleaned = apiParam.trim();
        if (cleaned === 'reset' || cleaned === 'default' || cleaned === '') {
          window.localStorage.removeItem(API_BASE_STORAGE_KEY);
        } else {
          const normalized = normalizeApiBase(cleaned);
          if (normalized) {
            window.localStorage.setItem(API_BASE_STORAGE_KEY, normalized);
          }
        }
        url.searchParams.delete('api');
        const nextRelative = `${url.pathname}${url.search}${url.hash}`;
        window.history.replaceState(null, '', nextRelative);
      }

      const stored = window.localStorage.getItem(API_BASE_STORAGE_KEY);
      if (stored) {
        const normalizedStored = normalizeApiBase(stored);
        if (normalizedStored) return normalizedStored;
      }
    } catch {
      // Ignore URL/storage access errors
    }
  }

  const envBase =
    typeof import.meta !== 'undefined' &&
    import.meta.env &&
    typeof import.meta.env.VITE_API_BASE === 'string'
      ? normalizeApiBase(import.meta.env.VITE_API_BASE)
      : '';
  if (envBase) return envBase;

  if (typeof document !== 'undefined') {
    const metaRaw =
      document
        .querySelector('meta[name="meteo-api-base"]')
        ?.getAttribute('content') || '';
    const metaContent = normalizeApiBase(metaRaw);
    if (metaContent) return metaContent;
  }

  if (typeof window !== 'undefined' && window.location.pathname.startsWith('/meteo')) {
    return '/meteo/api';
  }
  return '/api';
}

const timeFmtCache = new Map<string, Intl.DateTimeFormat>();
const dateTimeFmtCache = new Map<string, Intl.DateTimeFormat>();
const longDateFmtCache = new Map<string, Intl.DateTimeFormat>();
const dayDateFmtCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  locale: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}|${timeZone}`;
  let fmt = cache.get(key);
  if (!fmt) {
    try {
      fmt = new Intl.DateTimeFormat(locale, { ...options, timeZone });
    } catch {
      fmt = new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' });
    }
    cache.set(key, fmt);
  }
  return fmt;
}

export function formatTimeInZone(
  input: number | string | Date,
  timeZone = 'Europe/Prague',
  locale = 'cs-CZ',
): string {
  const date = input instanceof Date ? input : new Date(input);
  return getFormatter(timeFmtCache, locale, timeZone, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDateTimeInZone(
  input: number | string | Date,
  timeZone = 'Europe/Prague',
  locale = 'cs-CZ',
): string {
  const date = input instanceof Date ? input : new Date(input);
  return getFormatter(dateTimeFmtCache, locale, timeZone, {
    day: 'numeric',
    month: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatLongDateInZone(
  input: number | string | Date,
  timeZone = 'Europe/Prague',
  locale = 'cs-CZ',
): string {
  const date = input instanceof Date ? input : new Date(input);
  return getFormatter(longDateFmtCache, locale, timeZone, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

export function formatDayDateInZone(
  yyyyMmDd: string,
  locale = 'cs-CZ',
): string {
  const date = new Date(`${yyyyMmDd}T12:00:00Z`);
  return getFormatter(dayDateFmtCache, locale, 'UTC', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  }).format(date);
}

export function formatOffsetMinutes(offset: number, nowLabel = 'Nyní'): string {
  if (offset === 0) return nowLabel;
  const sign = offset > 0 ? '+' : '';
  return `${sign}${offset} min`;
}

export function windDirectionLabel(
  deg: number,
  dirs: readonly string[] = ['S', 'SV', 'V', 'JV', 'J', 'JZ', 'Z', 'SZ'],
): string {
  const idx = Math.round(((deg % 360) + 360) % 360 / 45) % 8;
  return dirs[idx];
}

export function describeYrSymbol(
  symbolCode: string,
  symbols?: Record<string, string>,
  fallback = 'Oblačno',
): string {
  const base = symbolCode.replace(/_(day|night|polartwilight)$/, '');
  if (symbols && symbols[base]) return symbols[base];
  return fallback;
}
