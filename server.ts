import express from 'express';
import type { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import zlib from 'zlib';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const API_ONLY = process.env.API_ONLY === 'true' || process.env.API_ONLY === '1';

// Výchozí místo: Trávník, Cvikov, Liberecký kraj, Česká republika
const DEFAULT_LOCATION = {
  name: 'Trávník',
  region: 'Liberecký kraj',
  country: 'Česká republika',
  countryCode: 'CZ',
  lat: 50.8016,
  lon: 14.6515,
};

// ČHMÚ Open Data radar composite extent (Web Mercator / EPSG:3857)
// [[south, west], [north, east]] per ČHMÚ radar_popis_cz.pdf
const CHMI_BOUNDS: [[number, number], [number, number]] = [
  [48.047, 11.267],
  [51.458, 19.624],
];

const CHMI_BASE = 'https://opendata.chmi.cz/meteorology/weather/radar/composite';
const EUMETSAT_WMS = 'https://view.eumetsat.int/geoserver/ows';
const CLOUD_BOUNDS: [[number, number], [number, number]] = [
  [45.5, 6.5],
  [55.0, 23.5],
];
const YR_USER_AGENT = 'TomatPlayMeteo/1.0 (https://tomatplay.com/meteo; contact@tomatplay.com)';

type RadarProduct = 'cappi' | 'maxz';
type RadarFrameType = 'history' | 'forecast';
type RadarMode = 'chmi' | 'rainviewer';

interface RadarFrame {
  id: string;
  filename: string;
  timestamp: number;
  type: RadarFrameType;
  offsetMinutes: number;
  tilePath: string;
  cloudTilePath: string | null;
  xyzTemplate?: string;
}

interface RadarPayload {
  source: string;
  mode: RadarMode;
  product: RadarProduct;
  bounds: [[number, number], [number, number]];
  cloudBounds: [[number, number], [number, number]];
  generatedAt: string;
  nowTimestamp: number;
  frames: RadarFrame[];
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const radarIndexCache = new Map<RadarProduct, CacheEntry<RadarPayload>>();
let rainviewerIndexCache: CacheEntry<RadarPayload> | null = null;
const rainviewerPathMap = new Map<string, { host: string; path: string }>();
const tileCache = new Map<string, CacheEntry<Buffer>>();
const MAX_TILE_CACHE = 400;

const cloudMotionCache = new Map<string, CacheEntry<{ vx15: number; vy15: number }>>();
let cloudTimesCache: CacheEntry<number[]> | null = null;
const forecastCache = new Map<string, CacheEntry<ForecastPayload>>();
const geocodeCache = new Map<string, CacheEntry<LocationSearchResult[]>>();
const localizeCache = new Map<string, CacheEntry<LocationSearchResult | null>>();

function setTileCache(key: string, buffer: Buffer, ttlMs = 15 * 60 * 1000) {
  if (tileCache.size >= MAX_TILE_CACHE) {
    const oldestKey = tileCache.keys().next().value;
    if (oldestKey) {
      tileCache.delete(oldestKey);
    }
  }
  tileCache.set(key, {
    value: buffer,
    expiresAt: Date.now() + ttlMs,
  });
}

function getTileCache(key: string): Buffer | null {
  const entry = tileCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    tileCache.delete(key);
    return null;
  }
  return entry.value;
}

function parseChmiTimestamp(dateStr: string, timeStr: string): number {
  const year = Number(dateStr.slice(0, 4));
  const month = Number(dateStr.slice(4, 6));
  const day = Number(dateStr.slice(6, 8));
  const hour = Number(timeStr.slice(0, 2));
  const minute = Number(timeStr.slice(2, 4));
  return Date.UTC(year, month - 1, day, hour, minute, 0, 0);
}

/**
 * Minimal pure-TS POSIX/USTAR tar extractor for ČHMÚ 30KB forecast archives.
 * Avoids shelling out or writing temporary files.
 */
function extractPngsFromTar(tarBuffer: Buffer): Array<{ name: string; data: Buffer }> {
  const files: Array<{ name: string; data: Buffer }> = [];
  let offset = 0;

  while (offset + 512 <= tarBuffer.length) {
    const header = tarBuffer.subarray(offset, offset + 512);
    // Empty block signals end of archive
    let isEmpty = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        isEmpty = false;
        break;
      }
    }
    if (isEmpty) break;

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;
    const sizeOctal = header.subarray(124, 136).toString('utf8').replace(/\0.*$/, '').trim();
    const fileSize = sizeOctal ? parseInt(sizeOctal, 8) : 0;
    const typeFlag = header[156];

    offset += 512;

    if (fileSize > 0 && offset + fileSize <= tarBuffer.length) {
      // '0' (48) or '\0' (0) indicates regular file
      if ((typeFlag === 48 || typeFlag === 0) && fullName.endsWith('.png')) {
        const baseName = path.basename(fullName);
        files.push({
          name: baseName,
          data: Buffer.from(tarBuffer.subarray(offset, offset + fileSize)),
        });
      }
    }

    const paddedSize = Math.ceil(fileSize / 512) * 512;
    offset += paddedSize;
  }

  return files;
}

async function fetchText(url: string, timeoutMs = 10000): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': YR_USER_AGENT },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBuffer(url: string, timeoutMs = 10000): Promise<Buffer> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { 'User-Agent': YR_USER_AGENT },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${url}`);
    }
    const arr = await res.arrayBuffer();
    return Buffer.from(arr);
  } finally {
    clearTimeout(timer);
  }
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

type PrecipPhase = 'rain' | 'snow';

// Exact ČHMÚ pacz2gmaps3 reflectivity palette indices (4 dBZ -> 60+ dBZ)
// mapped to normalized intensity t in [0, 1]
const CHMI_RADAR_INTENSITY_BY_INDEX: Record<number, number> = {
  195: 0.0,  // 4 dBZ (nejslabší)
  194: 0.08, // 8 dBZ
  193: 0.16, // 12 dBZ
  192: 0.24, // 16 dBZ
  191: 0.32, // 20 dBZ
  190: 0.40, // 24 dBZ
  189: 0.48, // 28 dBZ
  188: 0.56, // 32 dBZ
  187: 0.64, // 36 dBZ
  186: 0.72, // 40 dBZ
  185: 0.80, // 44 dBZ
  184: 0.87, // 48 dBZ
  183: 0.93, // 52 dBZ
  182: 0.97, // 56 dBZ
  214: 1.0,  // 60+ dBZ
  199: 1.0,
  200: 0.95,
  178: 0.36,
  177: 0.42,
  176: 0.48,
  175: 0.54,
};

const STORM_COLOR_STOPS: Array<{ t: number; r: number; g: number; b: number }> = [
  { t: 0.0, r: 125, g: 211, b: 252 },  // #7dd3fc světle modrá (Slabé)
  { t: 0.24, r: 56, g: 189, b: 248 },  // #38bdf8 jasná modrá
  { t: 0.50, r: 37, g: 99, b: 235 },   // #2563eb modrá (Normální)
  { t: 0.76, r: 147, g: 51, b: 234 },  // #9333ea fialová (Silné)
  { t: 1.0, r: 88, g: 28, b: 135 },    // #581c87 sytě fialová (Husté)
];

function sampleStormRgb(t: number): [number, number, number] {
  const clamped = Math.max(0, Math.min(1, t));
  for (let i = 1; i < STORM_COLOR_STOPS.length; i++) {
    const prev = STORM_COLOR_STOPS[i - 1];
    const curr = STORM_COLOR_STOPS[i];
    if (clamped <= curr.t) {
      const f = (clamped - prev.t) / (curr.t - prev.t);
      return [
        Math.round(prev.r + (curr.r - prev.r) * f),
        Math.round(prev.g + (curr.g - prev.g) * f),
        Math.round(prev.b + (curr.b - prev.b) * f),
      ];
    }
  }
  const last = STORM_COLOR_STOPS[STORM_COLOR_STOPS.length - 1];
  return [last.r, last.g, last.b];
}

