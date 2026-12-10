# Rheo

**Rheo** is a private company transport app that connects **drivers** and **passengers** in real time.

## How it works

1. **Daily reminder (6:30 AM):** Users who enable notifications receive a morning reminder to open the app if they plan to use transport that day.
2. **Scheduled pre-confirmation:** Routes can define a daily opening time (for example, `Mañana` at 6:00 AM, `Norte` at 4:45 PM, and `Sur` at 5:35 PM). Once a route opens, passengers can confirm (**"Usaré el transporte"**) before the driver starts driving, without triggering any notification.
3. **Driver starts a route:** The driver selects a company (if they drive for more than one) and starts the route when they begin driving. Passengers who already confirmed are included automatically, and everyone in that company is notified right away.
4. **Passengers join:** Passengers who didn't confirm ahead of time can still tap **"Usaré el transporte"** while the route is active. Those who don't need it don't have to do anything.
5. **Live GPS tracking (pickup routes):**
   - **Passenger view:** Shows the driver moving on the map and alerts the passenger when the driver is within **200 meters**.
   - **Driver view:** Shows a full map with the live location of all waiting passengers and a **"Más cercano"** button to focus on the closest passenger while driving.
   - **Automatic pickup confirmation:** When the driver gets within **10 meters** of a waiting passenger, their stop is confirmed automatically.
6. **Dropoff routes:** Take passengers home with manual stop confirmation (no GPS map needed).
7. **End of trip & PDF report:** Once all stops are confirmed, the driver finishes the route and can export a PDF passenger list.

---

## Roles & Companies

Rheo is a **private app** (there is no public sign-up). An administrator creates accounts and assigns each user to their company:

- **Passengers** belong to one company and only see routes for that company.
- **Drivers** can belong to one or more companies and choose which company's route to run from the top of the screen.
- **Companies** each have their own routes (pickup or dropoff), their own active trips, and their own route rotation.

---

## Project layout

- `backend/` — Server that manages accounts, companies, trips, live GPS, notifications, PDF reports, and the admin panel.
- `mobile/` — The driver and passenger app (runs on Android, iOS, and as an installable web app / PWA).
- `deploy/` — Optional Docker setup for self-hosting the web app.

---

## Quick start (local)

### 1. Start the server and database

Make sure you have [Docker](https://www.docker.com/) and [Node.js](https://nodejs.org/) installed.

Create a `.env` file in the project root (you can copy `.env.example`) and set a secret key:

```powershell
# Windows PowerShell
$secret = node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
"JWT_SECRET=$secret" | Set-Content -Encoding ascii .env
```

Start the server and database:

```bash
docker compose up -d --build
```

Create demo accounts (`chofer@carreras.dev` and `usuario1@carreras.dev`–`usuario4@carreras.dev`, password `carreras123`):

```bash
docker compose exec api node scripts/seed.ts
```

The server will be running at `http://localhost:3000`.

### 2. Start the app

```bash
cd mobile
npm install
EXPO_PUBLIC_API_URL=http://localhost:3000 npx expo start
```

- Press **`w`** to open the app in your browser.
- To test both driver and passenger at the same time on one computer, open a second browser window in incognito mode.
- **Testing on a phone:** Use HTTPS (for example, your Railway deployment) so the phone's browser allows GPS and PWA notifications.

---

## Admin panel

Set `ADMIN_PASSWORD` (at least 12 characters) in your `.env` file, then open **`http://localhost:3000/admin`**.

From the admin panel you can:
- Create, edit, and delete **companies** and their **routes** (pickup or dropoff, in rotation order).
- Create, edit, and delete **drivers** and **passengers**, change roles, and reset passwords.
- View trip history and export reports.

---

## Notifications & 6:30 AM reminder

Rheo sends notifications for:
- **Started routes** (when the driver begins a route).
- **Daily 6:30 AM reminder** (reminding users to open the app if they will use transport).
- **Driver nearby** (when the driver is within 200 m of a waiting passenger).

To enable background notifications on the **web app (PWA)**, generate a pair of VAPID keys once and add them to your server's environment variables:

```bash
npx --prefix backend web-push generate-vapid-keys
```

Add these to your `.env` (or Railway variables):

| Setting | Default | Description |
|---|---|---|
| `JWT_SECRET` | *(required)* | Secret key (32+ characters) for user logins |
| `POSTGRES_PASSWORD` | `carreras` | Database password |
| `ADMIN_PASSWORD` | *(disabled)* | Password (12+ characters) to enable `/admin` |
| `VAPID_PUBLIC_KEY` | *(optional)* | Public key for PWA push notifications |
| `VAPID_PRIVATE_KEY` | *(optional)* | Private key for PWA push notifications |
| `REMINDER_ENABLED` | `true` | Turn the daily morning reminder on or off |
| `REMINDER_TIME` | `06:30` | Time of day (`HH:MM`) to send the reminder |
| `REMINDER_TIMEZONE` | `America/Caracas` | Timezone used for the daily reminder |

---

## Deploying online (Railway)

Rheo is ready to deploy on [Railway](https://railway.app/) with HTTPS out of the box (required for phone GPS and PWA install/notifications):

1. **Database:** Add a PostgreSQL service to your Railway project.
2. **Backend service:** Point to the `backend` folder. Set `DATABASE_URL=${{Postgres.DATABASE_URL}}`, `JWT_SECRET`, `TRUST_PROXY=true`, and optionally `ADMIN_PASSWORD` + your `VAPID_*` keys. Set healthcheck to `/health`.
3. **Web app (PWA) service:** Point to the `mobile` folder. Set `EXPO_PUBLIC_API_URL=https://<your-backend-domain>` and generate a public domain.

Once deployed, users can open the web app link on their phone and tap **Install app** (Android Chrome) or **Add to Home Screen** (iOS Safari).

---

## Native iOS build (macOS + Xcode)

For building and signing the native iOS app on a Mac (Simulator, physical iPhone, or `.ipa` archive), see [mobile/IOS_BUILD.md](mobile/IOS_BUILD.md).

---

## Running tests

```bash
# Backend tests & typecheck
cd backend
npm test
npm run typecheck

# Mobile tests & typecheck
cd mobile
npm test
npm run typecheck
```
