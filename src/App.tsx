import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Settings } from 'lucide-react';
import { RadarMapPanel } from './components/RadarMapPanel';
import { ForecastSidebar } from './components/ForecastSidebar';
import { LocationSettingsModal } from './components/LocationSettingsModal';
import {
  loadLanguagePreference,
  resolveLocaleForLocation,
  saveLanguagePreference,
} from './i18n/localeResolver';
import type {
  ForecastPayload,
  RadarPayload,
  SavedLocation,
} from './types/weather';
import {
  formatLongDateInZone,
  formatTimeInZone,
  getApiBase,
  loadSavedLocation,
  saveLocation,
  syncLocationToUrl,
} from './types/weather';

const AUTO_REFRESH_SECONDS = 5 * 60; // 5 minutes

function formatCountdown(totalSec: number): string {
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatCoordsLabel(lat: number, lon: number): string {
  const latHem = lat >= 0 ? 'N' : 'S';
  const lonHem = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(2)}° ${latHem}, ${Math.abs(lon).toFixed(2)}° ${lonHem}`;
}

export default function App() {
  const [location, setLocation] = useState<SavedLocation>(() => loadSavedLocation());
  const [languagePreference, setLanguagePreference] = useState<string>(() =>
    loadLanguagePreference(),
  );
  const [isSettingsOpen, setIsSettingsOpen] = useState<boolean>(false);

  const [radarData, setRadarData] = useState<RadarPayload | null>(null);
  const [radarLoading, setRadarLoading] = useState<boolean>(true);
  const [radarError, setRadarError] = useState<string | null>(null);

  const [forecast, setForecast] = useState<ForecastPayload | null>(null);
  const [forecastLoading, setForecastLoading] = useState<boolean>(true);
  const [forecastError, setForecastError] = useState<string | null>(null);

  const [now, setNow] = useState<Date>(() => new Date());
  const [secondsLeft, setSecondsLeft] = useState<number>(AUTO_REFRESH_SECONDS);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);

  const fetchRadar = useCallback(
    async (forceRefresh = false) => {
      setRadarLoading(true);
      try {
        const apiBase = getApiBase();
        const qs = new URLSearchParams({
          product: 'cappi',
          lat: String(location.lat),
          lon: String(location.lon),
        });
        if (forceRefresh) qs.set('refresh', '1');
        const res = await fetch(`${apiBase}/radar/frames?${qs.toString()}`);
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        const json = (await res.json()) as RadarPayload;
        setRadarData(json);
        setRadarError(null);
      } catch (err) {
        setRadarError(err instanceof Error ? err.message : 'Radar error');
      } finally {
        setRadarLoading(false);
      }
    },
    [location.lat, location.lon],
  );

  const fetchForecast = useCallback(
    async (forceRefresh = false) => {
      setForecastLoading(true);
      try {
        const apiBase = getApiBase();
        const qs = new URLSearchParams({
          lat: String(location.lat),
          lon: String(location.lon),
          name: location.name,
          region: location.region,
          country: location.country,
        });
        if (location.countryCode) qs.set('countryCode', location.countryCode);
        if (forceRefresh) qs.set('refresh', '1');
        const res = await fetch(`${apiBase}/forecast?${qs.toString()}`);
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        const json = (await res.json()) as ForecastPayload;
        setForecast(json);
        setForecastError(null);
        if (json.location.timeZone) {
          setLocation((prev) => {
            const nextTz = json.location.timeZone;
            const nextCc = prev.countryCode || json.location.countryCode || undefined;
            if (prev.timeZone === nextTz && prev.countryCode === nextCc) return prev;
            const updated = { ...prev, timeZone: nextTz, countryCode: nextCc };
            saveLocation(updated);
            return updated;
          });
        }
      } catch (err) {
        setForecastError(
          err instanceof Error ? err.message : 'Forecast error',
        );
      } finally {
        setForecastLoading(false);
      }
    },
    [
      location.lat,
      location.lon,
      location.name,
      location.region,
      location.country,
      location.countryCode,
    ],
  );

  const refreshAll = useCallback(
    async (forceRefresh = false) => {
      setIsRefreshing(true);
      await Promise.all([
        fetchRadar(forceRefresh),
        fetchForecast(forceRefresh),
      ]);
      setSecondsLeft(AUTO_REFRESH_SECONDS);
      setIsRefreshing(false);
    },
    [fetchForecast, fetchRadar],
  );

  const activeTimeZone =
    (forecast &&
    Math.abs(forecast.location.lat - location.lat) < 0.001 &&
    Math.abs(forecast.location.lon - location.lon) < 0.001
      ? forecast.location.timeZone
      : undefined) ||
    location.timeZone ||
    'Europe/Prague';

  const { locale, pack: langPack } = resolveLocaleForLocation({
    countryCode: location.countryCode || forecast?.location.countryCode,
    timeZone: activeTimeZone,
    region: location.region,
    preference: languagePreference,
  });

  // Sync page title, <html lang>, and URL params with saved location and resolved locale
  useEffect(() => {
    document.title = `TomatPlay Meteo — ${location.name}`;
    document.documentElement.lang = locale;
    syncLocationToUrl(location);
  }, [location, locale]);

  // Localize place name, region, and country into the resolved locale
  useEffect(() => {
    if (location.isCustomName || location.nameLocale === locale) return;

    const controller = new AbortController();
    const apiBase = getApiBase();
    const qs = new URLSearchParams({
      lat: String(location.lat),
      lon: String(location.lon),
      name: location.name,
      lang: locale,
    });
    if (location.osmKey) qs.set('osmKey', location.osmKey);

    void (async () => {
      try {
        const res = await fetch(`${apiBase}/locations/localize?${qs.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const json = (await res.json()) as {
          location?: {
            osmKey?: string;
            name: string;
            region: string;
            country: string;
            countryCode?: string;
          } | null;
        };
        if (controller.signal.aborted) return;

        setLocation((prev) => {
          if (
            prev.lat !== location.lat ||
            prev.lon !== location.lon ||
            prev.isCustomName
          ) {
            return prev;
          }
          const localized = json.location;
          const updated: SavedLocation = localized
            ? {
                ...prev,
                name: localized.name || prev.name,
                region: localized.region || prev.region,
                country: localized.country || prev.country,
                countryCode: localized.countryCode || prev.countryCode,
                osmKey: localized.osmKey || prev.osmKey,
                nameLocale: locale,
              }
            : {
                ...prev,
                nameLocale: locale,
              };
          saveLocation(updated);
          return updated;
        });
      } catch {
        // Ignore abort/network errors on background name localization
      }
    })();

    return () => controller.abort();
  }, [
    location.lat,
    location.lon,
    location.name,
    location.osmKey,
    location.nameLocale,
    location.isCustomName,
    locale,
  ]);

  // Initial load + reload when saved location changes
  useEffect(() => {
    void refreshAll(false);
  }, [refreshAll]);

  // 1-second tick for live clock and 5-minute automatic refresh countdown
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          void refreshAll(true);
          return AUTO_REFRESH_SECONDS;
        }
        return prev - 1;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const handleSaveLocation = (
    nextLocation: SavedLocation,
    nextLangPreference: string,
  ) => {
    saveLocation(nextLocation);
    saveLanguagePreference(nextLangPreference);
    setLocation(nextLocation);
    setLanguagePreference(nextLangPreference);
    setIsSettingsOpen(false);
  };

  const { ui } = langPack;
  const formattedClock = formatTimeInZone(now, activeTimeZone, locale);

  return (
    <div className="h-dvh w-screen overflow-hidden flex flex-col bg-[#090D16] text-slate-100">
      {/* Top Bar: Clean 3-zone single-row contract */}
      <header className="h-12 shrink-0 px-4 border-b border-slate-800/90 bg-[#090D16] flex items-center justify-between gap-4">
        <a
          href="/meteo"
          onClick={(e) => {
            e.preventDefault();
          }}
          className="text-sm sm:text-base font-bold tracking-tight text-white whitespace-nowrap shrink-0"
        >
          TomatPlay Meteo v.1.0
        </a>

        <div className="hidden sm:flex items-center gap-2 text-sm text-slate-300 whitespace-nowrap truncate min-w-0">
          <span className="font-semibold text-white">{location.name}</span>
          {forecast && forecast.location.elevation > 0 && (
            <>
              <span className="text-slate-500" aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-200">
                {forecast.location.elevation} {ui.elevationUnit}
              </span>
            </>
          )}
          {location.region && (
            <>
              <span className="text-slate-500" aria-hidden="true">·</span>
              <span>{location.region}</span>
            </>
          )}
          <span className="text-slate-500 hidden md:inline" aria-hidden="true">·</span>
          <span className="font-mono tabular-nums text-slate-300 hidden md:inline">
            {formatCoordsLabel(location.lat, location.lon)}
          </span>
        </div>

        <div className="flex items-center gap-2 sm:gap-2.5 shrink-0">
          <div className="hidden sm:flex items-center gap-2 text-xs text-slate-400 font-mono tabular-nums whitespace-nowrap mr-0.5">
            <span className="font-bold text-white">
              {ui.hoursSuffix ? `${formattedClock} ${ui.hoursSuffix}` : formattedClock}
            </span>
            <span aria-hidden="true">·</span>
            <span className="hidden md:inline font-bold text-white">
              {formatLongDateInZone(now, activeTimeZone, locale)}
            </span>
            <span className="hidden md:inline" aria-hidden="true">·</span>
            <span>
              {ui.updatingIn} {formatCountdown(secondsLeft)}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void refreshAll(true)}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-sky-400' : 'text-slate-300'}`}
            />
            <span>{ui.refresh}</span>
          </button>

          <button
            type="button"
            onClick={() => setIsSettingsOpen(true)}
            title={`${ui.settingsTitle} (${location.name})`}
            aria-label={ui.settingsAriaLabel}
            className="inline-flex items-center justify-center p-1.5 rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 hover:text-white transition-colors shrink-0 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split Workspace: Locked 3:1 (3/4 left radar, 1/4 right forecast) scaling dynamically */}
      <main className="flex-1 min-h-0 grid grid-cols-1 md:grid-cols-[3fr_1fr] overflow-y-auto md:overflow-hidden">
        <div className="h-[58dvh] md:h-full min-h-0 min-w-0">
          <RadarMapPanel
            location={location}
            timeZone={activeTimeZone}
            langPack={langPack}
            radarData={radarData}
            loading={radarLoading}
            error={radarError}
            currentTemp={forecast?.current.temp ?? null}
            onRetry={() => void fetchRadar(true)}
          />
        </div>

        <div className="min-h-[42dvh] md:h-full md:min-h-0 min-w-0">
          <ForecastSidebar
            forecast={forecast}
            langPack={langPack}
            radarSourceLabel={radarData?.mode === 'rainviewer' ? 'RainViewer' : 'ČHMÚ'}
            loading={forecastLoading}
            error={forecastError}
            onRetry={() => void fetchForecast(true)}
          />
        </div>
      </main>

      <LocationSettingsModal
        isOpen={isSettingsOpen}
        currentLocation={location}
        languagePreference={languagePreference}
        langPack={langPack}
        onClose={() => setIsSettingsOpen(false)}
        onSave={handleSaveLocation}
      />
    </div>
  );
}