/**
 * Decodes a ČHMÚ pacz2gmaps3 indexed PNG, strips black frame borders/lines/text
 * and gray watermark boxes, remaps all precipitation intensities strictly onto the
 * light-blue -> deep-purple spectrum, and marks the active rain/snow zone with
 * a crisp contour and intuitive rain-streak or snowflake texture.
 */
function stripAndStyleChmiRadar(pngBuffer: Buffer, phase: PrecipPhase): Buffer {
  if (pngBuffer.length < 8 || !pngBuffer.subarray(0, 8).equals(PNG_SIG)) {
    return pngBuffer;
  }

  let pos = 8;
  let plteData: Buffer | null = null;
  while (pos + 12 <= pngBuffer.length) {
    const len = pngBuffer.readUInt32BE(pos);
    const type = pngBuffer.toString('ascii', pos + 4, pos + 8);
    if (pos + 12 + len > pngBuffer.length) break;
    if (type === 'PLTE') {
      plteData = pngBuffer.subarray(pos + 8, pos + 8 + len);
      break;
    }
    pos += 12 + len;
    if (type === 'IEND') break;
  }

  if (!plteData || plteData.length < 3) {
    return pngBuffer;
  }

  const decoded = decodePngToPixels(pngBuffer);
  if (decoded.bpp !== 1 || decoded.width <= 0 || decoded.height <= 0) {
    return pngBuffer;
  }

  const { width, height, data } = decoded;
  const totalPx = width * height;
  const intensity = new Float32Array(totalPx);
  intensity.fill(-1);

  const numEntries = Math.floor(plteData.length / 3);
  const indexIntensity = new Float32Array(numEntries);
  indexIntensity.fill(-1);

  for (let i = 1; i < numEntries; i++) {
    const r = plteData[i * 3];
    const g = plteData[i * 3 + 1];
    const b = plteData[i * 3 + 2];
    const isPureBlack = r === 0 && g === 0 && b === 0;
    const isGrayUiRamp = i >= 238 && r === g && g === b;
    const isWatermarkGray = r === 196 && g === 196 && b === 196;
    if (isPureBlack || isGrayUiRamp || isWatermarkGray) continue;

    if (i in CHMI_RADAR_INTENSITY_BY_INDEX) {
      indexIntensity[i] = CHMI_RADAR_INTENSITY_BY_INDEX[i];
    }
  }

  for (let p = 0; p < totalPx; p++) {
    const idx = data[p];
    if (idx < numEntries) {
      intensity[p] = indexIntensity[idx];
    }
  }

  const out = Buffer.alloc(totalPx * 4);
  const edgeMask = new Uint8Array(totalPx);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const t = intensity[p];
      const oi = p * 4;

      if (t >= 0) {
        let [r, g, b] = sampleStormRgb(t);
        let a = 228;

        // Crisp dark-indigo contour where precipitation touches clear/dry air
        let hasClearNeighbor = false;
        let precipNeighbors = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = x + dx;
            if (nx < 0 || nx >= width) continue;
            if (intensity[ny * width + nx] >= 0) precipNeighbors++;
            else if (dx === 0 || dy === 0) hasClearNeighbor = true;
          }
        }

        if (hasClearNeighbor && precipNeighbors >= 3) {
          r = 49;
          g = 46;
          b = 129; // #312e81 clear contour around rain/snow area
          a = 240;
          edgeMask[p] = 1;
        }

        out[oi] = r;
        out[oi + 1] = g;
        out[oi + 2] = b;
        out[oi + 3] = a;
      }
    }
  }

  // Stamp larger, clearly legible rain-streak or snowflake icons inside precipitation regions
  const CELL_W = 20;
  const CELL_H = 18;
  for (let row = 0, gy = 9; gy < height - 5; row++, gy += CELL_H) {
    const xOffset = (row % 2) * 10;
    for (let gx = 9 + xOffset; gx < width - 5; gx += CELL_W) {
      const centerIdx = gy * width + gx;
      if (intensity[centerIdx] < 0 || edgeMask[centerIdx]) continue;

      if (phase === 'snow') {
        // 9x9 crisp 8-arm snowflake crystal
        for (let dy = -4; dy <= 4; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            const isArm =
              (dx === 0 && Math.abs(dy) <= 4) ||
              (dy === 0 && Math.abs(dx) <= 3) ||
              (Math.abs(dx) === Math.abs(dy) && Math.abs(dx) <= 3);
            if (!isArm) continue;
            const px = gx + dx;
            const py = gy + dy;
            if (px < 0 || px >= width || py < 0 || py >= height) continue;
            const p = py * width + px;
            if (intensity[p] < 0 || edgeMask[p]) continue;
            const oi = p * 4;
            out[oi] = Math.min(255, Math.round(out[oi] + (255 - out[oi]) * 0.85));
            out[oi + 1] = Math.min(255, Math.round(out[oi + 1] + (255 - out[oi + 1]) * 0.85));
            out[oi + 2] = Math.min(255, Math.round(out[oi + 2] + (255 - out[oi + 2]) * 0.85));
            out[oi + 3] = 248;
          }
        }
      } else {
        // 3 parallel crisp diagonal rain streaks ("///")
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -3; dx <= 3; dx++) {
            const sum = dx + dy;
            const isRainLine =
              (sum === -3 && dx <= 0 && dy <= 0) ||
              (sum === 0 && Math.abs(dx) <= 2) ||
              (sum === 3 && dx >= 0 && dy >= 0);
            if (!isRainLine) continue;
            const px = gx + dx;
            const py = gy + dy;
            if (px < 0 || px >= width || py < 0 || py >= height) continue;
            const p = py * width + px;
            if (intensity[p] < 0 || edgeMask[p]) continue;
            const oi = p * 4;
            out[oi] = Math.min(255, Math.round(out[oi] + (255 - out[oi]) * 0.82));
            out[oi + 1] = Math.min(255, Math.round(out[oi + 1] + (255 - out[oi + 1]) * 0.82));
            out[oi + 2] = Math.min(255, Math.round(out[oi + 2] + (255 - out[oi + 2]) * 0.82));
            out[oi + 3] = 245;
          }
        }
      }
    }
  }

  return encodeRgbaPng(width, height, out);
}

function lonToMercatorX(lon: number): number {
  return (lon * 20037508.34) / 180;
}

function latToMercatorY(lat: number): number {
  return (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) * 20037508.34) / Math.PI;
}

const CLOUD_BBOX_3857 = [
  lonToMercatorX(CLOUD_BOUNDS[0][1]),
  latToMercatorY(CLOUD_BOUNDS[0][0]),
  lonToMercatorX(CLOUD_BOUNDS[1][1]),
  latToMercatorY(CLOUD_BOUNDS[1][0]),
]
  .map((n) => n.toFixed(0))
  .join(',');

function decodePngToPixels(buf: Buffer): { width: number; height: number; bpp: number; data: Buffer } {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idats: Buffer[] = [];

  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const chunkData = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      colorType = chunkData[9];
    } else if (type === 'IDAT') {
      idats.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }

  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 1;
  const raw = zlib.inflateSync(Buffer.concat(idats));
  const stride = width * bpp + 1;
  const out = Buffer.alloc(width * height * bpp);

  for (let y = 0; y < height; y++) {
    const filterType = raw[y * stride];
    const rowStart = y * width * bpp;
    const prevRowStart = (y - 1) * width * bpp;
    for (let x = 0; x < width * bpp; x++) {
      const val = raw[y * stride + 1 + x];
      const left = x >= bpp ? out[rowStart + x - bpp] : 0;
      const up = y > 0 ? out[prevRowStart + x] : 0;
      const upLeft = x >= bpp && y > 0 ? out[prevRowStart + x - bpp] : 0;
      let recon = val;
      if (filterType === 1) recon = (val + left) & 0xff;
      else if (filterType === 2) recon = (val + up) & 0xff;
      else if (filterType === 3) recon = (val + ((left + up) >> 1)) & 0xff;
      else if (filterType === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        const pr = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        recon = (val + pr) & 0xff;
      }
      out[rowStart + x] = recon;
    }
  }

  return { width, height, bpp, data: out };
}

