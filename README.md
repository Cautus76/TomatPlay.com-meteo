# TomatPlay Meteo — Free Weather Radar Without Ads

A clean, ad-free, real-time precipitation radar and weather forecast web application built with React, TypeScript, Tailwind CSS, Leaflet, and Express.

Repository: [`Cautus76/Free-Weather-Radar-Without-Ads`](https://github.com/Cautus76/Free-Weather-Radar-Without-Ads)

## Features

- **Real-Time Precipitation Radar & Satellite Clouds**:
  - **Czechia & Central Europe**: ČHMÚ Open Data composite radar (`CAPPI 2 km` / `MAXZ`) with 2-hour history and +60-minute forecast, temperature-aware rain/snow styling, and EUMETSAT advected cloud layers.
  - **Global Coverage**: Automatic **RainViewer** precipitation radar fallback for locations worldwide outside ČHMÚ extent.
- **Weather Forecast (`yr.no`)**: MET Norway Locationforecast 2.0 providing current conditions, 12-hour timeline, and 3-day outlook.
- **Global Location Search & Persistence**:
  - Search any city, village, or town worldwide via OpenStreetMap Nominatim, use browser geolocation, or enter custom coordinates.
  - Saved location persists automatically via `localStorage`, a 1-year cookie fallback, and shareable URL query parameters (`?lat=...&lon=...&name=...`).
  - Quick **Center** button in the top-right corner of the map to fly back to the saved location.
- **Automatic Local Time & Multi-Language UI**:
  - Resolves the target location's exact IANA timezone (DST-aware) so the header clock, radar timeline, and forecast days always reflect local time at the selected place.
  - Automatically switches UI language, regional date/time format (`en-US` 12-hour AM/PM vs. `en-GB` 24-hour, etc.), wind compass labels, weather descriptions, and localized place/region names across **21 languages** in **35 regional variants** (`cs-CZ`, `sk-SK`, `en-US`, `en-GB`, `en-AU`, `en-CA`, `en-NZ`, `en-IE`, `de-DE/AT/CH`, `pl-PL`, `fr-FR/CA/BE/CH`, `es-ES/419`, `it-IT`, `pt-PT/BR`, `nl-NL/BE`, `nb-NO`, `sv-SE`, `da-DK`, `fi-FI`, `hu-HU`, `hr-HR`, `uk-UA`, `tr-TR`, `ja-JP`, `ko-KR`, `zh-CN/TW`), with manual override in Settings.
- **Subpath-Ready**: Preconfigured with relative asset paths (`./assets/`) and `/api` + `/meteo/api` routing so it runs seamlessly both at `/` and under `/meteo/`.

## Quick Start (Local Development)

Requires **Node.js 22+**.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`.

### Production Build

```bash
npm run build
NODE_ENV=production PORT=3000 npm start
```

## Deployment

### 1. Render.com (One-Click Blueprint)

This repository includes `render.yaml`:
1. Push your repository to GitHub (`Cautus76/Free-Weather-Radar-Without-Ads`).
2. In Render, choose **New → Blueprint**, select the repository, and click **Apply**.
3. Render builds with `npm ci && npm run build` and starts `NODE_ENV=production node server.ts` (free plan supported).

### 2. Wedos Static Hosting (`tomatplay.com/meteo`) + Local Mac Node.js Server

Upload the built frontend (`dist/`) to Wedos (`/www/meteo/`) while running the Node.js backend locally on your Mac:

1. **Start the Node.js API server on your Mac**:
   ```bash
   npm install
   CORS_ORIGIN=https://tomatplay.com npm run server:mac
   ```
   (Runs on `http://0.0.0.0:3000`, healthcheck at `/api/health`.)

2. **Expose your Mac server over HTTPS (recommended for all browsers & mobile visitors)**:
   ```bash
   # Using Cloudflare Tunnel (free, no interstitial page for radar PNG tiles):
   cloudflared tunnel --url http://localhost:3000
   ```
   Or bind a permanent subdomain such as `https://meteo-api.tomatplay.com`.

   *(Note: Chrome/Edge on your own Mac can also reach `http://localhost:3000/api` directly from `https://tomatplay.com/meteo` thanks to Private Network Access headers, whereas Safari and external visitors require an HTTPS tunnel URL.)*

3. **Build for Wedos and upload `dist/`**:
   ```bash
   VITE_API_BASE=https://your-mac-tunnel-or-subdomain/api npm run build:wedos
   ```
   Upload all contents of `dist/` (including `.htaccess`) to `/www/meteo/` on Wedos via FTP/WebFTP.

   You can also override the API URL at runtime without rebuilding via `?api=https://your-url/api` (saved in `localStorage`) or `?api=reset` to restore default.

### 3. VPS with Nginx Subpath (`/meteo`)

Run the Node server on port `3000` (e.g., via `pm2` or `systemd`) and proxy `/meteo`:

```nginx
location /meteo {
  proxy_pass http://127.0.0.1:3000;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}
```

## Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `PORT` | HTTP server port | `3000` |
| `NODE_ENV` | Set to `production` to serve `dist/` | development |
| `API_ONLY` | Set to `true` to run only `/api` routes (ideal for Mac backend) | `false` |
| `CORS_ORIGIN` | Allowed CORS origin(s) for `/api` routes (comma-separated or `*`) | `*` |
| `VITE_API_BASE` | Optional build-time API base URL for static hosting | auto (`/api` or `/meteo/api`) |

## Data Sources

- **ČHMÚ Open Data** — Czechia radar composites (`CAPPI`, `MAXZ`)
- **EUMETSAT** — Satellite cloud cover imagery
- **RainViewer** — Global precipitation radar fallback
- **MET Norway (`yr.no`)** — Locationforecast 2.0 weather data
- **OpenStreetMap Nominatim** — Location search and reverse localization
- **Open-Meteo** — Coordinate-to-IANA timezone lookup
