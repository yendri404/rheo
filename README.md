# Rheo

Private company transport app that connects **drivers** and **passengers** in real time — from daily pre-confirmation and live turn-by-turn pickup maps to automatic stop confirmation and PDF trip reports.

> [!NOTE]
> Rheo is a **private app** with no public sign-up. An administrator creates accounts and assigns each person to their company from the built-in admin panel.

## Contents

- [What Rheo Does](#what-rheo-does)
- [How a Typical Day Works](#how-a-typical-day-works)
- [Roles & Companies](#roles--companies)
- [Project Structure](#project-structure)
- [Quick Start (Local)](#quick-start-local)
- [Admin Panel](#admin-panel)
- [Configuration & Environment Variables](#configuration--environment-variables)
- [Deploying](#deploying)
- [Testing & Simulators](#testing--simulators)

---

## What Rheo Does

### For Passengers
- **Early opt-in:** Confirm your seat (**"Usaré el transporte"**) as soon as a route's daily opening time arrives — before the driver even starts the trip.
- **Live driver map (pickup routes):** Watch the driver approach in real time on a MapLibre vector map.
- **"Eres el próximo" & live ETA:** When you are the driver's next stop, see a live `MM:SS` countdown calculated from real driving routes, highlighted as the driver gets close.
- **200 m proximity alert:** Get alerted automatically when the driver is within **200 meters** of your location.
- **Cancel anytime before pickup:** Tap **"Ya no lo usaré"** if your plans change (locked once your stop is confirmed).

### For Drivers
- **Multi-company switcher:** Drivers assigned to more than one company pick which company to drive for right from the top bar.
- **Route selector & pre-confirmed list:** Defaults to the currently open scheduled route (or next route in rotation), with manual override and a live preview of passengers who already confirmed.
- **Live navigation map (pickup routes):**
  - Displays all waiting passengers and draws real driving routes (powered by OSRM with Valhalla fallback — **no API key required**).
  - Route lines trim in real time as you drive, and your marker snaps cleanly to drivable roads.
  - Tap any passenger or **"Más cercano"** to route to the closest waiting passenger.
  - **Compass mode:** Toggle the compass button to rotate and lock the map to your driving direction (with magnetic deviation compensation), or switch back to north-up view.
- **Automatic pickup confirmation:** Getting within **10 meters** of a waiting passenger (with accurate GPS ≤ 25 m) confirms their stop automatically; stops can also be confirmed manually.
- **Dropoff routes:** Take passengers home with simple manual stop confirmations and no GPS overhead.
- **PDF passenger list:** Export a formatted PDF report as soon as a trip finishes.

### For Administrators
- Manage **companies**, **routes** (pickup/dropoff, rotation order, and optional opening hours), and **users** from `/admin`.
- Browse **trip history** filtered by company and export PDF reports at any time.

---

## How a Typical Day Works

1. **Morning reminder (`06:30` by default)** — Users who enabled notifications receive a reminder to open the app if they plan to ride today.
2. **Route opens for pre-confirmation** — Routes with a scheduled opening time (e.g. `Mañana` at 6:00 AM, `Norte` at 4:45 PM, `Sur` at 5:35 PM) open silently so passengers can confirm ahead of time.
3. **Driver starts the trip** — Pre-confirmed passengers are added automatically, and everyone in the company is notified that the route has started.
4. **Late opt-ins** — Passengers who didn't pre-confirm can still tap **"Usaré el transporte"** while the trip is active. Everyone else does nothing.
5. **Pickup or dropoff** — Pickup routes use live GPS, driving routes, ETA countdowns, 200 m alerts, and 10 m auto-confirmation; dropoff routes use manual stop confirmation.
6. **Finish & export** — Once every stop is confirmed, the driver ends the trip and can download the PDF passenger list.

---

## Roles & Companies

| Role | Access |
|---|---|
| **Passenger** | Belongs to **one** company and only sees that company's routes and trips. |
| **Driver** | Can belong to **one or more** companies and switches between them from the top of the screen. |
| **Admin** | Signs into `/admin` with the master `ADMIN_PASSWORD` to manage companies, routes, users, and trip reports. |

Each **company** has its own routes, rotation order, scheduled opening times, and active trips — completely isolated from other companies.

---

## Project Structure

| Folder | Purpose |
|---|---|
| `backend/` | Fastify 5 + PostgreSQL API (Node.js ≥ 24): auth, companies, trips, WebSocket live GPS & ETA relay, OSRM/Valhalla route caching, Expo & Web Push notifications, PDF reports, and the static `/admin` panel. |
| `mobile/` | Expo + React Native app (Android, iOS, and installable PWA via React Native Web + MapLibre). |
| `deploy/` | Self-hosted Caddy reverse proxy & web build config used by `docker-compose.yml` to serve the PWA, API (`/api/*`), and `/admin` on a single origin. |

---

## Quick Start (Local)

**Prerequisites:** [Docker](https://www.docker.com/) and [Node.js](https://nodejs.org/) (v24+ if running the backend outside Docker).

### 1. Configure `.env`

Copy `.env.example` to `.env` in the project root and set a `JWT_SECRET` (at least 32 characters):

```bash
# macOS / Linux
cp .env.example .env
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('base64url'))"
```

```powershell
# Windows PowerShell
Copy-Item .env.example .env
node -e "console.log('JWT_SECRET=' + require('crypto').randomBytes(48).toString('base64url'))"
```

Paste the generated `JWT_SECRET=...` line into `.env` (and optionally set `ADMIN_PASSWORD` to enable `/admin`).

### 2. Start everything (database + API + web app)

```bash
docker compose up -d --build
```

Seed demo data (company **Eureka** with routes `Mañana`, `Norte`, `Sur`; driver `chofer@carreras.dev`; passengers `usuario1@carreras.dev`–`usuario4@carreras.dev`; password `carreras123`):

```bash
docker compose exec api node scripts/seed.ts
```

Everything is now running on a single origin:
- **Web App (PWA):** `http://localhost` (or `http://localhost:<WEB_PORT>`)
- **Admin Panel:** `http://localhost/admin` (when `ADMIN_PASSWORD` is set)
- **API:** `http://localhost/api` (also reachable locally at `http://localhost:3000`)

### 3. Optional: run Expo dev server for hot reload

If you are actively developing the mobile/web UI, copy `mobile/.env.example` to `mobile/.env` (`EXPO_PUBLIC_API_URL=http://localhost:3000`) and run:

```bash
cd mobile
npm install
npx expo start
```

- Press **`w`** to open the app in your browser.
- Open a second **incognito window** to test driver and passenger side by side on the same machine.

> [!TIP]
> **Testing on a physical phone:** Browsers require **HTTPS** for GPS and PWA push notifications. Point the app at an HTTPS deployment (such as Railway) when testing on a real device.

---

## Admin Panel

Set `ADMIN_PASSWORD` (at least 12 characters) in `.env` and open **`http://localhost/admin`** (or **`https://<your-domain>/admin`** in production; also reachable at `http://localhost:3000/admin` when hitting the API directly).

- **Users (`Usuarios`):** Create, edit, filter, search, and delete drivers and passengers, assign companies, change roles, and generate/reset passwords.
- **Companies (`Empresas`):** Create and edit companies, reorder routes in rotation, pick `Recogida (con mapa)` or `Regreso (sin mapa)`, and set an optional opening time (`Hora de apertura`).
- **Trips (`Carreras`):** View active and past trips by company and export any trip's PDF passenger list.

---

## Configuration & Environment Variables

### Core & Admin

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | *(required)* | PostgreSQL connection string (set automatically by `docker-compose.yml`). |
| `JWT_SECRET` | *(required)* | Secret key (32+ characters) used to sign sessions. |
| `POSTGRES_PASSWORD` | `carreras` | PostgreSQL password used by Docker Compose. |
| `PORT` | `3000` | HTTP port the API listens on. |
| `HOST` | `0.0.0.0` | Network interface to bind to. |
| `TRUST_PROXY` | `false` | Set to `true` behind a reverse proxy (Railway, Caddy, nginx) so rate limits use real client IPs. |
| `ADMIN_PASSWORD` | *(disabled)* | Master password (12+ characters) to enable `/admin`. Leave empty to disable the panel. |

### Push Notifications & Daily Schedule

Rheo sends notifications when a route starts, for the daily morning reminder, and locally when the driver is within 200 m.

To enable background notifications on the **web app (PWA)**, generate VAPID keys once:

```bash
npx --prefix backend web-push generate-vapid-keys
```

| Variable | Default | Description |
|---|---|---|
| `VAPID_PUBLIC_KEY` | *(optional)* | Public VAPID key for PWA Web Push. |
| `VAPID_PRIVATE_KEY` | *(optional)* | Private VAPID key for PWA Web Push. |
| `VAPID_SUBJECT` | `mailto:admin@rheo.app` | Contact `mailto:` or URL advertised to push services. |
| `EXPO_ACCESS_TOKEN` | *(optional)* | Expo Push access token for native mobile builds. |
| `REMINDER_ENABLED` | `true` | Enable or disable the daily reminder notification. |
| `REMINDER_TIME` | `06:30` | Daily reminder time (`HH:MM`). |
| `REMINDER_TIMEZONE` | `America/Caracas` | IANA timezone used for the daily reminder, scheduled route opening times, and service dates. |

### Driving Routes & ETA

Driving polylines and passenger ETAs work out of the box with OpenStreetMap public servers and are cached in memory + PostgreSQL.

| Variable | Default | Description |
|---|---|---|
| `ROUTING_ENABLED` | `true` | Enable or disable driving route lookups and server ETAs. |
| `OSRM_BASE_URL` | `https://router.project-osrm.org` | Primary OSRM routing endpoint. |
| `VALHALLA_URL` | `https://valhalla1.openstreetmap.de/route` | Automatic fallback router if OSRM is slow or unavailable. |
| `ROUTES_CACHE_TTL_MINUTES` | `60` | How long quantized origin → destination routes stay cached in PostgreSQL. |

---

## Deploying

### Self-Hosting with Docker Compose (Single Command)

Rheo's `docker-compose.yml` brings up **PostgreSQL**, the **API**, and the **Web PWA behind Caddy** in a single stack. Internally the API and web app remain completely agnostic, while Caddy serves everything under one domain:

- `/` → Web App (PWA)
- `/admin` → Admin Panel
- `/api/*` → Backend REST API & WebSockets
- `/health` → Healthcheck

1. Copy `.env.example` to `.env` and fill in `JWT_SECRET`, `POSTGRES_PASSWORD`, and (optionally) `ADMIN_PASSWORD` + `VAPID_*` keys.
2. For **automatic Let's Encrypt HTTPS**, set `SITE_ADDRESS=rheo.example.com` in `.env` (with DNS pointing to your server and ports `80`/`443` open). If you already terminate TLS in front (e.g. **Cloudflare Tunnel** or another reverse proxy), leave `SITE_ADDRESS=:80` and point a single upstream to `http://localhost:80` (or `WEB_PORT`).
3. Start the entire stack:

```bash
docker compose up -d --build
```

For a step-by-step server walkthrough (including **Cloudflare Tunnel** and automatic Let's Encrypt HTTPS), see [SELFHOST_DEPLOY.md](SELFHOST_DEPLOY.md).

<details>
<summary><strong>Optional: use the prebuilt GHCR API image (<code>docker-compose.prod.yml</code>)</strong></summary>

If you prefer pulling the prebuilt API image instead of building `backend/` on the server (still includes `db` + `api` + `web` in one stack):

```bash
API_IMAGE=ghcr.io/<owner>/<repo>-api:main JWT_SECRET=... POSTGRES_PASSWORD=... \
  SITE_ADDRESS=rheo.example.com docker compose -f docker-compose.prod.yml up -d --build
```

</details>

### Railway (Alternative — separate managed services)

1. **Database:** Add a **PostgreSQL** service to your Railway project.
2. **Backend service:** Point to `backend/`. Set `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `JWT_SECRET`, `TRUST_PROXY=true`, and optionally `ADMIN_PASSWORD` + your `VAPID_*` keys. Set the healthcheck path to `/health`.
3. **Web app (PWA) service:** Point to `mobile/`. Set `EXPO_PUBLIC_API_URL=https://<your-backend-domain>` and generate a public domain.

Users can then open the web app on their phone and choose **Install app** (Android Chrome) or **Add to Home Screen** (iOS Safari).

### Native iOS Build (macOS + Xcode)

See [mobile/IOS_BUILD.md](mobile/IOS_BUILD.md) for the full guide to building, signing, and archiving the native iOS app.

---

## Testing & Simulators

### Automated Tests & Typechecks

```bash
# Backend
cd backend
npm test
npm run typecheck

# Mobile
cd mobile
npm test
npm run typecheck
```

<details>
<summary><strong>Helpful backend CLI & GPS simulator scripts</strong></summary>

Run these from `backend/` (pass `--api https://...` to target a deployed server):

- **Simulate a realistic phone GPS for street snapping** (drives along real streets with dynamic accuracy area, correlated urban drift, canyon degradation, traffic stops, and occasional GPS spikes):
  ```bash
  npm run simulate:snap -- --start-trip --profile poor
  ```
- **Simulate a realistic pickup route** (drives along real roads to waiting passengers):
  ```bash
  npm run simulate:pickup -- --email chofer@carreras.dev --password carreras123
  ```
- **Simulate a driver driving in a loop** (handy for testing 200 m proximity alerts):
  ```bash
  npm run simulate:driver -- --start-trip
  ```
- **Manage users from the CLI:**
  ```bash
  npm run user:create -- --email ana@example.com --password secret123 --name "Ana" --address "Calle 1" --role passenger --company Eureka
  npm run user:import -- --file scripts/users-template.csv --dry-run
  npm run user:import -- --file users.csv --skip-existing
  npm run user:set-role -- --email ana@example.com --role driver
  ```
  *(Inside Docker: `docker compose exec -T api node scripts/import-users.ts - < users.csv`, or print a fresh template with `npm run user:import -- --template > users.csv`.)*

</details>