function encodeRgbaPng(width: number, height: number, rgba: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 3 });

  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function loadSatelliteCloudTimes(forceRefresh = false): Promise<number[]> {
  if (!forceRefresh && cloudTimesCache && Date.now() < cloudTimesCache.expiresAt) {
    return cloudTimesCache.value;
  }

  const capXml = await fetchText(
    `${EUMETSAT_WMS}?service=WMS&request=GetCapabilities&version=1.3.0`,
    8000,
  );
  const m = capXml.match(
    /<Name>msg_fes:clm<\/Name>[\s\S]*?<Dimension name="time"[^>]*default="([^"]+)"/,
  );

  let latestMs: number;
  if (m && m[1]) {
    latestMs = Date.parse(m[1]);
  } else {
    // Fallback to nearest 15-min UTC slot 30 min ago
    const step = 15 * 60 * 1000;
    latestMs = Math.floor((Date.now() - 30 * 60 * 1000) / step) * step;
  }

  const times: number[] = [];
  for (let i = 12; i >= 0; i--) {
    times.push(latestMs - i * 15 * 60 * 1000);
  }

  cloudTimesCache = {
    value: times,
    expiresAt: Date.now() + 4 * 60 * 1000,
  };
  return times;
}

async function renderSatelliteCloudPng(timeIso: string): Promise<Buffer> {
  const cacheKey = `cloud:v3:${timeIso}`;
  const cached = getTileCache(cacheKey);
  if (cached) return cached;

  const width = 640;
  const height = 440;
  const baseParams =
    `service=WMS&version=1.3.0&request=GetMap&styles=&bbox=${CLOUD_BBOX_3857}` +
    `&width=${width}&height=${height}&crs=EPSG:3857&format=image/png&transparent=true&time=${encodeURIComponent(timeIso)}`;

  const [clmBuf, irBuf] = await Promise.all([
    fetchBuffer(`${EUMETSAT_WMS}?${baseParams}&layers=msg_fes:clm`, 10000),
    fetchBuffer(`${EUMETSAT_WMS}?${baseParams}&layers=msg_fes:ir108`, 10000),
  ]);

  const clm = decodePngToPixels(clmBuf);
  const ir = decodePngToPixels(irBuf);

  const out = Buffer.alloc(width * height * 4);
  const totalPx = width * height;

  for (let p = 0; p < totalPx; p++) {
    const ci = p * clm.bpp;
    const r = clm.data[ci];
    const g = clm.data[ci + 1];
    const b = clm.data[ci + 2];

    // Neutral white/soft-gray shading for dry clouds so blue-purple is reserved strictly for storm/rain
    if (r >= 200 && g >= 200 && b >= 200) {
      const irVal = ir.data[p * ir.bpp];
      if (irVal >= 122) {
        const t = Math.max(0, Math.min(1, (irVal - 122) / 78));
        const oi = p * 4;
        const lum = Math.round(205 + t * 50); // 205 -> 255 neutral white-gray
        out[oi] = lum;
        out[oi + 1] = lum;
        out[oi + 2] = Math.min(255, lum + 3);
        out[oi + 3] = Math.round(Math.pow(t, 0.85) * 195);
      }
    }
  }

  const png = encodeRgbaPng(width, height, out);
  setTileCache(cacheKey, png, 20 * 60 * 1000);
  return png;
}

async function estimateCloudDriftPer15Min(
  baseTimeIso: string,
): Promise<{ vx15: number; vy15: number }> {
  const cached = cloudMotionCache.get(baseTimeIso);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  try {
    const baseMs = Date.parse(baseTimeIso);
    const prevIso = new Date(baseMs - 30 * 60 * 1000)
      .toISOString()
      .replace(/\.\d{3}Z$/, 'Z');

    const [prevBuf, currBuf] = await Promise.all([
      renderSatelliteCloudPng(prevIso),
      renderSatelliteCloudPng(baseTimeIso),
    ]);

    const prevPx = decodePngToPixels(prevBuf);
    const currPx = decodePngToPixels(currBuf);
    const w = currPx.width;
    const h = currPx.height;

    let bestDx = 0;
    let bestDy = 0;
    let bestErr = Infinity;

    // Coarse 4px-strided block matching over central region to measure 30-min satellite drift
    for (let dy = -20; dy <= 20; dy++) {
      for (let dx = -20; dx <= 20; dx++) {
        let err = 0;
        let cnt = 0;
        for (let y = 40; y < h - 40; y += 4) {
          for (let x = 40; x < w - 40; x += 4) {
            const a1 = prevPx.data[(y * w + x) * 4 + 3];
            const a2 = currPx.data[((y + dy) * w + (x + dx)) * 4 + 3];
            err += Math.abs(a2 - a1);
            cnt++;
          }
        }
        const meanErr = err / cnt;
        if (meanErr < bestErr) {
          bestErr = meanErr;
          bestDx = dx;
          bestDy = dy;
        }
      }
    }

    const drift = {
      vx15: Math.max(-14, Math.min(14, bestDx / 2)),
      vy15: Math.max(-14, Math.min(14, bestDy / 2)),
    };

    cloudMotionCache.set(baseTimeIso, {
      value: drift,
      expiresAt: Date.now() + 20 * 60 * 1000,
    });
    return drift;
  } catch {
    return { vx15: 0, vy15: 0 };
  }
}

async function renderAdvectedCloudPng(
  baseTimeIso: string,
  leadMinutes: number,
): Promise<Buffer> {
  if (leadMinutes <= 0) {
    return renderSatelliteCloudPng(baseTimeIso);
  }

  const cacheKey = `cloud:v3:${baseTimeIso}:lead:${leadMinutes}`;
  const cached = getTileCache(cacheKey);
  if (cached) return cached;

  const [baseBuf, drift] = await Promise.all([
    renderSatelliteCloudPng(baseTimeIso),
    estimateCloudDriftPer15Min(baseTimeIso),
  ]);

  const sx = drift.vx15 * (leadMinutes / 15);
  const sy = drift.vy15 * (leadMinutes / 15);
  if (Math.abs(sx) < 0.25 && Math.abs(sy) < 0.25) {
    return baseBuf;
  }

  const base = decodePngToPixels(baseBuf);
  const { width, height, data } = base;
  const out = Buffer.alloc(width * height * 4);

  // Bilinear advection of the latest observed cloud field along measured drift vector
  for (let y = 0; y < height; y++) {
    const srcY = y - sy;
    if (srcY < 0 || srcY >= height - 1) continue;
    const y0 = Math.floor(srcY);
    const fy = srcY - y0;
    const fy0 = 1 - fy;

    for (let x = 0; x < width; x++) {
      const srcX = x - sx;
      if (srcX < 0 || srcX >= width - 1) continue;
      const x0 = Math.floor(srcX);
      const fx = srcX - x0;
      const fx0 = 1 - fx;

      const i00 = (y0 * width + x0) * 4;
      const i10 = i00 + 4;
      const i01 = i00 + width * 4;
      const i11 = i01 + 4;

      const w00 = fx0 * fy0;
      const w10 = fx * fy0;
      const w01 = fx0 * fy;
      const w11 = fx * fy;

      const a = Math.round(
        data[i00 + 3] * w00 +
          data[i10 + 3] * w10 +
          data[i01 + 3] * w01 +
          data[i11 + 3] * w11,
      );
      if (a <= 2) continue;

      const oi = (y * width + x) * 4;
      out[oi] = Math.round(
        data[i00] * w00 + data[i10] * w10 + data[i01] * w01 + data[i11] * w11,
      );
      out[oi + 1] = Math.round(
        data[i00 + 1] * w00 +
          data[i10 + 1] * w10 +
          data[i01 + 1] * w01 +
          data[i11 + 1] * w11,
      );
      out[oi + 2] = Math.round(
        data[i00 + 2] * w00 +
          data[i10 + 2] * w10 +
          data[i01 + 2] * w01 +
          data[i11 + 2] * w11,
      );
      out[oi + 3] = a;
    }
  }

  const png = encodeRgbaPng(width, height, out);
  setTileCache(cacheKey, png, 20 * 60 * 1000);
  return png;
}

