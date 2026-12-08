import React from 'react';
import {
  Wind,
  Droplets,
  Snowflake,
  AlertCircle,
} from 'lucide-react';
import type { LanguagePack } from '../i18n/translations';
import type { ForecastPayload } from '../types/weather';
import {
  describeYrSymbol,
  formatDayDateInZone,
  formatTimeInZone,
  windDirectionLabel,
} from '../types/weather';
import { WeatherIcon } from './WeatherIcon';

interface ForecastSidebarProps {
  forecast: ForecastPayload | null;
  langPack: LanguagePack;
  radarSourceLabel?: string;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
}

export const ForecastSidebar: React.FC<ForecastSidebarProps> = ({
  forecast,
  langPack,
  radarSourceLabel = 'ČHMÚ',
  loading,
  error,
  onRetry,
}) => {
  const { ui, locale, windDirs, symbols } = langPack;

  if (loading && !forecast) {
    return (
      <aside
        aria-label={ui.forecastAriaLabel}
        className="flex flex-col h-full w-full min-w-0 bg-[#0D1320] p-4 gap-4"
      >
        <div className="h-24 rounded-lg bg-slate-800/50 animate-pulse" />
        <div className="flex-1 rounded-lg bg-slate-800/40 animate-pulse" />
        <div className="h-36 rounded-lg bg-slate-800/40 animate-pulse" />
      </aside>
    );
  }

  if (error && !forecast) {
    return (
      <aside
        aria-label={ui.forecastAriaLabel}
        className="flex flex-col items-center justify-center h-full w-full min-w-0 bg-[#0D1320] p-6 text-center"
      >
        <AlertCircle className="w-6 h-6 text-amber-400 mb-2" />
        <p className="text-sm font-medium text-slate-100">
          {ui.forecastErrorTitle}
        </p>
        <p className="text-xs text-slate-400 mt-1">{error}</p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-4 px-4 py-2 text-xs font-medium bg-sky-500 hover:bg-sky-400 text-slate-950 rounded-md transition-colors cursor-pointer"
        >
          {ui.retry}
        </button>
      </aside>
    );
  }

  if (!forecast) return null;

  const { current, days } = forecast;
  const timeZone = forecast.location.timeZone || 'Europe/Prague';

  const phaseLabel =
    current.precipPhase === 'snow'
      ? ui.snowfallLabel
      : current.precipPhase === 'sleet'
        ? ui.mixedLabel
        : ui.rainLabel;

  const currentMs = new Date(current.time).getTime();
  const next12Hours = days
    .flatMap((d) => d.hourly)
    .filter((pt) => new Date(pt.time).getTime() >= currentMs)
    .slice(0, 12);

  const windKmhCurrent = (current.windSpeed * 3.6).toFixed(1);
  const dayTitleForIdx = (idx: number) =>
    idx === 0 ? ui.today : idx === 1 ? ui.tomorrow : ui.dayAfter;

  return (
    <aside
      aria-label={ui.forecastAriaLabel}
      className="flex flex-col h-full w-full min-w-0 bg-[#0D1320] overflow-hidden"
    >
      {/* Top Half-Split Current Conditions */}
      <div className="shrink-0 px-4 py-3.5 border-b border-slate-800/90 grid grid-cols-2 gap-3 items-center">
        {/* Left Half: Weather Icon, Temperature & Current Condition */}
        <div className="flex items-center gap-2.5 min-w-0">
          <WeatherIcon symbolCode={current.symbolCode} size={38} className="shrink-0" />
          <div className="min-w-0">
            <div className="font-mono tabular-nums text-2xl sm:text-3xl font-semibold text-white leading-none whitespace-nowrap">
              {current.temp > 0 ? `+${current.temp.toFixed(1)}` : current.temp.toFixed(1)}
              <span className="text-sm font-normal text-slate-400 ml-0.5">°C</span>
            </div>
            <p className="text-xs text-slate-300 mt-1 truncate">
              {describeYrSymbol(current.symbolCode, symbols, ui.cloudyFallback)}
            </p>
          </div>
        </div>

        {/* Right Half: Stacked Precipitation & Wind (km/h) */}
        <div className="flex flex-col gap-2 pl-3 border-l border-slate-800/80 min-w-0 text-xs">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-slate-400">
              {current.precipPhase === 'snow' ? (
                <Snowflake className="w-3.5 h-3.5 text-sky-300 shrink-0" />
              ) : (
                <Droplets className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              )}
              <span className="truncate">{phaseLabel}</span>
            </div>
            <div className="font-mono tabular-nums text-slate-100 font-medium mt-0.5 whitespace-nowrap">
              {current.precip1h.toFixed(1)} mm/h
            </div>
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-slate-400">
              <Wind className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <span className="truncate">{ui.windLabel}</span>
            </div>
            <div className="font-mono tabular-nums text-slate-100 font-medium mt-0.5 whitespace-nowrap">
              {windKmhCurrent} km/h {windDirectionLabel(current.windDir, windDirs)}
            </div>
          </div>
        </div>
      </div>

      {/* Next 12 Hours Hourly Forecast */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden border-b border-slate-800/90">
        <div className="shrink-0 px-4 py-2 flex items-center justify-between text-[11px] text-slate-400 border-b border-slate-800/60 bg-[#0B101B]">
          <span className="font-semibold text-slate-200">
            {ui.hourlyTitle}
          </span>
          <span className="font-mono tabular-nums">°C · mm · km/h</span>
        </div>

        <div className="flex-1 overflow-y-auto meteo-scroll px-4 divide-y divide-slate-800/50">
          {next12Hours.map((pt) => (
            <div
              key={pt.time}
              className="py-1.5 flex items-center justify-between gap-2 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-mono tabular-nums text-slate-400 w-12 shrink-0">
                  {formatTimeInZone(pt.time, timeZone, locale)}
                </span>
                <WeatherIcon symbolCode={pt.symbolCode} size={18} className="shrink-0" />
                <span className="text-slate-300 truncate text-[11px]">
                  {describeYrSymbol(pt.symbolCode, symbols, ui.cloudyFallback)}
                </span>
              </div>

              <div className="flex items-center gap-2.5 shrink-0 font-mono tabular-nums">
                <span
                  className={`text-[11px] w-11 text-right ${
                    pt.precip > 0
                      ? pt.isSnowLikely
                        ? 'text-sky-200 font-medium'
                        : 'text-sky-400 font-medium'
                      : 'text-slate-500'
                  }`}
                >
                  {pt.precip > 0 ? `${pt.precip.toFixed(1)}mm` : '0.0'}
                </span>
                <span className="text-[11px] text-slate-400 w-11 text-right hidden sm:inline">
                  {Math.round(pt.windSpeed * 3.6)} km/h
                </span>
                <span className="text-xs font-medium text-slate-100 w-9 text-right">
                  {pt.temp > 0 ? `+${pt.temp.toFixed(0)}` : pt.temp.toFixed(0)}°
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 3-Day Summary Forecast */}
      <div className="shrink-0 px-4 py-3">
        <div className="flex items-center justify-between mb-1.5">
          <h3 className="text-xs font-semibold tracking-wide text-slate-300">
            {ui.threeDayTitle}
          </h3>
          <span className="text-[11px] text-slate-500">yr.no</span>
        </div>

        <div className="flex flex-col divide-y divide-slate-800/70">
          {days.map((day, idx) => {
            const hasSnow = day.snowTotal >= 0.2;
            return (
              <div
                key={day.date}
                className="w-full flex items-center justify-between gap-2 py-2 text-slate-200"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <WeatherIcon symbolCode={day.dominantSymbol} size={24} className="shrink-0" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold leading-tight truncate">
                      {dayTitleForIdx(idx)}
                    </div>
                    <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                      {formatDayDateInZone(day.date, locale)}
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-right">
                    <div className="flex items-center justify-end gap-1 font-mono tabular-nums text-[11px] text-sky-300">
                      {hasSnow && <Snowflake className="w-3 h-3 shrink-0" />}
                      <span>{day.precipTotal.toFixed(1)} mm</span>
                    </div>
                    <div className="font-mono tabular-nums text-[10px] text-slate-500">
                      {Math.round(day.maxWind * 3.6)} km/h
                    </div>
                  </div>

                  <div className="font-mono tabular-nums text-xs font-medium text-right w-[64px]">
                    <span className="text-slate-100">{Math.round(day.tempMax)}°</span>
                    <span className="text-slate-600 mx-1">/</span>
                    <span className="text-slate-400">{Math.round(day.tempMin)}°</span>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Clean Source Attribution */}
      <footer className="shrink-0 px-4 py-2 border-t border-slate-800/90 bg-[#090D16] flex items-center justify-between text-[11px] text-slate-500">
        <span className="truncate">
          {ui.dataLabel}: yr.no (MET Norway) · {radarSourceLabel}
        </span>
        <span className="font-mono tabular-nums shrink-0">
          {formatTimeInZone(forecast.updatedAt, timeZone, locale)}
        </span>
      </footer>
    </aside>
  );
};
