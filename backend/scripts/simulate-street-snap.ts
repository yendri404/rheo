// Realistic smartphone GPS simulator for testing street snapping (without pickup routes).
//
// Unlike `simulate-driver.ts` and `simulate-pickup.ts` (which emit exact coordinates), this script
// drives along real streets and feeds the app phone-like GPS fixes with a dynamic "area of location"
// (`accuracy` radius), temporally-correlated urban multipath drift, per-fix jitter, urban canyons,
// traffic-light stops, corner slow-downs, noisy speed-gated GPS course, interval jitter/stalls,
// coarse cell-tower fallback regressions, and single-fix teleport spikes.
//
// Usage (from backend/):
//   npm run simulate:snap -- --start-trip
//   npm run simulate:snap -- --lat 10.5061 --lng -66.9146 --radius 350 --profile poor --start-trip
//   npm run simulate:snap -- --waypoints "10.5061,-66.9146;10.5090,-66.9120;10.5070,-66.9085" --profile extreme
//   npm run simulate:snap -- --to 10.5095,-66.9080 --once --seed 42
//
// Options:
//   --api           API base URL                                (default http://localhost:3000)
//   --email         driver email                                (default chofer@carreras.dev)
//   --password      driver password                             (default carreras123)
//   --company       company ID (optional if driver has 1)
//   --start-trip    start a pickup trip if none is active
//   --lat --lng     center / starting coordinate                (default 10.5061, -66.9146)
//   --radius        auto-loop radius in meters                  (default 350)
//   --to            optional destination "lat,lng" to drive to
//   --waypoints     optional semicolon-separated "lat,lng;..." anchors
//   --profile       GPS quality: good | urban | poor | extreme  (default poor)
//   --speed         target urban cruising speed in km/h         (default 32)
//   --interval      base ms between GPS fixes                   (default 1500, jittered realistically)
//   --accuracy-min  override minimum normal accuracy radius (m)
//   --accuracy-max  override maximum normal accuracy radius (m)
//   --no-spikes     disable coarse cell/Wi-Fi and teleport spikes
//   --no-stops      disable simulated traffic-light stops
//   --once          drive the route once and exit
//   --seed          integer PRNG seed for reproducible runs
import { parseArgs } from 'node:util';
import {
  createPhoneGpsSimulator,
  createRoadDriver,
  createSeededRng,
  distanceMeters,
  GPS_PROFILES,
  offsetLatLng,
  type GpsProfileName,
  type LatLng,
} from './phone-gps-model.ts';

type RouteOption = { id: string; name: string; kind: 'pickup' | 'dropoff' };
type DriverTripState = {
  companyId: string;
  activeTrip: { id: string; route: { name: string; kind: 'pickup' | 'dropoff' } } | null;
  nextRoute?: RouteOption | null;
  routes?: RouteOption[];
};

// Normalize negative numeric values (`--lng -66.9146` -> `--lng=-66.9146`) so Node's parseArgs
// does not misread a negative longitude/latitude as another CLI flag.
const rawArgs = process.argv.slice(2);
const normalizedArgs: string[] = [];
const numericFlagNames = new Set(['--lat', '--lng', '--to', '--waypoints', '--seed']);
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i]!;
  const next = rawArgs[i + 1];
  if (numericFlagNames.has(arg) && next !== undefined && /^-\d/.test(next)) {
    normalizedArgs.push(`${arg}=${next}`);
    i += 1;
  } else {
    normalizedArgs.push(arg);
  }
}

const { values } = parseArgs({
  args: normalizedArgs,
  options: {
    api: { type: 'string', default: 'http://localhost:3000' },
    email: { type: 'string', default: 'chofer@carreras.dev' },
    password: { type: 'string', default: 'carreras123' },
    company: { type: 'string' },
    'start-trip': { type: 'boolean', default: false },
    lat: { type: 'string', default: '10.5061' },
    lng: { type: 'string', default: '-66.9146' },
    radius: { type: 'string', default: '350' },
    to: { type: 'string' },
    waypoints: { type: 'string' },
    profile: { type: 'string', default: 'poor' },
    speed: { type: 'string', default: '32' },
    interval: { type: 'string', default: '1500' },
    'accuracy-min': { type: 'string' },
    'accuracy-max': { type: 'string' },
    'no-spikes': { type: 'boolean', default: false },
    'no-stops': { type: 'boolean', default: false },
    once: { type: 'boolean', default: false },
    seed: { type: 'string' },
  },
});

function parseProfile(raw: string): GpsProfileName {
  if (raw in GPS_PROFILES) return raw as GpsProfileName;
  throw new Error(`Invalid --profile "${raw}". Expected one of: ${Object.keys(GPS_PROFILES).join(', ')}`);
}