async function loadRadarFrames(product: RadarProduct, forceRefresh = false): Promise<RadarPayload> {
  const cached = radarIndexCache.get(product);
  if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  const histDir = product === 'cappi' ? 'pseudocappi2km/png' : 'maxz/png';
  const fctDir = product === 'cappi' ? 'fct_pseudocappi2km/png' : 'fct_maxz/png';
  const histRegex =
    product === 'cappi'
      ? /href="(pacz2gmaps3\.z_cappi020\.(\d{8})\.(\d{4})\.0\.png)"/g
      : /href="(pacz2gmaps3\.z_max3d\.(\d{8})\.(\d{4})\.0\.png)"/g;
  const fctTarRegex =
    product === 'cappi'
      ? /href="(pacz2gmaps3\.fct_z_cappi020\.(\d{8})\.(\d{4})\.[^"]+\.tar)"/g
      : /href="(pacz2gmaps3\.fct_z_max\.(\d{8})\.(\d{4})\.[^"]+\.tar)"/g;
  const fctPngRegex =
    /^pacz2gmaps3\.(?:fct_z_cappi020|fct_z_max)\.(\d{8})\.(\d{4})\.\d+\.png$/;

  const [histHtml, fctHtml, cloudTimes] = await Promise.all([
    fetchText(`${CHMI_BASE}/${histDir}/`),
    fetchText(`${CHMI_BASE}/${fctDir}/`).catch(() => ''),
    loadSatelliteCloudTimes(forceRefresh).catch(() => [] as number[]),
  ]);

  // Parse history frames (every 5 minutes, last 2 hours = 25 frames)
  const histMap = new Map<string, { filename: string; timestamp: number }>();
  for (const match of histHtml.matchAll(histRegex)) {
    const filename = match[1];
    const timestamp = parseChmiTimestamp(match[2], match[3]);
    histMap.set(filename, { filename, timestamp });
  }

  const allHistory = Array.from(histMap.values()).sort((a, b) => a.timestamp - b.timestamp);
  const recentHistory = allHistory.slice(-25); // ~2 hours back

  if (recentHistory.length === 0) {
    throw new Error('No ČHMÚ history radar frames found');
  }

  const nowTimestamp = recentHistory[recentHistory.length - 1].timestamp;

  const matchCloudTilePath = (ts: number): string | null => {
    if (cloudTimes.length === 0) return null;
    let matchedCloudTs = cloudTimes[0];
    for (const ct of cloudTimes) {
      if (ct <= ts) {
        matchedCloudTs = ct;
      }
    }
    const iso = new Date(matchedCloudTs).toISOString().replace(/\.\d{3}Z$/, 'Z');
    const leadMin = Math.max(0, Math.min(90, Math.round((ts - matchedCloudTs) / 60000)));
    return leadMin > 0
      ? `clouds/tile?v=3&time=${encodeURIComponent(iso)}&lead=${leadMin}`
      : `clouds/tile?v=3&time=${encodeURIComponent(iso)}`;
  };

  const historyFrames: RadarFrame[] = recentHistory.map((item) => ({
    id: `hist-${item.timestamp}`,
    filename: item.filename,
    timestamp: item.timestamp,
    type: 'history',
    offsetMinutes: Math.round((item.timestamp - nowTimestamp) / 60000),
    tilePath: `radar/tile/${product}/history/${item.filename}?v=4`,
    cloudTilePath: matchCloudTilePath(item.timestamp),
  }));

  // Parse latest ČHMÚ forecast tar archive (+10 to +60 min)
  const forecastFrames: RadarFrame[] = [];
  const tarMatches = Array.from(fctHtml.matchAll(fctTarRegex));
  if (tarMatches.length > 0) {
    tarMatches.sort(
      (a, b) => parseChmiTimestamp(a[2], a[3]) - parseChmiTimestamp(b[2], b[3]),
    );
    const latestTar = tarMatches[tarMatches.length - 1][1];
    try {
      const tarBuf = await fetchBuffer(`${CHMI_BASE}/${fctDir}/${latestTar}`, 10000);
      const extracted = extractPngsFromTar(tarBuf);
      const parsedFct: Array<{ filename: string; timestamp: number }> = [];
      for (const entry of extracted) {
        const m = entry.name.match(fctPngRegex);
        if (!m) continue;
        const ts = parseChmiTimestamp(m[1], m[2]);
        setTileCache(`raw-fct:${product}:${entry.name}`, entry.data, 15 * 60 * 1000);
        if (ts > nowTimestamp) {
          parsedFct.push({ filename: entry.name, timestamp: ts });
        }
      }
      parsedFct.sort((a, b) => a.timestamp - b.timestamp);
      for (const item of parsedFct) {
        forecastFrames.push({
          id: `fct-${item.timestamp}`,
          filename: item.filename,
          timestamp: item.timestamp,
          type: 'forecast',
          offsetMinutes: Math.round((item.timestamp - nowTimestamp) / 60000),
          tilePath: `radar/tile/${product}/forecast/${item.filename}?v=4`,
          cloudTilePath: matchCloudTilePath(item.timestamp),
        });
      }
    } catch {
      // Keep history frames intact if forecast archive temporarily fails
    }
  }

  const payload: RadarPayload = {
    source: 'ČHMÚ Open Data & EUMETSAT',
    mode: 'chmi',
    product,
    bounds: CHMI_BOUNDS,
    cloudBounds: CLOUD_BOUNDS,
    generatedAt: new Date().toISOString(),
    nowTimestamp,
    frames: [...historyFrames, ...forecastFrames],
  };

  radarIndexCache.set(product, {
    value: payload,
    expiresAt: Date.now() + 90 * 1000, // 90s server cache
  });

  return payload;
}

function isInsideChmiCoverage(lat: number, lon: number): boolean {
  return lat >= 48.05 && lat <= 51.45 && lon >= 11.30 && lon <= 19.60;
}

interface RainViewerApiFrame {
  time: number;
  path: string;
}

interface RainViewerApiResponse {
  host: string;
  radar?: {
    past?: RainViewerApiFrame[];
    nowcast?: RainViewerApiFrame[];
  };
}

