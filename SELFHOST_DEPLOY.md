# Self-Hosted Deployment Guide (Docker Compose)

Deploy the entire **Rheo** stack (**PostgreSQL**, **API + Admin Panel**, and **Web App / PWA**) with a single `docker compose up -d --build` behind **Caddy** on one domain — either with automatic Let's Encrypt HTTPS or behind **Cloudflare Tunnel**.

Internally, `api` and `web` stay completely agnostic of each other. Caddy sits in front and exposes everything on a single origin:

| Path | Upstream | What it serves |
|---|---|---|
| `/` | `web` (static files) | **Web App / PWA** (driver & passenger interface) |
| `/admin` | `api:3000` | **Admin Panel** (when `ADMIN_PASSWORD` is set) |
| `/api/*` | `api:3000` (strips `/api`) | **REST API & WebSockets** (`/api/ws`, `/api/ws/location`) |
| `/health` | `api:3000` | Healthcheck (`{"ok":true}`) |

---

## 1. Prerequisites

- A Linux server (or homelab host) with **Docker** and **Docker Compose** (`docker compose version`) installed.
- A domain you control (for example, `rheo.yourdomain.com`).
- The repository cloned on your server:
  ```bash
  git clone <your-repo-url> rheo
  cd rheo
  ```

---

## 2. Create `.env`

Copy `.env.example` to `.env` in the repository root (`.env` is gitignored):

```bash
cp .env.example .env
```

### Generate secrets

```bash
# 1) Required: JWT_SECRET (32+ characters)
openssl rand -base64 48 | tr '+/' '-_' | tr -d '='

# 2) Optional: VAPID keys for PWA Web Push notifications (daily reminder & route-started alerts)
docker run --rm node:24-alpine npx --yes web-push generate-vapid-keys
```

### Configure `.env`

```env
# Required
JWT_SECRET=<paste-generated-jwt-secret>
POSTGRES_PASSWORD=<choose-a-strong-password>

# Optional: enables /admin (must be 12+ characters; leave empty to disable)
ADMIN_PASSWORD=<choose-admin-password-12plus-chars>

# Optional: PWA Web Push notifications (leave empty to skip)
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:admin@yourdomain.com

# Daily reminder & route schedule timezone
REMINDER_ENABLED=true
REMINDER_TIME=06:30
REMINDER_TIMEZONE=America/Caracas

# Driving routes & live ETA (zero API key: OSRM + Valhalla fallback, cached in Postgres)
ROUTING_ENABLED=true
OSRM_BASE_URL=
VALHALLA_URL=
ROUTES_CACHE_TTL_MINUTES=60

# Entry point (see Step 3)
# - Direct HTTPS with Caddy: set SITE_ADDRESS=rheo.yourdomain.com (ports 80 & 443 open)
# - Behind Cloudflare Tunnel or another reverse proxy: keep SITE_ADDRESS=:80
SITE_ADDRESS=:80
WEB_PORT=80
WEB_HTTPS_PORT=443
```

> [!TIP]
> `EXPO_PUBLIC_API_URL` defaults to `/api` (same origin), so you do **not** need a second API subdomain and you do **not** need to rebuild `web` if you ever change domains.

---

## 3. Choose How to Expose HTTPS

Browsers require **HTTPS** on phones for live GPS tracking and PWA installation / push notifications. Pick one of the two options below:

### Option A — Automatic HTTPS directly with Caddy (VPS with public IP)

1. Point an `A` / `AAAA` DNS record for `rheo.yourdomain.com` to your server's IP.
2. Ensure ports **80** and **443** are open in your firewall.
3. In `.env`, set:
   ```env
   SITE_ADDRESS=rheo.yourdomain.com
   ```
   Caddy will automatically obtain and renew a Let's Encrypt TLS certificate on first start.

### Option B — Cloudflare Tunnel (no open ports required)

1. Keep `SITE_ADDRESS=:80` in `.env` (if port `80` is already taken on your host, set e.g. `WEB_PORT=8080`).
2. In **Cloudflare Zero Trust → Networks → Tunnels → your tunnel → Public Hostname**, add **one single hostname**:
   - **Hostname:** `rheo.yourdomain.com`
   - **Type:** `HTTP`
   - **URL:** `localhost:80` *(or `localhost:8080` if you changed `WEB_PORT`)*
3. Verify Cloudflare Dashboard settings:
   - **Network → WebSockets:** **ON** (enabled by default).
   - **SSL/TLS:** **Full** or **Full (strict)** works out of the box with Cloudflare Tunnels.
   - *(Optional)* Add a **Cloudflare Access** policy on `rheo.yourdomain.com/admin*` for extra protection on top of `ADMIN_PASSWORD`.

---

## 4. Start & Verify

Build and start the entire stack with a single command:

```bash
docker compose up -d --build
```

Check containers and health:

```bash
docker compose ps
docker compose logs -f api web
curl https://rheo.yourdomain.com/health
# Expected: {"ok":true}
```

### Open Rheo

- **Admin Panel:** `https://rheo.yourdomain.com/admin` — sign in with `ADMIN_PASSWORD` to create companies, routes, drivers, and passengers.
- **Web App (PWA):** `https://rheo.yourdomain.com` — open on a phone and tap **Install app** (Android Chrome) or **Add to Home Screen** (iOS Safari).
- *(Optional)* Seed demo accounts (`chofer@carreras.dev`, `usuario1@carreras.dev`–`usuario4@carreras.dev`, password `carreras123`):
  ```bash
  docker compose exec api node scripts/seed.ts
  ```

---

## 5. Updating Later

```bash
git pull
docker compose up -d --build
```

*(If you prefer pulling the prebuilt API image from GHCR instead of building `backend/` on the server, run `docker compose -f docker-compose.prod.yml up -d --build` with `API_IMAGE=ghcr.io/<owner>/<repo>-api:main` in `.env`.)*

---

## 6. Troubleshooting

- **Redirect loop or SSL errors behind Cloudflare Tunnel / reverse proxy:** Make sure `SITE_ADDRESS=:80` in `.env` so Caddy serves plain HTTP internally while your tunnel/proxy terminates TLS.
- **Login rate-limit (`429`) affecting multiple users together:** `TRUST_PROXY` defaults to `true` in `docker-compose.yml` so Fastify reads the real client IP from Caddy / Cloudflare headers. Keep it `true`.
- **Port 80 or 443 already in use on the host:** Set `WEB_PORT=8080` and `WEB_HTTPS_PORT=8443` in `.env` (useful when running behind Cloudflare Tunnel or another reverse proxy on the same machine).
- **WebSockets disconnecting / GPS not updating live:** Confirm **Network → WebSockets** is enabled in Cloudflare and that you open the app over `https://` (so WebSockets connect over `wss://.../api/ws` and `wss://.../api/ws/location`).
- **PWA still showing an old version after an update:** Wait a moment or refresh once for the updated Service Worker (`mobile/public/sw.js`) to activate; Caddy already sends `Cache-Control: no-cache` on `index.html`, `sw.js`, and `manifest.json`.
