import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import {
  Play,
  Pause,
  ChevronLeft,
  ChevronRight,
  History,
  Sparkles,
  AlertCircle,
  LocateFixed,
} from 'lucide-react';
import type { LanguagePack } from '../i18n/translations';
import type {
  RadarFrame,
  RadarPayload,
  SavedLocation,
} from '../types/weather';
import {
  formatOffsetMinutes,
  formatTimeInZone,
  getApiBase,
} from '../types/weather';

const DEFAULT_ZOOM = 7;

const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; OpenStreetMap contributors';

const LAYER_OPACITY = 1;

function createStationMarkerElement(label: string): HTMLDivElement {
  const wrapper = document.createElement('div');
  wrapper.style.position = 'relative';
  wrapper.style.display = 'flex';
  wrapper.style.alignItems = 'center';
  wrapper.style.gap = '6px';
  wrapper.style.transform = 'translate(-7px,-7px)';

  const outerDot = document.createElement('div');
  outerDot.style.width = '14px';
  outerDot.style.height = '14px';
  outerDot.style.borderRadius = '9999px';
  outerDot.style.background = '#0f172a';
  outerDot.style.border = '2px solid #38bdf8';
  outerDot.style.display = 'flex';
  outerDot.style.alignItems = 'center';
  outerDot.style.justifyContent = 'center';
  outerDot.style.boxShadow = '0 0 0 2px rgba(15,23,42,0.75)';

  const innerDot = document.createElement('div');
  innerDot.style.width = '4px';
  innerDot.style.height = '4px';
  innerDot.style.borderRadius = '9999px';
  innerDot.style.background = '#f8fafc';
  outerDot.appendChild(innerDot);

  const textSpan = document.createElement('span');
  textSpan.style.fontFamily = "'Plus Jakarta Sans',sans-serif";
  textSpan.style.fontSize = '11px';
  textSpan.style.fontWeight = '600';
  textSpan.style.color = '#f8fafc';
  textSpan.style.background = 'rgba(9,13,22,0.82)';
  textSpan.style.padding = '2px 6px';
  textSpan.style.borderRadius = '4px';
  textSpan.style.border = '1px solid rgba(51,65,85,0.8)';
  textSpan.style.whiteSpace = 'nowrap';
  textSpan.textContent = label;

  wrapper.appendChild(outerDot);
  wrapper.appendChild(textSpan);
  return wrapper;
}

interface RadarMapPanelProps {
  location: SavedLocation;
  timeZone: string;
  langPack: LanguagePack;
  radarData: RadarPayload | null;
  loading: boolean;
  error: string | null;
  currentTemp: number | null;
  onRetry: () => void;
}