async function loadRainViewerFrames(forceRefresh = false): Promise<RadarPayload> {
  if (!forceRefresh && rainviewerIndexCache && Date.now() < rainviewerIndexCache.expiresAt) {
    return rainviewerIndexCache.value;
  }

  const rawText = await fetchText('https://api.rainviewer.com/public/weather-maps.json', 8000);
  const data = JSON.parse(rawText) as RainViewerApiResponse;
  const host = (data.host || 'https://tilecache.rainviewer.com').replace(/\/+$/, '');
  const past = data.radar?.past ?? [];
  const nowcast = data.radar?.nowcast ?? [];

  if (past.length === 0) {
    throw new Error('RainViewer nevrátil žádné radarové snímky');
  }

  const nowTimestamp = past[past.length - 1].time * 1000;
  const frames: RadarFrame[] = [];

  for (const item of past) {
    const tsMs = item.time * 1000;
    const id = `rv-${item.time}`;
    rainviewerPathMap.set(id, { host, path: item.path });
    frames.push({
      id,
      filename: id,
      timestamp: tsMs,
      type: 'history',
      offsetMinutes: Math.round((tsMs - nowTimestamp) / 60000),
      tilePath: '',
      cloudTilePath: null,
      xyzTemplate: `radar/global-tile/${id}/{z}/{x}/{y}`,
    });
  }

  for (const item of nowcast) {
    const tsMs = item.time * 1000;
    if (tsMs <= nowTimestamp) continue;
    const id = `rv-${item.time}`;
    rainviewerPathMap.set(id, { host, path: item.path });
    frames.push({
      id,
      filename: id,
      timestamp: tsMs,
      type: 'forecast',
      offsetMinutes: Math.round((tsMs - nowTimestamp) / 60000),
      tilePath: '',
      cloudTilePath: null,
      xyzTemplate: `radar/global-tile/${id}/{z}/{x}/{y}`,
    });
  }

  // Keep rainviewerPathMap bounded
  if (rainviewerPathMap.size > 120) {
    const excess = rainviewerPathMap.size - 120;
    const keys = Array.from(rainviewerPathMap.keys()).slice(0, excess);
    for (const k of keys) rainviewerPathMap.delete(k);
  }

  const payload: RadarPayload = {
    source: 'RainViewer Global Radar',
    mode: 'rainviewer',
    product: 'cappi',
    bounds: [[-85, -180], [85, 180]],
    cloudBounds: [[-85, -180], [85, 180]],
    generatedAt: new Date().toISOString(),
    nowTimestamp,
    frames,
  };

  rainviewerIndexCache = {
    value: payload,
    expiresAt: Date.now() + 2 * 60 * 1000, // 2 min cache
  };

  return payload;
}

// --- yr.no (MET Norway) Forecast Types & Parser ---

interface HourlyPoint {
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

interface DayForecast {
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

interface ForecastPayload {
  source: string;
  updatedAt: string;
  location: {
    name: string;
    region: string;
    country: string;
    countryCode: string;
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

const timezoneCache = new Map<string, CacheEntry<string>>();
const dateFmtCache = new Map<string, Intl.DateTimeFormat>();
const hourFmtCache = new Map<string, Intl.DateTimeFormat>();

const utcDisplayDateFmt = new Intl.DateTimeFormat('cs-CZ', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'numeric',
});

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function approxTimeZoneFromLon(lon: number): string {
  const offset = Math.max(-12, Math.min(14, Math.round(lon / 15)));
  if (offset === 0) return 'UTC';
  // POSIX Etc/GMT signs are inverted relative to UTC offset
  return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${Math.abs(offset)}`;
}

async function resolveTimeZone(lat: number, lon: number): Promise<string> {
  if (Math.abs(lat - DEFAULT_LOCATION.lat) < 0.05 && Math.abs(lon - DEFAULT_LOCATION.lon) < 0.05) {
    return 'Europe/Prague';
  }

  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = timezoneCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&timezone=auto&forecast_days=1`;
    const res = await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      const json = (await res.json()) as { timezone?: string };
      if (json.timezone && isValidTimeZone(json.timezone)) {
        if (timezoneCache.size >= 200) {
          const oldest = timezoneCache.keys().next().value;
          if (oldest) timezoneCache.delete(oldest);
        }
        timezoneCache.set(key, {
          value: json.timezone,
          expiresAt: Date.now() + 24 * 60 * 60 * 1000,
        });
        return json.timezone;
      }
    }
  } catch {
    // Fall back to approximate longitude offset timezone
  } finally {
    clearTimeout(timer);
  }

  return approxTimeZoneFromLon(lon);
}

function getDateInTimeZone(date: Date, timeZone: string): string {
  let fmt = dateFmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFmtCache.set(timeZone, fmt);
  }
  return fmt.format(date);
}

function getHourInTimeZone(date: Date, timeZone: string): number {
  let fmt = hourFmtCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      hour: '2-digit',
      hour12: false,
    });
    hourFmtCache.set(timeZone, fmt);
  }
  const h = Number(fmt.format(date));
  return h === 24 ? 0 : h;
}

function addCalendarDays(yyyyMmDd: string, deltaDays: number): string {
  const base = new Date(`${yyyyMmDd}T12:00:00Z`);
  base.setUTCDate(base.getUTCDate() + deltaDays);
  return base.toISOString().slice(0, 10);
}

interface YrTimeseriesEntry {
  time: string;
  data: {
    instant: {
      details: {
        air_pressure_at_sea_level?: number;
        air_temperature?: number;
        cloud_area_fraction?: number;
        relative_humidity?: number;
        wind_from_direction?: number;
        wind_speed?: number;
      };
    };
    next_1_hours?: {
      summary?: { symbol_code?: string };
      details?: { precipitation_amount?: number };
    };
    next_6_hours?: {
      summary?: { symbol_code?: string };
      details?: { precipitation_amount?: number };
    };
  };
}

interface ForecastLocationInput {
  name: string;
  region: string;
  country: string;
  countryCode: string;
  lat: number;
  lon: number;
}

interface LocationSearchResult {
  id: string;
  osmKey?: string;
  name: string;
  region: string;
  country: string;
  countryCode: string;
  displayName: string;
  lat: number;
  lon: number;
}

interface NominatimAddress {
  city?: string;
  town?: string;
  village?: string;
  hamlet?: string;
  municipality?: string;
  suburb?: string;
  county?: string;
  state?: string;
  region?: string;
  country?: string;
  country_code?: string;
}

interface NominatimItem {
  place_id: number;
  osm_type?: string;
  osm_id?: number;
  lat: string;
  lon: string;
  name?: string;
  display_name: string;
  address?: NominatimAddress;
}

function sanitizeAcceptLanguage(raw?: unknown): string {
  if (typeof raw !== 'string') return 'cs';
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9-]/g, '');
  if (cleaned.length < 2 || cleaned.length > 15) return 'cs';
  return cleaned;
}

function extractOsmKey(item: NominatimItem): string | undefined {
  if (!item.osm_type || !item.osm_id) return undefined;
  const t = item.osm_type.toLowerCase();
  const prefix = t === 'relation' ? 'R' : t === 'way' ? 'W' : t === 'node' ? 'N' : '';
  if (!prefix) return undefined;
  return `${prefix}${item.osm_id}`;
}

function mapNominatimItem(item: NominatimItem, preferSettlement = false): LocationSearchResult {
  const addr = item.address || {};
  const fallbackName = item.display_name.split(',')[0]?.trim() || 'Vybrané místo';
  const settlementName =
    addr.city ||
    addr.town ||
    addr.village ||
    addr.hamlet ||
    addr.municipality;
  const name =
    (preferSettlement ? settlementName : undefined) ||
    (item.name && item.name.trim()) ||
    addr.village ||
    addr.town ||
    addr.city ||
    addr.hamlet ||
    addr.municipality ||
    addr.suburb ||
    addr.county ||
    fallbackName;
  const region = addr.state || addr.region || addr.county || addr.country || '';
  const country = addr.country || '';
  const countryCode = (addr.country_code || '').trim().toUpperCase().slice(0, 2);
  return {
    id: String(item.place_id),
    osmKey: extractOsmKey(item),
    name: name.slice(0, 80),
    region: region.slice(0, 80),
    country: country.slice(0, 80),
    countryCode,
    displayName: item.display_name,
    lat: Number(Number(item.lat).toFixed(4)),
    lon: Number(Number(item.lon).toFixed(4)),
  };
}

async function searchLocations(query: string, lang = 'cs'): Promise<LocationSearchResult[]> {
  const normalized = query.trim().toLowerCase();
  const safeLang = sanitizeAcceptLanguage(lang);
  const cacheKey = `${safeLang}:${normalized}`;
  const cached = geocodeCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  const url =
    `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query.trim())}` +
    `&format=jsonv2&addressdetails=1&limit=8&accept-language=${encodeURIComponent(safeLang)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': YR_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Nominatim responded with HTTP ${res.status}`);
    }
    const items = (await res.json()) as NominatimItem[];
    const mapped = items
      .filter((item) => Number.isFinite(Number(item.lat)) && Number.isFinite(Number(item.lon)))
      .map((item) => mapNominatimItem(item));

    if (geocodeCache.size >= 150) {
      const oldest = geocodeCache.keys().next().value;
      if (oldest) geocodeCache.delete(oldest);
    }
    geocodeCache.set(cacheKey, {
      value: mapped,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
    return mapped;
  } finally {
    clearTimeout(timer);
  }
}