function parseLatLngPair(raw: string, label: string): LatLng {
  const parts = raw.split(',').map((s) => Number(s.trim()));
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    throw new Error(`Invalid ${label} "${raw}". Expected "lat,lng" (e.g. 10.5061,-66.9146).`);
  }
  const [lat, lng] = parts as [number, number];
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error(`Out-of-range ${label}: ${lat}, ${lng}`);
  }
  return { lat, lng };
}

function parseOptionalNumber(raw: string | undefined, label: string): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new Error(`Invalid ${label} "${raw}".`);
  return parsed;
}

const api = values.api.replace(/\/$/, '');
const wsBase = api.replace(/^http/, 'ws');
const profile = parseProfile(values.profile);
const center: LatLng = { lat: Number(values.lat), lng: Number(values.lng) };
if (!Number.isFinite(center.lat) || !Number.isFinite(center.lng)) {
  throw new Error(`Invalid --lat/--lng: ${values.lat}, ${values.lng}`);
}
const radius = Math.max(80, Number(values.radius));
const speedKmh = Math.max(5, Number(values.speed));
const intervalMs = Math.max(500, Number(values.interval));
const accuracyMinMeters = parseOptionalNumber(values['accuracy-min'], '--accuracy-min');
const accuracyMaxMeters = parseOptionalNumber(values['accuracy-max'], '--accuracy-max');
const seed = parseOptionalNumber(values.seed, '--seed');
const rng = seed !== undefined ? createSeededRng(Math.trunc(seed)) : Math.random;