export const RadarMapPanel: React.FC<RadarMapPanelProps> = ({
  location,
  timeZone,
  langPack,
  radarData,
  loading,
  error,
  currentTemp,
  onRetry,
}) => {
  const { ui, locale, precipLabels } = langPack;
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const cloudLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const radarLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const locationLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const lastLocationKeyRef = useRef<string>(`${location.lat},${location.lon}`);
  const cloudOverlaysRef = useRef<Map<string, L.ImageOverlay>>(new Map());
  const overlaysRef = useRef<Map<string, L.ImageOverlay | L.TileLayer>>(new Map());

  const [activeIndex, setActiveIndex] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [speedMultiplier, setSpeedMultiplier] = useState<1 | 2>(1);

  const frames: RadarFrame[] = radarData?.frames ?? [];
  const activeFrame: RadarFrame | null = frames[activeIndex] ?? null;
  const precipPhase: 'rain' | 'snow' =
    currentTemp !== null && currentTemp <= 1.5 ? 'snow' : 'rain';

  // Initialize Leaflet map once
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container || mapRef.current) return;

    const initialCoords: [number, number] = [location.lat, location.lon];

    const map = L.map(container, {
      center: initialCoords,
      zoom: DEFAULT_ZOOM,
      minZoom: 4,
      maxZoom: 14,
      zoomControl: false,
      attributionControl: true,
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    const baseLayer = L.tileLayer(OSM_TILE_URL, {
      attribution: OSM_ATTRIBUTION,
      maxZoom: 18,
    }).addTo(map);

    const cloudGroup = L.layerGroup().addTo(map);
    const radarGroup = L.layerGroup().addTo(map);
    const locationGroup = L.layerGroup().addTo(map);

    mapRef.current = map;
    baseLayerRef.current = baseLayer;
    cloudLayerGroupRef.current = cloudGroup;
    radarLayerGroupRef.current = radarGroup;
    locationLayerGroupRef.current = locationGroup;

    // ResizeObserver ensures map fits container cleanly at any monitor dimension
    const resizeObs = new ResizeObserver(() => {
      map.invalidateSize({ animate: false });
    });
    resizeObs.observe(container);

    return () => {
      resizeObs.disconnect();
      map.remove();
      mapRef.current = null;
      baseLayerRef.current = null;
      cloudLayerGroupRef.current = null;
      radarLayerGroupRef.current = null;
      locationLayerGroupRef.current = null;
      cloudOverlaysRef.current.clear();
      overlaysRef.current.clear();
    };
  }, []);

  // Update distance rings, station marker, and center when saved location changes
  useEffect(() => {
    const map = mapRef.current;
    const locationGroup = locationLayerGroupRef.current;
    if (!map || !locationGroup) return;

    const coords: [number, number] = [location.lat, location.lon];
    locationGroup.clearLayers();

    // Subtle distance rings around selected station (25 km & 50 km)
    L.circle(coords, {
      radius: 25000,
      color: '#64748b',
      weight: 1,
      opacity: 0.35,
      dashArray: '4 6',
      fill: false,
      interactive: false,
    }).addTo(locationGroup);

    L.circle(coords, {
      radius: 50000,
      color: '#64748b',
      weight: 1,
      opacity: 0.22,
      dashArray: '4 6',
      fill: false,
      interactive: false,
    }).addTo(locationGroup);

    const stationIcon = L.divIcon({
      className: 'travnik-station-marker',
      html: createStationMarkerElement(location.name),
      iconSize: [90, 22],
      iconAnchor: [0, 0],
    });

    L.marker(coords, {
      icon: stationIcon,
      zIndexOffset: 500,
      interactive: false,
    }).addTo(locationGroup);

    const nextKey = `${location.lat},${location.lon}`;
    if (lastLocationKeyRef.current !== nextKey) {
      lastLocationKeyRef.current = nextKey;
      map.flyTo(coords, Math.max(map.getZoom(), DEFAULT_ZOOM), { duration: 0.65 });
    }
  }, [location]);

  // Preload cloud + radar overlays whenever radarData updates
  useEffect(() => {
    const cloudGroup = cloudLayerGroupRef.current;
    const radarGroup = radarLayerGroupRef.current;
    if (!cloudGroup || !radarGroup || !radarData || radarData.frames.length === 0) return;

    const apiBase = getApiBase();
    const bounds = radarData.bounds;
    const cloudBounds = radarData.cloudBounds || bounds;

    // Clear old overlays
    cloudGroup.clearLayers();
    radarGroup.clearLayers();
    cloudOverlaysRef.current.clear();
    overlaysRef.current.clear();

    const uniqueCloudPaths = new Set<string>();
    for (const frame of radarData.frames) {
      if (frame.cloudTilePath) {
        uniqueCloudPaths.add(frame.cloudTilePath);
      }
    }

    for (const cloudPath of uniqueCloudPaths) {
      const url = `${apiBase}/${cloudPath}`;
      const preImg = new Image();
      preImg.src = url;

      const cloudOverlay = L.imageOverlay(url, cloudBounds, {
        opacity: 0,
        interactive: false,
        crossOrigin: 'anonymous',
      });
      cloudOverlay.addTo(cloudGroup);
      cloudOverlaysRef.current.set(cloudPath, cloudOverlay);
    }

    for (const frame of radarData.frames) {
      if (radarData.mode === 'rainviewer' && frame.xyzTemplate) {
        const tileLayer = L.tileLayer(`${apiBase}/${frame.xyzTemplate}`, {
          opacity: 0,
          maxNativeZoom: 7,
          maxZoom: 14,
          zIndex: 250,
          crossOrigin: 'anonymous',
        });
        tileLayer.addTo(radarGroup);
        overlaysRef.current.set(frame.id, tileLayer);
      } else {
        const sep = frame.tilePath.includes('?') ? '&' : '?';
        const url = `${apiBase}/${frame.tilePath}${sep}phase=${precipPhase}`;
        const preImg = new Image();
        preImg.src = url;

        const overlay = L.imageOverlay(url, bounds, {
          opacity: 0,
          interactive: false,
          crossOrigin: 'anonymous',
        });
        overlay.addTo(radarGroup);
        overlaysRef.current.set(frame.id, overlay);
      }
    }

    const nowIdx = radarData.frames.findIndex((f) => f.offsetMinutes === 0);
    const lastHistoryIdx = radarData.frames.reduce(
      (acc, f, idx) => (f.type === 'history' ? idx : acc),
      0,
    );
    setActiveIndex(nowIdx >= 0 ? nowIdx : lastHistoryIdx);
  }, [radarData, precipPhase]);

  // Toggle visible cloud + radar frame (instantaneous, zero flicker)
  useEffect(() => {
    if (!frames.length) return;
    const currentFrame = frames[activeIndex];
    const currentId = currentFrame?.id;
    const currentCloudPath = currentFrame?.cloudTilePath ?? null;
    const activeRadarOpacity = radarData?.mode === 'rainviewer' ? 0.85 : LAYER_OPACITY;

    for (const [cloudPath, overlay] of cloudOverlaysRef.current.entries()) {
      overlay.setOpacity(cloudPath === currentCloudPath ? LAYER_OPACITY : 0);
    }

    for (const [id, overlay] of overlaysRef.current.entries()) {
      overlay.setOpacity(id === currentId ? activeRadarOpacity : 0);
    }
  }, [activeIndex, frames, radarData?.mode]);

  // Continuous loop animation
  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;

    const intervalMs = speedMultiplier === 2 ? 220 : 420;
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => {
        const next = prev + 1;
        return next >= frames.length ? 0 : next;
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [isPlaying, frames.length, speedMultiplier]);

  const getNowFrameIndex = () => {
    const exactNow = frames.findIndex((f) => f.offsetMinutes === 0);
    if (exactNow >= 0) return exactNow;
    for (let i = frames.length - 1; i >= 0; i--) {
      if (frames[i].type === 'history') return i;
    }
    return 0;
  };

  const handleTogglePlay = () => {
    if (isPlaying) {
      setIsPlaying(false);
      setActiveIndex(getNowFrameIndex());
    } else {
      setIsPlaying(true);
    }
  };

  const handleStep = (delta: number) => {
    if (!frames.length) return;
    setIsPlaying(false);
    setActiveIndex((prev) => (prev + delta + frames.length) % frames.length);
  };

  const precipPhaseText =
    currentTemp === null
      ? ui.precipAndSnow
      : currentTemp <= 1.0
        ? `${ui.snowLikely} (${currentTemp.toFixed(1)} °C)`
        : currentTemp <= 2.8
          ? `${ui.mixedPrecip} (${currentTemp.toFixed(1)} °C)`
          : `${ui.rainWithTemp} (${currentTemp.toFixed(1)} °C)`;

  return (
    <section
      aria-label={ui.radarAriaLabel}
      className="relative flex flex-col h-full w-full min-w-0 bg-[#0B1120] border-b md:border-b-0 md:border-r border-slate-800/90 overflow-hidden"
    >
      {/* Map Viewport */}
      <div className="relative flex-1 min-h-0 w-full">
        <div ref={mapContainerRef} className="absolute inset-0 z-0" />

        {/* Top-Right Map Control: Center map to saved location */}
        <button
          type="button"
          onClick={() => {
            mapRef.current?.flyTo([location.lat, location.lon], DEFAULT_ZOOM, {
              duration: 0.65,
            });
          }}
          title={`${ui.centerLocation} (${location.name})`}
          aria-label={`${ui.centerLocation} (${location.name})`}
          className="pointer-events-auto absolute top-3 right-3 z-[450] inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#090D16]/90 backdrop-blur-md border border-slate-800 hover:bg-slate-800 hover:border-slate-700 text-xs font-medium text-slate-200 hover:text-white shadow-sm transition-colors cursor-pointer"
        >
          <LocateFixed className="w-3.5 h-3.5 text-sky-400 shrink-0" />
          <span>{ui.centerButton}</span>
        </button>

        {/* Bottom-Left HUD: Cloud vs Rain/Snow Symbols & Storm Intensity Legend */}
        <div className="pointer-events-auto absolute bottom-3 left-3 z-[450] hidden sm:flex items-center gap-3 rounded-lg bg-[#090D16]/90 backdrop-blur-md border border-slate-800 px-3 py-2">
          <div className="flex items-start gap-3 pr-3 border-r border-slate-800 text-[10px] text-slate-300 leading-tight whitespace-nowrap">
            <div className="flex flex-col items-center gap-1">
              <span className="inline-block h-5 w-8 rounded-sm border border-slate-500/70 cloud-gradient-bar" />
              <span>{ui.cloudOnly}</span>
            </div>
            <div className="flex flex-col items-center gap-1">
              <span
                className="inline-flex h-5 w-9 rounded-sm border border-[#312e81] bg-[#2563eb] items-center justify-center"
                aria-hidden="true"
              >
                <svg viewBox="0 0 24 14" className="w-6 h-3.5 text-white" fill="none">
                  <path
                    d="M6.5 11.5L9.5 2.5M11 11.5L14 2.5M15.5 11.5L18.5 2.5"
                    stroke="currentColor"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span className="font-medium text-sky-200">{ui.rainLabel}</span>
            </div>
            <div className="flex flex-col items-center gap-1">
              <span
                className="inline-flex h-5 w-9 rounded-sm border border-[#312e81] bg-[#2563eb] items-center justify-center"
                aria-hidden="true"
              >
                <svg viewBox="0 0 28 14" className="w-7 h-3.5 text-white" fill="none">
                  <path
                    d="M5 3.5V10.5M2 5.2L8 8.8M8 5.2L2 8.8"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                  <path
                    d="M14 3.5V10.5M11 5.2L17 8.8M17 5.2L11 8.8"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                  <path
                    d="M23 3.5V10.5M20 5.2L26 8.8M26 5.2L20 8.8"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span className="font-medium text-sky-200">{ui.snowLabel}</span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-4 text-[11px] text-slate-200">
              <span className="font-semibold">{ui.stormIntensity}</span>
              <span className="text-slate-400 font-mono tabular-nums">
                {precipPhaseText}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <div className="h-2.5 w-full rounded-sm precip-gradient-bar" />
              <div className="grid grid-cols-4 gap-2 text-[10px] text-slate-300 leading-tight">
                {precipLabels.map((label, idx) => (
                  <span
                    key={label}
                    className={`whitespace-nowrap ${
                      idx === 0
                        ? 'text-left'
                        : idx === precipLabels.length - 1
                          ? 'text-right'
                          : 'text-center'
                    }`}
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Error overlay */}
        {error && !radarData && (
          <div className="absolute inset-0 z-[500] flex items-center justify-center bg-[#090D16]/85 backdrop-blur-sm p-6">
            <div className="max-w-sm rounded-lg border border-slate-800 bg-[#111827] p-5 text-center">
              <AlertCircle className="w-6 h-6 text-amber-400 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-100">
                {ui.radarErrorTitle}
              </p>
              <p className="text-xs text-slate-400 mt-1">{error}</p>
              <button
                type="button"
                onClick={onRetry}
                className="mt-4 px-4 py-2 text-xs font-medium bg-sky-500 hover:bg-sky-400 text-slate-950 rounded-md transition-colors cursor-pointer"
              >
                {ui.retry}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Bottom Timeline & Playback Controls */}
      <div className="shrink-0 bg-[#0D1320] border-t border-slate-800 px-3 sm:px-4 py-2.5">
        <div className="flex items-center gap-2 sm:gap-3">
          {/* Transport controls */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => handleStep(-1)}
              disabled={frames.length === 0}
              aria-label={ui.prevFrameAria}
              className="h-10 w-8 flex items-center justify-center rounded-md border border-slate-800 bg-slate-900/80 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={handleTogglePlay}
              disabled={frames.length === 0}
              className={`h-10 px-3.5 flex items-center gap-2 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 ${
                isPlaying
                  ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                  : 'bg-sky-500 text-slate-950 hover:bg-sky-400'
              }`}
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5 fill-current" />
                  <span>{ui.pause}</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{ui.play}</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleStep(1)}
              disabled={frames.length === 0}
              aria-label={ui.nextFrameAria}
              className="h-10 w-8 flex items-center justify-center rounded-md border border-slate-800 bg-slate-900/80 text-slate-300 hover:text-white hover:border-slate-700 disabled:opacity-40 transition-colors cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setSpeedMultiplier((s) => (s === 1 ? 2 : 1))}
              title={ui.animSpeedTitle}
              className="h-10 px-2.5 hidden sm:flex items-center justify-center rounded-md border border-slate-800 bg-slate-900/80 font-mono tabular-nums text-xs font-medium text-slate-300 hover:text-white hover:border-slate-700 transition-colors cursor-pointer"
            >
              {speedMultiplier}×
            </button>
          </div>

          {/* Combined History + Forecast Timeline Scrubber */}
          <div className="flex-1 min-w-0 flex flex-col gap-1">
            {/* Active frame indicator + History/Forecast labels above scrubber */}
            <div className="flex items-center justify-between gap-2 text-[11px] leading-none">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium text-sky-400 whitespace-nowrap">
                  {ui.historyLabel}
                </span>
                {frames.length > 0 && (
                  <span className="hidden lg:inline font-mono tabular-nums text-slate-500">
                    {formatTimeInZone(frames[0].timestamp, timeZone, locale)}
                  </span>
                )}
              </div>

              {activeFrame ? (
                <div className="flex items-center gap-1.5 font-mono tabular-nums whitespace-nowrap">
                  {activeFrame.type === 'forecast' ? (
                    <Sparkles className="w-3 h-3 text-amber-400 shrink-0" />
                  ) : (
                    <History className="w-3 h-3 text-sky-400 shrink-0" />
                  )}
                  <span
                    className={`font-semibold ${
                      activeFrame.type === 'forecast' ? 'text-amber-300' : 'text-sky-300'
                    }`}
                  >
                    {activeFrame.type === 'forecast' ? ui.forecastLabel : ui.observationLabel}
                  </span>
                  <span className="text-slate-500" aria-hidden="true">
                    ·
                  </span>
                  <span className="text-white font-semibold">
                    {formatTimeInZone(activeFrame.timestamp, timeZone, locale)}
                  </span>
                  <span
                    className={
                      activeFrame.type === 'forecast' ? 'text-amber-400' : 'text-sky-400'
                    }
                  >
                    ({formatOffsetMinutes(activeFrame.offsetMinutes, ui.nowLabel)})
                  </span>
                </div>
              ) : loading ? (
                <span className="text-slate-400">{ui.loadingFrames}</span>
              ) : null}

              <div className="flex items-center gap-2 min-w-0">
                {frames.length > 0 && frames[frames.length - 1].type === 'forecast' ? (
                  <>
                    <span className="hidden lg:inline font-mono tabular-nums text-slate-500">
                      {formatTimeInZone(frames[frames.length - 1].timestamp, timeZone, locale)}
                    </span>
                    <span className="font-medium text-amber-400 whitespace-nowrap">
                      {ui.forecastLabel} (+{frames[frames.length - 1].offsetMinutes} min)
                    </span>
                  </>
                ) : frames.length > 0 ? (
                  <span className="font-mono tabular-nums text-slate-400 whitespace-nowrap">
                    {ui.nowLabel} ({formatTimeInZone(frames[frames.length - 1].timestamp, timeZone, locale)})
                  </span>
                ) : null}
              </div>
            </div>

            {/* Interactive bar ticks */}
            <div
              className="flex items-center gap-[2px] h-6"
              role="slider"
              aria-label={ui.timelineAriaLabel}
              aria-valuemin={0}
              aria-valuemax={Math.max(0, frames.length - 1)}
              aria-valuenow={activeIndex}
            >
              {frames.length === 0 ? (
                <div className="h-2.5 w-full rounded bg-slate-800/80" />
              ) : (
                frames.map((frame, idx) => {
                  const isActive = idx === activeIndex;
                  const isForecast = frame.type === 'forecast';
                  return (
                    <button
                      key={frame.id}
                      type="button"
                      onClick={() => {
                        setIsPlaying(false);
                        setActiveIndex(idx);
                      }}
                      title={`${formatTimeInZone(frame.timestamp, timeZone, locale)} (${formatOffsetMinutes(frame.offsetMinutes, ui.nowLabel)})`}
                      className="flex-1 h-full flex items-center justify-center group cursor-pointer focus:outline-none"
                    >
                      <span
                        className={`block w-full rounded-[2px] transition-all duration-150 ${
                          isActive
                            ? isForecast
                              ? 'h-4 bg-amber-400'
                              : 'h-4 bg-sky-400'
                            : isForecast
                              ? 'h-2 bg-amber-500/40 group-hover:bg-amber-400/75'
                              : 'h-2 bg-sky-500/35 group-hover:bg-sky-400/70'
                        }`}
                      />
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