async function reverseGeocodeLocation(
  lat: number,
  lon: number,
  lang = 'cs',
  zoom?: number,
): Promise<LocationSearchResult> {
  const safeLang = sanitizeAcceptLanguage(lang);
  const zoomParam = typeof zoom === 'number' ? `&zoom=${zoom}` : '';
  const url =
    `https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}` +
    `&format=jsonv2&addressdetails=1${zoomParam}&accept-language=${encodeURIComponent(safeLang)}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': YR_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      throw new Error(`Nominatim reverse responded with HTTP ${res.status}`);
    }
    const item = (await res.json()) as NominatimItem & { error?: string };
    if (item.error) {
      return {
        id: `${lat.toFixed(4)},${lon.toFixed(4)}`,
        name: `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`,
        region: '',
        country: '',
        countryCode: '',
        displayName: `${lat.toFixed(4)}, ${lon.toFixed(4)}`,
        lat: Number(lat.toFixed(4)),
        lon: Number(lon.toFixed(4)),
      };
    }
    return mapNominatimItem(item, typeof zoom === 'number');
  } finally {
    clearTimeout(timer);
  }
}

function approxDistanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat1 - lat2) * 111.32;
  const dLon = (lon1 - lon2) * 111.32 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  return Math.hypot(dLat, dLon);
}

async function localizeLocationDetails(params: {
  lat: number;
  lon: number;
  name?: string;
  osmKey?: string;
  lang: string;
}): Promise<LocationSearchResult | null> {
  const safeLang = sanitizeAcceptLanguage(params.lang);
  const cleanOsmKey =
    params.osmKey && /^[NRW]\d+$/.test(params.osmKey.trim())
      ? params.osmKey.trim()
      : '';
  const cleanName = (params.name || '').trim();
  const cacheKey = `${cleanOsmKey || `${params.lat.toFixed(3)},${params.lon.toFixed(3)}:${cleanName.toLowerCase()}`}:${safeLang}`;
  const cached = localizeCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  let resolved: LocationSearchResult | null = null;

  // 1. Exact OSM lookup when osmKey is known
  if (cleanOsmKey) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const url =
        `https://nominatim.openstreetmap.org/lookup?osm_ids=${encodeURIComponent(cleanOsmKey)}` +
        `&format=jsonv2&addressdetails=1&accept-language=${encodeURIComponent(safeLang)}`;
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': YR_USER_AGENT, Accept: 'application/json' },
      });
      if (res.ok) {
        const items = (await res.json()) as NominatimItem[];
        if (items[0]) {
          resolved = mapNominatimItem(items[0]);
        }
      }
    } catch {
      // Fall through to search/reverse fallback
    } finally {
      clearTimeout(timer);
    }
  }

  // 2. Name + proximity match (resolves legacy saved places like "Drážďany" -> "Dresden")
  if (!resolved && cleanName.length >= 2 && !/^-?\d+\.\d+°/.test(cleanName)) {
    try {
      const candidates = await searchLocations(cleanName, safeLang);
      let bestDist = Infinity;
      for (const candidate of candidates) {
        const dist = approxDistanceKm(params.lat, params.lon, candidate.lat, candidate.lon);
        if (dist <= 40 && dist < bestDist) {
          bestDist = dist;
          resolved = candidate;
        }
      }
    } catch {
      // Fall through to reverse geocode fallback
    }
  }

  // 3. Coordinate settlement-level reverse geocode fallback
  if (!resolved) {
    try {
      const rev = await reverseGeocodeLocation(params.lat, params.lon, safeLang, 10);
      if (rev.countryCode || rev.region) {
        resolved = rev;
      }
    } catch {
      resolved = null;
    }
  }

  if (localizeCache.size >= 200) {
    const oldest = localizeCache.keys().next().value;
    if (oldest) localizeCache.delete(oldest);
  }
  localizeCache.set(cacheKey, {
    value: resolved,
    expiresAt: Date.now() + 60 * 60 * 1000,
  });

  return resolved;
}