async function request(path: string, init: RequestInit & { token?: string } = {}) {
  const { token, ...rest } = init;
  const response = await fetch(`${api}${path}`, {
    ...rest,
    headers: {
      ...(rest.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

// 1. Login as driver
const login = await request('/auth/login', {
  method: 'POST',
  body: JSON.stringify({ email: values.email, password: values.password }),
});
if (login.status !== 200) throw new Error(`Driver login failed (${login.status}): ${JSON.stringify(login.body)}`);
if (login.body.user.role !== 'driver') throw new Error(`${values.email} is not a driver`);

const driverToken: string = login.body.token;
const companies: Array<{ id: string; name: string }> = login.body.user.companies ?? [];
const companyId: string | undefined = values.company ?? companies[0]?.id;
if (!companyId) throw new Error('Driver has no assigned company');
const companyQuery = `?companyId=${encodeURIComponent(companyId)}`;
console.log(`Logged in as driver "${login.body.user.name}" (company ${companyId})`);

// 2. Ensure a pickup trip is active (the driver map with street snapping renders on pickup trips)
const currentRes = await request(`/trips/current${companyQuery}`, { token: driverToken });
if (currentRes.status !== 200) {
  throw new Error(`Could not load current trip (${currentRes.status}): ${JSON.stringify(currentRes.body)}`);
}
const currentState = currentRes.body as DriverTripState;
if (currentState.activeTrip) {
  if (currentState.activeTrip.route.kind !== 'pickup') {
    throw new Error(
      `Active route "${currentState.activeTrip.route.name}" is "${currentState.activeTrip.route.kind}", not "pickup" (dropoff trips have no map).`,
    );
  }
  console.log(`Reusing active pickup trip: ${currentState.activeTrip.route.name}`);
} else if (values['start-trip']) {
  const pickupRoute =
    (currentState.nextRoute?.kind === 'pickup' ? currentState.nextRoute : null) ??
    currentState.routes?.find((r) => r.kind === 'pickup') ??
    null;
  const started = await request(`/trips${companyQuery}`, {
    method: 'POST',
    token: driverToken,
    ...(pickupRoute ? { body: JSON.stringify({ routeId: pickupRoute.id }) } : {}),
  });
  if (started.status === 201) {
    const trip = started.body?.activeTrip;
    console.log(`Started pickup trip: ${trip?.route?.name ?? '(unknown)'}`);
  } else if (started.body?.error?.code === 'TRIP_ALREADY_ACTIVE') {
    console.log('A trip is already active; reusing it');
  } else {
    throw new Error(`Could not start a pickup trip (${started.status}): ${JSON.stringify(started.body)}`);
  }
} else {
  throw new Error('No active pickup trip. Start one in the app or pass --start-trip.');
}

// 3. Build a realistic real-street path by stitching legs via POST /routing/driving
function buildAnchorWaypoints(): LatLng[] {
  if (values.waypoints) {
    const list = values.waypoints
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map((s, idx) => parseLatLngPair(s, `--waypoints[${idx}]`));
    if (list.length < 2) throw new Error('--waypoints requires at least 2 "lat,lng" points separated by ";"');
    return values.once ? list : [...list, list[0]!];
  }
  if (values.to) {
    const dest = parseLatLngPair(values.to, '--to');
    return values.once ? [center, dest] : [center, dest, center];
  }
  // Default urban neighborhood loop around `center` (north -> east -> south -> west -> north)
  const north = offsetLatLng(center, 0, radius);
  const east = offsetLatLng(center, radius, 0);
  const south = offsetLatLng(center, 0, -radius);
  const west = offsetLatLng(center, -radius, 0);
  return values.once ? [north, east, south, west] : [north, east, south, west, north];
}

function subdivideLine(from: LatLng, to: LatLng, stepMeters = 20): [number, number][] {
  const total = distanceMeters(from, to);
  const steps = Math.max(1, Math.ceil(total / stepMeters));
  const coords: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    coords.push([from.lng + (to.lng - from.lng) * t, from.lat + (to.lat - from.lat) * t]);
  }
  return coords;
}

async function fetchLeg(
  origin: LatLng,
  destination: LatLng,
): Promise<{ coords: [number, number][]; source: string }> {
  const res = await request('/routing/driving', {
    method: 'POST',
    token: driverToken,
    body: JSON.stringify({ origin, destination }),
  });
  const coords = res.body?.route?.coordinates as [number, number][] | undefined;
  if (res.status === 200 && Array.isArray(coords) && coords.length >= 2) {
    const provider = res.body.cached ? 'backend-cache' : (res.body.provider ?? 'backend');
    return { coords, source: String(provider) };
  }

  // Backup: query public OSRM directly if the backend routing service was disabled or timed out.
  try {
    const url =
      `https://router.project-osrm.org/route/v1/driving/` +
      `${origin.lng},${origin.lat};${destination.lng},${destination.lat}` +
      '?overview=full&geometries=geojson&steps=false';
    const osrmRes = await fetch(url, { headers: { accept: 'application/json', 'user-agent': 'Rheo-Sim/1.0' } });
    if (osrmRes.ok) {
      const payload = (await osrmRes.json()) as {
        code?: string;
        routes?: Array<{ geometry?: { coordinates?: [number, number][] } }>;
      };
      const osrmCoords = payload.routes?.[0]?.geometry?.coordinates;
      if (payload.code === 'Ok' && Array.isArray(osrmCoords) && osrmCoords.length >= 2) {
        return { coords: osrmCoords, source: 'osrm-direct' };
      }
    }
  } catch {}

  return { coords: subdivideLine(origin, destination), source: 'straight-line' };
}

const anchors = buildAnchorWaypoints();
const stitchedPath: [number, number][] = [];
let routedLegs = 0;
let fallbackLegs = 0;

for (let i = 0; i < anchors.length - 1; i += 1) {
  // Start each subsequent leg from the exact snapped road endpoint of the previous leg
  // so there are zero discontinuities between legs (and close cleanly onto the first point when looping).
  const prevEnd = stitchedPath[stitchedPath.length - 1];
  const legOrigin: LatLng = prevEnd ? { lat: prevEnd[1], lng: prevEnd[0] } : anchors[i]!;
  const isClosingLeg = !values.once && i === anchors.length - 2 && stitchedPath.length > 0;
  const legDest: LatLng = isClosingLeg
    ? { lat: stitchedPath[0]![1], lng: stitchedPath[0]![0] }
    : anchors[i + 1]!;

  const leg = await fetchLeg(legOrigin, legDest);
  if (leg.source !== 'straight-line') routedLegs += 1;
  else fallbackLegs += 1;
  for (const pt of leg.coords) {
    const prev = stitchedPath[stitchedPath.length - 1];
    if (prev && Math.abs(prev[0] - pt[0]) < 1e-7 && Math.abs(prev[1] - pt[1]) < 1e-7) continue;
    stitchedPath.push(pt);
  }
}

let totalRouteMeters = 0;
for (let i = 0; i < stitchedPath.length - 1; i += 1) {
  const a = stitchedPath[i]!;
  const b = stitchedPath[i + 1]!;
  totalRouteMeters += distanceMeters({ lat: a[1], lng: a[0] }, { lat: b[1], lng: b[0] });
}

console.log(
  `Street path ready: ${(totalRouteMeters / 1000).toFixed(2)} km (${stitchedPath.length} pts; ` +
    `${routedLegs} routed leg${routedLegs === 1 ? '' : 's'}${fallbackLegs > 0 ? `, ${fallbackLegs} straight-line fallback` : ''})`,
);
if (fallbackLegs > 0) {
  console.log('Warning: backend routing was unavailable for some legs; using straight-line fallback.');
}

// 4. Initialize realistic vehicle driver and smartphone GPS simulator
const roadDriver = createRoadDriver(stitchedPath, {
  cruiseSpeedKmh: speedKmh,
  loop: !values.once,
  enableStops: !values['no-stops'],
  rng,
});

const phoneGps = createPhoneGpsSimulator({
  profile,
  baseIntervalMs: intervalMs,
  accuracyMinMeters,
  accuracyMaxMeters,
  enableSpikes: !values['no-spikes'],
  rng,
});

const profileCfg = GPS_PROFILES[profile];
console.log(
  `Phone GPS simulator: profile=${profile} (acc ~${accuracyMinMeters ?? profileCfg.accuracyMinMeters}-${accuracyMaxMeters ?? profileCfg.accuracyMaxMeters}m, ` +
    `canyon ${profileCfg.canyonAccuracyMinMeters}-${profileCfg.canyonAccuracyMaxMeters}m, ` +
    `spikes=${values['no-spikes'] ? 'off' : 'on'}, stops=${values['no-stops'] ? 'off' : 'on'}, ` +
    `cruise=${speedKmh}km/h${seed !== undefined ? `, seed=${Math.trunc(seed)}` : ''}). Ctrl+C to stop.`,
);

// 5. Connect to /ws/location and stream phone-like GPS fixes with realistic variable intervals
let socket: WebSocket | null = null;
let tickTimer: ReturnType<typeof setTimeout> | undefined;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let stopping = false;
let fixNumber = 0;
let lastTickAt = Date.now();

function shutdown(): void {
  if (stopping) return;
  stopping = true;
  clearTimeout(tickTimer);
  clearTimeout(reconnectTimer);
  socket?.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function emitNextFix(): void {
  if (stopping) return;
  const now = Date.now();
  const dtMs = fixNumber === 0 ? intervalMs : Math.max(250, now - lastTickAt);
  lastTickAt = now;

  const truth = fixNumber === 0 ? roadDriver.current() : roadDriver.step(dtMs);
  const fix = phoneGps.sample(truth, dtMs);
  fixNumber += 1;

  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(
      JSON.stringify({
        type: 'position',
        lat: fix.reported.lat,
        lng: fix.reported.lng,
        heading: fix.heading,
        accuracy: fix.accuracy,
        speed: fix.speed,
        targetUserId: null,
        simulated: true,
      }),
    );
  }

  const regimeTag = `[${fix.regime}]`.padEnd(16);
  const kmh = Math.round(fix.speed * 3.6);
  const hdg = fix.heading !== null ? `${String(fix.heading).padStart(3, '0')}°` : '--- ';
  console.log(
    `#${String(fixNumber).padStart(4)} ${regimeTag} ` +
      `gps=${fix.reported.lat.toFixed(5)},${fix.reported.lng.toFixed(5)} ` +
      `(truth=${fix.truth.lat.toFixed(5)},${fix.truth.lng.toFixed(5)}) | ` +
      `err=${fix.errorMeters.toFixed(1).padStart(5)}m acc=±${fix.accuracy.toFixed(1).padStart(5)}m | ` +
      `${String(kmh).padStart(2)}km/h hdg=${hdg} | next=${(fix.nextDelayMs / 1000).toFixed(1)}s`,
  );

  if (truth.finished) {
    console.log(`Finished route (${(truth.totalDistanceMeters / 1000).toFixed(2)} km). Exiting (--once).`);
    shutdown();
    return;
  }

  tickTimer = setTimeout(emitNextFix, fix.nextDelayMs);
}

function connect(): void {
  if (stopping) return;
  const ws = new WebSocket(`${wsBase}/ws/location`);
  socket = ws;

  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'auth', token: driverToken }));
    // Clear any stale target passenger so the driver UI exercises street snapping rather than route snapping.
    ws.send(JSON.stringify({ type: 'driver-target', userId: null }));
    if (fixNumber === 0) {
      lastTickAt = Date.now();
      // Small settle delay after auth frame so the first fix isn't dropped.
      tickTimer = setTimeout(emitNextFix, 250);
    }
  });

  ws.addEventListener('close', (event) => {
    if (stopping) return;
    if (event.code === 4401) {
      console.error('Location socket rejected the session.');
      shutdown();
      return;
    }
    console.log('Connection lost, retrying in 2s…');
    reconnectTimer = setTimeout(connect, 2000);
  });

  ws.addEventListener('error', () => {
    // `close` follows and schedules the reconnect.
  });
}

connect();
