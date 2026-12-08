import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  LocateFixed,
  MapPin,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import type { LanguagePack } from '../i18n/translations';
import { LANGUAGE_PACKS } from '../i18n/translations';
import type { LocationSearchResult, SavedLocation } from '../types/weather';
import { DEFAULT_LOCATION, getApiBase } from '../types/weather';

interface LocationSettingsModalProps {
  isOpen: boolean;
  currentLocation: SavedLocation;
  languagePreference: string;
  langPack: LanguagePack;
  onClose: () => void;
  onSave: (location: SavedLocation, languagePreference: string) => void;
}

export const LocationSettingsModal: React.FC<LocationSettingsModalProps> = ({
  isOpen,
  currentLocation,
  languagePreference,
  langPack,
  onClose,
  onSave,
}) => {
  const { ui } = langPack;

  const [query, setQuery] = useState<string>('');
  const [results, setResults] = useState<LocationSearchResult[]>([]);
  const [searching, setSearching] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState<boolean>(false);

  const [name, setName] = useState<string>(currentLocation.name);
  const [region, setRegion] = useState<string>(currentLocation.region);
  const [country, setCountry] = useState<string>(currentLocation.country);
  const [countryCode, setCountryCode] = useState<string>(
    currentLocation.countryCode || '',
  );
  const [osmKey, setOsmKey] = useState<string>(currentLocation.osmKey || '');
  const [nameLocale, setNameLocale] = useState<string>(
    currentLocation.nameLocale || '',
  );
  const [isCustomName, setIsCustomName] = useState<boolean>(
    Boolean(currentLocation.isCustomName),
  );
  const [latInput, setLatInput] = useState<string>(String(currentLocation.lat));
  const [lonInput, setLonInput] = useState<string>(String(currentLocation.lon));
  const [draftLangPref, setDraftLangPref] = useState<string>(languagePreference);
  const [selectedResultId, setSelectedResultId] = useState<string | null>(null);

  const [locating, setLocating] = useState<boolean>(false);
  const [formError, setFormError] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Sync draft state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setName(currentLocation.name);
    setRegion(currentLocation.region);
    setCountry(currentLocation.country);
    setCountryCode(currentLocation.countryCode || '');
    setOsmKey(currentLocation.osmKey || '');
    setNameLocale(currentLocation.nameLocale || '');
    setIsCustomName(Boolean(currentLocation.isCustomName));
    setLatInput(String(currentLocation.lat));
    setLonInput(String(currentLocation.lon));
    setDraftLangPref(languagePreference);
    setQuery('');
    setResults([]);
    setSearchError(null);
    setHasSearched(false);
    setSelectedResultId(null);
    setFormError(null);

    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 50);
    return () => window.clearTimeout(timer);
  }, [isOpen, currentLocation, languagePreference]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const performSearch = async (searchTerm: string) => {
    const trimmed = searchTerm.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setHasSearched(false);
      setSearchError(null);
      return;
    }

    setSearching(true);
    setSearchError(null);
    try {
      const apiBase = getApiBase();
      const res = await fetch(
        `${apiBase}/locations/search?q=${encodeURIComponent(trimmed)}&lang=${encodeURIComponent(langPack.locale)}`,
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      const json = (await res.json()) as { results?: LocationSearchResult[] };
      setResults(json.results ?? []);
      setHasSearched(true);
    } catch (err) {
      setSearchError(
        err instanceof Error ? err.message : ui.errGeoFailed,
      );
      setResults([]);
      setHasSearched(true);
    } finally {
      setSearching(false);
    }
  };

  // Debounced live search when typing
  useEffect(() => {
    if (!isOpen) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setHasSearched(false);
      setSearchError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void performSearch(trimmed);
    }, 380);
    return () => window.clearTimeout(timer);
  }, [query, isOpen]);

  const handleSelectResult = (item: LocationSearchResult) => {
    setSelectedResultId(item.id);
    setName(item.name);
    setRegion(item.region);
    setCountry(item.country);
    setCountryCode(item.countryCode || '');
    setOsmKey(item.osmKey || '');
    setNameLocale(langPack.locale);
    setIsCustomName(false);
    setLatInput(String(item.lat));
    setLonInput(String(item.lon));
    setFormError(null);
  };

  const handleUseCurrentPosition = () => {
    if (!('geolocation' in navigator)) {
      setFormError(ui.errGeoUnsupported);
      return;
    }

    setLocating(true);
    setFormError(null);

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(4));
        const lon = Number(pos.coords.longitude.toFixed(4));
        setLatInput(String(lat));
        setLonInput(String(lon));
        setCountryCode('');
        setOsmKey('');
        setNameLocale('');
        setIsCustomName(false);
        setSelectedResultId(null);

        try {
          const apiBase = getApiBase();
          const res = await fetch(
            `${apiBase}/locations/reverse?lat=${lat}&lon=${lon}&lang=${encodeURIComponent(langPack.locale)}`,
          );
          if (res.ok) {
            const json = (await res.json()) as {
              location?: LocationSearchResult;
            };
            if (json.location) {
              setName(json.location.name);
              setRegion(json.location.region);
              setCountry(json.location.country);
              setCountryCode(json.location.countryCode || '');
              setOsmKey(json.location.osmKey || '');
              setNameLocale(langPack.locale);
              setIsCustomName(false);
            } else {
              setName(ui.myLocation);
              setRegion('');
              setCountry('');
            }
          } else {
            setName(ui.myLocation);
            setRegion('');
            setCountry('');
          }
        } catch {
          setName(ui.myLocation);
          setRegion('');
          setCountry('');
        } finally {
          setLocating(false);
        }
      },
      (err) => {
        setLocating(false);
        if (err.code === err.PERMISSION_DENIED) {
          setFormError(ui.errGeoDenied);
        } else {
          setFormError(ui.errGeoFailed);
        }
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  };

  const handleResetDefault = () => {
    setSelectedResultId(null);
    setName(DEFAULT_LOCATION.name);
    setRegion(DEFAULT_LOCATION.region);
    setCountry(DEFAULT_LOCATION.country);
    setCountryCode(DEFAULT_LOCATION.countryCode || 'CZ');
    setOsmKey(DEFAULT_LOCATION.osmKey || '');
    setNameLocale(DEFAULT_LOCATION.nameLocale || 'cs-CZ');
    setIsCustomName(false);
    setLatInput(String(DEFAULT_LOCATION.lat));
    setLonInput(String(DEFAULT_LOCATION.lon));
    setFormError(null);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    const parsedLat = Number(latInput.replace(',', '.'));
    const parsedLon = Number(lonInput.replace(',', '.'));

    if (!trimmedName) {
      setFormError(ui.errNameRequired);
      return;
    }
    if (!Number.isFinite(parsedLat) || parsedLat < -90 || parsedLat > 90) {
      setFormError(ui.errLatRange);
      return;
    }
    if (!Number.isFinite(parsedLon) || parsedLon < -180 || parsedLon > 180) {
      setFormError(ui.errLonRange);
      return;
    }

    onSave(
      {
        name: trimmedName.slice(0, 80),
        region: region.trim().slice(0, 80),
        country: country.trim().slice(0, 80),
        countryCode: countryCode || undefined,
        osmKey: osmKey || undefined,
        nameLocale: nameLocale || undefined,
        isCustomName: isCustomName || undefined,
        lat: Number(parsedLat.toFixed(4)),
        lon: Number(parsedLon.toFixed(4)),
      },
      draftLangPref,
    );
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[1000] flex items-center justify-center bg-[#05080F]/80 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="location-settings-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border border-slate-800 bg-[#0D1320] text-slate-100 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]"
      >
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-slate-800/90 bg-[#090D16] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <MapPin className="w-4 h-4 text-sky-400 shrink-0" />
            <h2
              id="location-settings-title"
              className="text-sm font-semibold text-white truncate"
            >
              {ui.settingsTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={ui.closeSettingsAria}
            className="p-1 rounded-md text-slate-400 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="p-5 overflow-y-auto meteo-scroll space-y-4">
          {/* Search Input */}
          <div>
            <label
              htmlFor="location-search-input"
              className="block text-xs font-medium text-slate-300 mb-1.5"
            >
              {ui.searchLabel}
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  id="location-search-input"
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void performSearch(query);
                    }
                  }}
                  placeholder={ui.searchPlaceholder}
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-md border border-slate-700 bg-[#090D16] text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-sky-500"
                />
              </div>
              <button
                type="button"
                onClick={() => void performSearch(query)}
                disabled={searching || query.trim().length < 2}
                className="px-3 py-2 text-xs font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-200 disabled:opacity-45 transition-colors cursor-pointer shrink-0"
              >
                {searching ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  ui.searchButton
                )}
              </button>
            </div>

            {/* Quick actions row */}
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleUseCurrentPosition}
                disabled={locating}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-sky-300 transition-colors cursor-pointer disabled:opacity-50"
              >
                {locating ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <LocateFixed className="w-3 h-3" />
                )}
                <span>{ui.myLocation}</span>
              </button>

              <button
                type="button"
                onClick={handleResetDefault}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium rounded-md border border-slate-800 bg-slate-900/70 hover:bg-slate-800 text-slate-300 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{ui.defaultLocation}</span>
              </button>
            </div>
          </div>

          {/* Search Results */}
          {(searching || searchError || hasSearched) && (
            <div className="rounded-lg border border-slate-800 bg-[#090D16] overflow-hidden">
              {searching && results.length === 0 ? (
                <div className="px-3 py-3 text-xs text-slate-400 flex items-center gap-2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                  <span>{ui.searching}</span>
                </div>
              ) : searchError ? (
                <div className="px-3 py-2.5 text-xs text-amber-400">
                  {searchError}
                </div>
              ) : results.length === 0 ? (
                <div className="px-3 py-2.5 text-xs text-slate-400">
                  {ui.noResults}
                </div>
              ) : (
                <div className="max-h-44 overflow-y-auto meteo-scroll divide-y divide-slate-800/70">
                  {results.map((item) => {
                    const isSelected = selectedResultId === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => handleSelectResult(item)}
                        className={`w-full px-3 py-2 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                          isSelected
                            ? 'bg-sky-500/15 text-white'
                            : 'hover:bg-slate-800/60 text-slate-200'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate flex items-center gap-1.5">
                            {isSelected && (
                              <Check className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                            )}
                            <span className="truncate">{item.name}</span>
                            {item.countryCode && (
                              <span className="text-[10px] font-mono text-slate-400 border border-slate-700/80 rounded px-1 py-0 leading-tight">
                                {item.countryCode}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">
                            {item.displayName}
                          </div>
                        </div>
                        <span className="font-mono tabular-nums text-[10px] text-slate-400 shrink-0">
                          {item.lat.toFixed(2)}°, {item.lon.toFixed(2)}°
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Editable Location Form */}
          <form
            id="location-settings-form"
            onSubmit={handleSubmit}
            className="space-y-3 pt-1 border-t border-slate-800/80"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="location-name-input"
                  className="block text-[11px] font-medium text-slate-400 mb-1"
                >
                  {ui.placeNameLabel}
                </label>
                <input
                  id="location-name-input"
                  type="text"
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setIsCustomName(true);
                    setOsmKey('');
                    setNameLocale('');
                  }}
                  maxLength={80}
                  className="w-full px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-[#090D16] text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </div>

              <div>
                <label
                  htmlFor="location-region-input"
                  className="block text-[11px] font-medium text-slate-400 mb-1"
                >
                  {ui.regionLabel}
                </label>
                <input
                  id="location-region-input"
                  type="text"
                  value={region}
                  onChange={(e) => setRegion(e.target.value)}
                  maxLength={80}
                  placeholder={ui.regionPlaceholder}
                  className="w-full px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-[#090D16] text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="location-lat-input"
                  className="block text-[11px] font-medium text-slate-400 mb-1"
                >
                  {ui.latitudeLabel}
                </label>
                <input
                  id="location-lat-input"
                  type="text"
                  inputMode="decimal"
                  value={latInput}
                  onChange={(e) => {
                    setLatInput(e.target.value);
                    setCountryCode('');
                    setOsmKey('');
                    setNameLocale('');
                    setIsCustomName(false);
                  }}
                  className="w-full px-3 py-1.5 text-xs font-mono tabular-nums rounded-md border border-slate-700 bg-[#090D16] text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </div>

              <div>
                <label
                  htmlFor="location-lon-input"
                  className="block text-[11px] font-medium text-slate-400 mb-1"
                >
                  {ui.longitudeLabel}
                </label>
                <input
                  id="location-lon-input"
                  type="text"
                  inputMode="decimal"
                  value={lonInput}
                  onChange={(e) => {
                    setLonInput(e.target.value);
                    setCountryCode('');
                    setOsmKey('');
                    setNameLocale('');
                    setIsCustomName(false);
                  }}
                  className="w-full px-3 py-1.5 text-xs font-mono tabular-nums rounded-md border border-slate-700 bg-[#090D16] text-slate-100 focus:outline-none focus:border-sky-500"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="language-select-input"
                className="block text-[11px] font-medium text-slate-400 mb-1"
              >
                {ui.languageLabel}
              </label>
              <select
                id="language-select-input"
                value={draftLangPref}
                onChange={(e) => setDraftLangPref(e.target.value)}
                className="w-full px-3 py-1.5 text-xs rounded-md border border-slate-700 bg-[#090D16] text-slate-100 focus:outline-none focus:border-sky-500"
              >
                <option value="auto">
                  {ui.languageAuto} ({langPack.displayName})
                </option>
                {Object.entries(LANGUAGE_PACKS).map(([code, lp]) => (
                  <option key={code} value={code}>
                    {lp.displayName}
                  </option>
                ))}
              </select>
            </div>

            {formError && (
              <p className="text-xs text-amber-400">{formError}</p>
            )}
          </form>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3 border-t border-slate-800/90 bg-[#090D16] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-medium rounded-md border border-slate-700 bg-slate-900 hover:bg-slate-800 text-slate-300 transition-colors cursor-pointer"
          >
            {ui.cancel}
          </button>
          <button
            type="submit"
            form="location-settings-form"
            className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 transition-colors cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            <span>{ui.saveLocation}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