async function loadYrForecast(
  location: ForecastLocationInput,
  forceRefresh = false,
): Promise<ForecastPayload> {
  const cacheKey = `${location.lat.toFixed(4)},${location.lon.toFixed(4)}`;
  const cached = forecastCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
    return {
      ...cached.value,
      location: {
        ...cached.value.location,
        name: location.name,
        region: location.region,
        country: location.country,
        countryCode: location.countryCode || cached.value.location.countryCode,
      },
    };
  }

  const yrUrl = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${location.lat.toFixed(4)}&lon=${location.lon.toFixed(4)}`;
  const [res, timeZone] = await Promise.all([
    fetch(yrUrl, {
      headers: {
        'User-Agent': YR_USER_AGENT,
        Accept: 'application/json',
      },
    }),
    resolveTimeZone(location.lat, location.lon),
  ]);
  if (!res.ok) {
    throw new Error(`yr.no API responded with HTTP ${res.status}`);
  }

  const raw = (await res.json()) as {
    geometry?: { coordinates?: [number, number, number] };
    properties: {
      meta: { updated_at: string };
      timeseries: YrTimeseriesEntry[];
    };
  };

  const timeseries = raw.properties.timeseries;
  if (!timeseries || timeseries.length === 0) {
    throw new Error('yr.no returned empty timeseries');
  }

  const now = new Date();
  const todayStr = getDateInTimeZone(now, timeZone);
  const targetDates = [
    todayStr,
    addCalendarDays(todayStr, 1),
    addCalendarDays(todayStr, 2),
  ];

  // Current entry: closest to now (first entry at or after now - 1h)
  const currentEntry =
    timeseries.find((e) => new Date(e.time).getTime() >= now.getTime() - 45 * 60 * 1000) ||
    timeseries[0];

  const curDetails = currentEntry.data.instant.details;
  const curTemp = curDetails.air_temperature ?? 0;
  const curPrecip1h =
    currentEntry.data.next_1_hours?.details?.precipitation_amount ??
    (currentEntry.data.next_6_hours?.details?.precipitation_amount ?? 0) / 6;
  const curSymbol =
    currentEntry.data.next_1_hours?.summary?.symbol_code ||
    currentEntry.data.next_6_hours?.summary?.symbol_code ||
    'cloudy';

  const precipPhase: 'snow' | 'sleet' | 'rain' =
    curTemp <= 1.0 ? 'snow' : curTemp <= 2.8 ? 'sleet' : 'rain';

  const grouped = new Map<string, HourlyPoint[]>();
  for (const d of targetDates) grouped.set(d, []);

  for (const entry of timeseries) {
    const dt = new Date(entry.time);
    const dateKey = getDateInTimeZone(dt, timeZone);
    const bucket = grouped.get(dateKey);
    if (!bucket) continue;

    const details = entry.data.instant.details;
    const temp = details.air_temperature ?? 0;
    const symbolCode =
      entry.data.next_1_hours?.summary?.symbol_code ||
      entry.data.next_6_hours?.summary?.symbol_code ||
      'cloudy';

    const precip =
      entry.data.next_1_hours?.details?.precipitation_amount ??
      (entry.data.next_6_hours?.details?.precipitation_amount !== undefined
        ? Number((entry.data.next_6_hours.details.precipitation_amount / 6).toFixed(2))
        : 0);

    bucket.push({
      time: entry.time,
      localHour: getHourInTimeZone(dt, timeZone),
      temp,
      precip,
      windSpeed: details.wind_speed ?? 0,
      windDir: details.wind_from_direction ?? 0,
      humidity: details.relative_humidity ?? 0,
      pressure: details.air_pressure_at_sea_level ?? 1013,
      cloudArea: details.cloud_area_fraction ?? 0,
      symbolCode,
      isSnowLikely: temp <= 1.5 || symbolCode.includes('snow'),
    });
  }

  const dayTitles = ['Dnes', 'Zítra', 'Pozítří'];

  const days: DayForecast[] = targetDates.map((dateStr, idx) => {
    const points = grouped.get(dateStr) || [];
    const temps = points.map((p) => p.temp);
    const tempMin = temps.length ? Math.min(...temps) : curTemp;
    const tempMax = temps.length ? Math.max(...temps) : curTemp;
    const maxWind = points.length ? Math.max(...points.map((p) => p.windSpeed)) : 0;

    // For daily precipitation total, sum 1h values directly, or for 6h-stepped days scale properly
    let precipTotal = 0;
    let snowTotal = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      const nextHourDiff =
        i + 1 < points.length
          ? Math.max(
              1,
              Math.round(
                (new Date(points[i + 1].time).getTime() - new Date(p.time).getTime()) /
                  (60 * 60 * 1000),
              ),
            )
          : 1;
      const stepHours = Math.min(6, nextHourDiff);
      const stepPrecip = p.precip * stepHours;
      precipTotal += stepPrecip;
      if (p.isSnowLikely) {
        snowTotal += stepPrecip;
      }
    }

    // Dominant daytime symbol (prefer 09:00 - 15:00 CET)
    const daytimePoints = points.filter((p) => p.localHour >= 9 && p.localHour <= 16);
    const symbolPool = daytimePoints.length > 0 ? daytimePoints : points;
    const symbolCounts = new Map<string, number>();
    for (const p of symbolPool) {
      const baseSym = p.symbolCode.replace(/_(day|night|polartwilight)$/, '');
      symbolCounts.set(baseSym, (symbolCounts.get(baseSym) || 0) + 1);
    }
    let dominantSymbol = curSymbol;
    let maxCount = -1;
    for (const [sym, count] of symbolCounts.entries()) {
      if (count > maxCount) {
        maxCount = count;
        dominantSymbol = `${sym}_day`;
      }
    }
    if (symbolPool.length > 0) {
      const midday = symbolPool.find((p) => p.localHour >= 11 && p.localHour <= 14);
      if (midday) dominantSymbol = midday.symbolCode;
    }

    // Format Czech date from the exact calendar dateStr in UTC
    const sampleDate = new Date(`${dateStr}T12:00:00Z`);
    const dateFormatted = utcDisplayDateFmt.format(sampleDate);

    return {
      date: dateStr,
      dayTitle: dayTitles[idx],
      dateFormatted,
      tempMin: Number(tempMin.toFixed(1)),
      tempMax: Number(tempMax.toFixed(1)),
      precipTotal: Number(precipTotal.toFixed(1)),
      snowTotal: Number(snowTotal.toFixed(1)),
      maxWind: Number(maxWind.toFixed(1)),
      dominantSymbol,
      hourly: points,
    };
  });

  const payload: ForecastPayload = {
    source: 'MET Norway (yr.no)',
    updatedAt: raw.properties.meta.updated_at || new Date().toISOString(),
    location: {
      name: location.name,
      region: location.region,
      country: location.country,
      countryCode: location.countryCode,
      lat: location.lat,
      lon: location.lon,
      elevation: raw.geometry?.coordinates?.[2] ?? 0,
      timeZone,
    },
    current: {
      time: currentEntry.time,
      temp: Number(curTemp.toFixed(1)),
      precip1h: Number(curPrecip1h.toFixed(1)),
      windSpeed: Number((curDetails.wind_speed ?? 0).toFixed(1)),
      windDir: Math.round(curDetails.wind_from_direction ?? 0),
      humidity: Math.round(curDetails.relative_humidity ?? 0),
      pressure: Math.round(curDetails.air_pressure_at_sea_level ?? 1013),
      cloudArea: Math.round(curDetails.cloud_area_fraction ?? 0),
      symbolCode: curSymbol,
      precipPhase,
    },
    days,
  };

  if (forecastCache.size >= 50) {
    const oldest = forecastCache.keys().next().value;
    if (oldest) forecastCache.delete(oldest);
  }
  forecastCache.set(cacheKey, {
    value: payload,
    expiresAt: Date.now() + 4 * 60 * 1000, // 4 min server cache (client polls every 5 min)
  });

  return payload;
}

const VALID_RADAR_FILENAME =
  /^pacz2gmaps3\.(z_cappi020|z_max3d|fct_z_cappi020|fct_z_max)\.\d{8}\.\d{4}\.\d+\.png$/;

function buildApiRouter(): express.Router {
  const router = express.Router();

  // Allow cross-origin requests from static frontend deployments (e.g. tomatplay.com/meteo)
  router.use((req: Request, res: Response, next: express.NextFunction) => {
    const rawCors = (process.env.CORS_ORIGIN || '*').trim();
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin : '';

    if (rawCors === '*') {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else {
      const allowedList = rawCors
        .split(',')
        .map((o) => o.trim())
        .filter(Boolean);
      if (requestOrigin && allowedList.includes(requestOrigin)) {
        res.setHeader('Access-Control-Allow-Origin', requestOrigin);
        res.setHeader('Vary', 'Origin');
      } else if (allowedList.length === 1) {
        res.setHeader('Access-Control-Allow-Origin', allowedList[0]);
      }
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    // Support Chrome Private Network Access when https://tomatplay.com/meteo calls http://localhost:3000
    if (req.headers['access-control-request-private-network'] === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  router.get('/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'tomatplay-meteo',
      mode: API_ONLY ? 'api-only' : IS_PROD ? 'production' : 'development',
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/radar/frames', async (req: Request, res: Response) => {
    try {
      const productParam = req.query.product === 'maxz' ? 'maxz' : 'cappi';
      const force = req.query.refresh === '1';
      const hasLat = typeof req.query.lat === 'string' && req.query.lat.trim() !== '';
      const hasLon = typeof req.query.lon === 'string' && req.query.lon.trim() !== '';
      const lat = hasLat ? Number(req.query.lat) : DEFAULT_LOCATION.lat;
      const lon = hasLon ? Number(req.query.lon) : DEFAULT_LOCATION.lon;

      const useChmi =
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        isInsideChmiCoverage(lat, lon);

      const data = useChmi
        ? await loadRadarFrames(productParam, force)
        : await loadRainViewerFrames(force);
      res.json(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load radar frames';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/radar/global-tile/:frameId/:z/:x/:y', async (req: Request, res: Response) => {
    try {
      const { frameId, z: zStr, x: xStr, y: yStr } = req.params;
      if (!/^rv-\d+$/.test(frameId)) {
        res.status(400).json({ error: 'Invalid frameId' });
        return;
      }
      const z = Number(zStr);
      const x = Number(xStr);
      const y = Number(yStr);
      if (!Number.isInteger(z) || z < 0 || z > 7) {
        res.status(400).json({ error: 'Invalid zoom level' });
        return;
      }
      const maxTile = (1 << z) - 1;
      if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > maxTile || y > maxTile) {
        res.status(400).json({ error: 'Invalid tile coordinates' });
        return;
      }

      let target = rainviewerPathMap.get(frameId);
      if (!target) {
        await loadRainViewerFrames(false);
        target = rainviewerPathMap.get(frameId);
      }
      if (!target) {
        res.status(404).json({ error: 'Radar frame expired' });
        return;
      }

      const cacheKey = `rv:${frameId}:${z}:${x}:${y}`;
      let imgBuffer = getTileCache(cacheKey);
      if (!imgBuffer) {
        const upstreamUrl = `${target.host}${target.path}/256/${z}/${x}/${y}/2/1_1.png`;
        imgBuffer = await fetchBuffer(upstreamUrl, 8000);
        setTileCache(cacheKey, imgBuffer, 15 * 60 * 1000);
      }

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.send(imgBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load global radar tile';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/radar/tile/:product/:kind/:filename', async (req: Request, res: Response) => {
    try {
      const { product, kind, filename } = req.params;
      if (product !== 'cappi' && product !== 'maxz') {
        res.status(400).json({ error: 'Invalid radar product' });
        return;
      }
      if (kind !== 'history' && kind !== 'forecast') {
        res.status(400).json({ error: 'Invalid radar frame kind' });
        return;
      }
      if (!VALID_RADAR_FILENAME.test(filename)) {
        res.status(400).json({ error: 'Invalid radar filename' });
        return;
      }

      const phase: PrecipPhase = req.query.phase === 'snow' ? 'snow' : 'rain';
      const cacheKey = `${kind}:${product}:${phase}:v4:${filename}`;
      let imgBuffer = getTileCache(cacheKey);

      if (!imgBuffer) {
        if (kind === 'forecast') {
          const rawKey = `raw-fct:${product}:${filename}`;
          let rawBuffer = getTileCache(rawKey);
          if (!rawBuffer) {
            await loadRadarFrames(product, true);
            rawBuffer = getTileCache(rawKey);
          }
          if (!rawBuffer) {
            res.status(404).json({ error: 'Forecast radar frame expired' });
            return;
          }
          imgBuffer = stripAndStyleChmiRadar(rawBuffer, phase);
          setTileCache(cacheKey, imgBuffer, 15 * 60 * 1000);
        } else {
          const histDir = product === 'cappi' ? 'pseudocappi2km/png' : 'maxz/png';
          const upstreamUrl = `${CHMI_BASE}/${histDir}/${filename}`;
          const rawBuffer = await fetchBuffer(upstreamUrl, 8000);
          imgBuffer = stripAndStyleChmiRadar(rawBuffer, phase);
          setTileCache(cacheKey, imgBuffer, 15 * 60 * 1000);
        }
      }

      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.send(imgBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load radar image';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/clouds/tile', async (req: Request, res: Response) => {
    try {
      const rawTime = typeof req.query.time === 'string' ? req.query.time : '';
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00Z$/.test(rawTime)) {
        res.status(400).json({ error: 'Invalid cloud timestamp' });
        return;
      }
      const rawLead = typeof req.query.lead === 'string' ? Number(req.query.lead) : 0;
      if (!Number.isInteger(rawLead) || rawLead < 0 || rawLead > 90) {
        res.status(400).json({ error: 'Invalid cloud lead minutes' });
        return;
      }
      const imgBuffer = await renderAdvectedCloudPng(rawTime, rawLead);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.send(imgBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load cloud tile';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/forecast', async (req: Request, res: Response) => {
    try {
      const force = req.query.refresh === '1';
      const hasLat = typeof req.query.lat === 'string' && req.query.lat.trim() !== '';
      const hasLon = typeof req.query.lon === 'string' && req.query.lon.trim() !== '';

      let lat = DEFAULT_LOCATION.lat;
      let lon = DEFAULT_LOCATION.lon;

      if (hasLat || hasLon) {
        const parsedLat = Number(req.query.lat);
        const parsedLon = Number(req.query.lon);
        if (
          !Number.isFinite(parsedLat) ||
          !Number.isFinite(parsedLon) ||
          parsedLat < -90 ||
          parsedLat > 90 ||
          parsedLon < -180 ||
          parsedLon > 180
        ) {
          res.status(400).json({ error: 'Neplatné souřadnice (lat/lon)' });
          return;
        }
        lat = Number(parsedLat.toFixed(4));
        lon = Number(parsedLon.toFixed(4));
      }

      const rawName = typeof req.query.name === 'string' ? req.query.name.trim() : '';
      const rawRegion = typeof req.query.region === 'string' ? req.query.region.trim() : '';
      const rawCountry = typeof req.query.country === 'string' ? req.query.country.trim() : '';
      const rawCountryCode =
        typeof req.query.countryCode === 'string'
          ? req.query.countryCode.trim().toUpperCase().slice(0, 2)
          : '';

      const location: ForecastLocationInput = {
        name: (rawName || (hasLat ? `${lat.toFixed(2)}°, ${lon.toFixed(2)}°` : DEFAULT_LOCATION.name)).slice(0, 80),
        region: (rawRegion || (hasLat ? '' : DEFAULT_LOCATION.region)).slice(0, 80),
        country: (rawCountry || (hasLat ? '' : DEFAULT_LOCATION.country)).slice(0, 80),
        countryCode: rawCountryCode || (hasLat ? '' : DEFAULT_LOCATION.countryCode),
        lat,
        lon,
      };

      const data = await loadYrForecast(location, force);
      res.json(data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load yr.no forecast';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/locations/search', async (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      if (q.length < 2 || q.length > 100) {
        res.json({ results: [] });
        return;
      }
      const lang = sanitizeAcceptLanguage(req.query.lang);
      const results = await searchLocations(q, lang);
      res.json({ results });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nepodařilo se vyhledat místo';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/locations/reverse', async (req: Request, res: Response) => {
    try {
      const lat = Number(req.query.lat);
      const lon = Number(req.query.lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        res.status(400).json({ error: 'Neplatné souřadnice' });
        return;
      }
      const lang = sanitizeAcceptLanguage(req.query.lang);
      const location = await reverseGeocodeLocation(lat, lon, lang);
      res.json({ location });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nepodařilo se určit název místa';
      res.status(502).json({ error: msg });
    }
  });

  router.get('/locations/localize', async (req: Request, res: Response) => {
    try {
      const lat = Number(req.query.lat);
      const lon = Number(req.query.lon);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lon) ||
        lat < -90 ||
        lat > 90 ||
        lon < -180 ||
        lon > 180
      ) {
        res.status(400).json({ error: 'Invalid coordinates' });
        return;
      }
      const lang = sanitizeAcceptLanguage(req.query.lang);
      const name = typeof req.query.name === 'string' ? req.query.name : undefined;
      const osmKey = typeof req.query.osmKey === 'string' ? req.query.osmKey : undefined;
      const location = await localizeLocationDetails({ lat, lon, name, osmKey, lang });
      res.json({ location });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to localize location';
      res.status(502).json({ error: msg });
    }
  });

  return router;
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  const apiRouter = buildApiRouter();
  // Support both root (/) and subpath (/meteo) deployments
  app.use('/api', apiRouter);
  app.use('/meteo/api', apiRouter);

  if (API_ONLY) {
    app.get('/', (_req: Request, res: Response) => {
      res.json({
        ok: true,
        service: 'tomatplay-meteo-api',
        endpoints: ['/api/health', '/api/radar/frames', '/api/forecast', '/api/locations/search'],
      });
    });
  } else if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    // Ensure /meteo redirects to /meteo/ (preserving query params) so ./assets/* resolves under /meteo/
    app.use((req: Request, res: Response, next: express.NextFunction) => {
      if (req.method === 'GET' && req.originalUrl.split('?')[0] === '/meteo') {
        const qsIndex = req.originalUrl.indexOf('?');
        const qs = qsIndex >= 0 ? req.originalUrl.slice(qsIndex) : '';
        res.redirect(302, `/meteo/${qs}`);
        return;
      }
      next();
    });
    app.use('/', express.static(distDir, { index: false }));
    app.use('/meteo', express.static(distDir, { index: false }));

    const indexHtml = path.join(distDir, 'index.html');
    app.get(['/', '/meteo', '/meteo/*'], (_req: Request, res: Response) => {
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output missing. Run npm run build.');
      }
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    const modeLabel = API_ONLY ? 'API-only' : IS_PROD ? 'production' : 'development';
    console.log(`TomatPlay Meteo (${modeLabel}) listening on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
