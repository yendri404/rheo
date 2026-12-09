// Simulated driver GPS for testing the live pickup UI (e.g. with browser GPS blocked in Firefox).
// Follows already signed-up waiting passengers on the active pickup trip, always routing along real
// roads (POST /routing/driving) to the closest unconfirmed passenger in the queue.
//
// Usage (from backend/):
//   npm run simulate:pickup -- --api https://api-googlemaps.up.railway.app --email chofer@carreras.dev --password TU_CLAVE --lat 10.5061 --lng -66.9146
//
// Options:
//   --api         API base URL                             (default http://localhost:3000)
//   --email       driver email                             (default chofer@carreras.dev)
//   --password    driver password                          (default carreras123)
//   --company     company ID (optional if driver has 1)
//   --lat --lng   starting position of the driver          (default 10.5061, -66.9146)
//   --speed       driving speed in km/h                    (default 45)
//   --interval    ms between GPS position updates          (default 1500)
//   --dwell       ms to pause at each passenger on arrival (default 2000)
//   --no-confirm  do not confirm stop from the script (lets the open driver UI auto-confirm at <=10m)
//   --once        exit once all currently queued passengers have been picked up
import { parseArgs } from 'node:util';

type LatLng = { lat: number; lng: number };
type PassengerState = { userId: string; name: string; confirmed: boolean };
type DriverState = {
  companyId: string;
  activeTrip: {
    id: string;
    route: { name: string; kind: 'pickup' | 'dropoff' };
    passengers: PassengerState[];
  } | null;
};

// Normalize negative numeric values (`--lng -66.9146` -> `--lng=-66.9146`) so Node's parseArgs
// does not misread a negative longitude/latitude as another CLI flag.
const rawArgs = process.argv.slice(2);
const normalizedArgs: string[] = [];
for (let i = 0; i < rawArgs.length; i += 1) {
  const arg = rawArgs[i]!;
  const next = rawArgs[i + 1];
  if ((arg === '--lat' || arg === '--lng') && next !== undefined && /^-\d/.test(next)) {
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
    lat: { type: 'string', default: '10.5061' },
    lng: { type: 'string', default: '-66.9146' },
    speed: { type: 'string', default: '45' },
    interval: { type: 'string', default: '1500' },
    dwell: { type: 'string', default: '2000' },
    'no-confirm': { type: 'boolean', default: false },
    once: { type: 'boolean', default: false },
  },
});

const api = values.api.replace(/\/$/, '');
const wsBase = api.replace(/^http/, 'ws');
const speedMps = Math.max(1, (Number(values.speed) * 1000) / 3600);
const intervalMs = Math.max(500, Number(values.interval));
const dwellMs = Math.max(0, Number(values.dwell));
const ARRIVAL_METERS = 8;
const EARTH_RADIUS_M = 6_371_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function distanceMeters(a: LatLng, b: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

function bearingDegrees(from: LatLng, to: LatLng): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const lat1 = toRad(from.lat);
  const lat2 = toRad(to.lat);
  const dLng = toRad(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return (Math.round((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

/** Moves `stepMeters` forward along a `[lng, lat][]` polyline starting from `(segIndex, segOffset)`. */
function advanceAlongPath(
  path: [number, number][],
  segIndex: number,
  segOffset: number,
  stepMeters: number,
): { pos: LatLng; heading: number; segIndex: number; segOffset: number; arrived: boolean } {
  let idx = segIndex;
  let remaining = stepMeters;
  let offset = segOffset;

  while (idx < path.length - 1) {
    const a: LatLng = { lat: path[idx]![1], lng: path[idx]![0] };
    const b: LatLng = { lat: path[idx + 1]![1], lng: path[idx + 1]![0] };
    const segLen = distanceMeters(a, b);
    if (segLen < 0.1) {
      idx += 1;
      offset = 0;
      continue;
    }
    const leftInSeg = segLen - offset;
    if (remaining < leftInSeg) {
      const nextOffset = offset + remaining;
      const t = nextOffset / segLen;
      return {
        pos: { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t },
        heading: bearingDegrees(a, b),
        segIndex: idx,
        segOffset: nextOffset,
        arrived: false,
      };
    }
    remaining -= leftInSeg;
    idx += 1;
    offset = 0;
  }

  const last = path[path.length - 1]!;
  const prev = path[Math.max(0, path.length - 2)]!;
  return {
    pos: { lat: last[1], lng: last[0] },
    heading: bearingDegrees({ lat: prev[1], lng: prev[0] }, { lat: last[1], lng: last[0] }),
    segIndex: path.length - 1,
    segOffset: 0,
    arrived: true,
  };
}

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

// 2. Load the active pickup trip started in the app
let driverState: DriverState | null = null;
const initialTrip = await request(`/trips/current${companyQuery}`, { token: driverToken });
if (initialTrip.status !== 200) {
  throw new Error(`Could not load current trip (${initialTrip.status}): ${JSON.stringify(initialTrip.body)}`);
}
driverState = initialTrip.body as DriverState;
if (!driverState.activeTrip) {
  throw new Error('No active trip. Start a pickup route in the app first.');
}
if (driverState.activeTrip.route.kind !== 'pickup') {
  throw new Error(`Active route "${driverState.activeTrip.route.name}" is "${driverState.activeTrip.route.kind}", not "pickup".`);
}

// 3. Connect to /ws (trip state) and /ws/location (receive passenger GPS, send simulated driver GPS)
const passengerLocations = new Map<string, LatLng>();

const stateWs = new WebSocket(`${wsBase}/ws`);
stateWs.addEventListener('open', () => {
  stateWs.send(JSON.stringify({ type: 'auth', token: driverToken, companyId }));
});
stateWs.addEventListener('message', (event) => {
  try {
    const msg = JSON.parse(String(event.data));
    if (msg.type === 'state' && msg.state?.role === 'driver') {
      driverState = msg.state as DriverState;
    }
  } catch {}
});

const locationWs = await new Promise<WebSocket>((resolve, reject) => {
  const ws = new WebSocket(`${wsBase}/ws/location`);
  ws.addEventListener('open', () => {
    ws.send(JSON.stringify({ type: 'auth', token: driverToken }));
    resolve(ws);
  });
  ws.addEventListener('error', (err) => reject(err));
});

locationWs.addEventListener('message', (event) => {
  try {
    const msg = JSON.parse(String(event.data));
    if (msg.type === 'passenger-position' && typeof msg.userId === 'string') {
      passengerLocations.set(msg.userId, { lat: msg.lat, lng: msg.lng });
    }
  } catch {}
});

// Brief pause so replayed passenger locations arrive before the first routing check.
await sleep(500);

function sendDriverPosition(pos: LatLng, heading: number, targetUserId: string | null = null) {
  if (locationWs.readyState !== WebSocket.OPEN) return;
  locationWs.send(
    JSON.stringify({
      type: 'position',
      lat: Number(pos.lat.toFixed(6)),
      lng: Number(pos.lng.toFixed(6)),
      heading,
      targetUserId,
      simulated: true,
    }),
  );
}

async function fetchRoadPath(origin: LatLng, destination: LatLng): Promise<[number, number][]> {
  const res = await request('/routing/driving', {
    method: 'POST',
    token: driverToken,
    body: JSON.stringify({ origin, destination }),
  });
  const coords = res.body?.route?.coordinates as [number, number][] | undefined;
  if (res.status === 200 && Array.isArray(coords) && coords.length >= 2) {
    const km = (res.body.route.distanceMeters / 1000).toFixed(2);
    const min = Math.max(1, Math.round(res.body.route.durationSeconds / 60));
    console.log(
      `Route loaded (${res.body.cached ? 'cached' : (res.body.provider ?? 'api')}): ${km} km · ~${min} min (${coords.length} pts)`,
    );
    return coords;
  }
  console.log('Routing unavailable; falling back to straight-line path');
  return [
    [origin.lng, origin.lat],
    [destination.lng, destination.lat],
  ];
}

function waitingQueue(from: LatLng): Array<{ userId: string; name: string; pos: LatLng; dist: number }> {
  const trip = driverState?.activeTrip;
  if (!trip) return [];
  const items: Array<{ userId: string; name: string; pos: LatLng; dist: number }> = [];
  for (const passenger of trip.passengers) {
    if (passenger.confirmed) continue;
    const pos = passengerLocations.get(passenger.userId);
    if (!pos) continue;
    items.push({ userId: passenger.userId, name: passenger.name, pos, dist: distanceMeters(from, pos) });
  }
  items.sort((a, b) => a.dist - b.dist);
  return items;
}

// 4. Main pickup loop: follow the road path to the closest waiting passenger in the queue
let driverPos: LatLng = { lat: Number(values.lat), lng: Number(values.lng) };
let heading = 0;
let activeTargetId: string | null = null;
let activePath: [number, number][] = [];
let segIndex = 0;
let segOffset = 0;
let idleLogged = false;

console.log(
  `Simulating driver GPS from ${driverPos.lat}, ${driverPos.lng} (~${values.speed} km/h, every ${intervalMs} ms). Ctrl+C to stop.`,
);
sendDriverPosition(driverPos, heading);

function shutdown() {
  locationWs.close();
  stateWs.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

while (true) {
  if (!driverState?.activeTrip) {
    console.log('Trip ended. Stopping simulation.');
    shutdown();
  }

  const queue = waitingQueue(driverPos);
  if (queue.length === 0) {
    if (values.once) {
      console.log('All queued passengers have been picked up! Exiting (--once).');
      shutdown();
    }
    if (!idleLogged) {
      console.log('Waiting for signed-up passengers to share their GPS location…');
      idleLogged = true;
    }
    sendDriverPosition(driverPos, heading, null);
    await sleep(intervalMs);
    continue;
  }

  idleLogged = false;
  const closest = queue[0]!;

  if (activeTargetId !== closest.userId || activePath.length < 2) {
    activeTargetId = closest.userId;
    const queueNames = queue.map((q) => `${q.name} (${Math.round(q.dist)}m)`).join(' -> ');
    console.log(`\nQueue (${queue.length}): ${queueNames}`);
    console.log(`Following route to closest passenger: ${closest.name}`);
    activePath = await fetchRoadPath(driverPos, closest.pos);
    segIndex = 0;
    segOffset = 0;
  }

  const stepMeters = speedMps * (intervalMs / 1000);
  const next = advanceAlongPath(activePath, segIndex, segOffset, stepMeters);
  driverPos = next.pos;
  heading = next.heading;
  segIndex = next.segIndex;
  segOffset = next.segOffset;

  sendDriverPosition(driverPos, heading, activeTargetId);

  const remaining = distanceMeters(driverPos, closest.pos);
  console.log(
    `-> ${closest.name} | lat=${driverPos.lat.toFixed(5)} lng=${driverPos.lng.toFixed(5)} | ${Math.round(remaining)}m left`,
  );

  if (next.arrived || remaining <= ARRIVAL_METERS) {
    driverPos = { ...closest.pos };
    sendDriverPosition(driverPos, heading, activeTargetId);
    console.log(`Arrived at ${closest.name}! Waiting ${dwellMs} ms…`);
    await sleep(dwellMs);

    if (!values['no-confirm']) {
      const confirmed = await request(`/trips/current/passengers/${closest.userId}/confirm${companyQuery}`, {
        method: 'POST',
        token: driverToken,
      });
      if (confirmed.status === 200) {
        driverState = confirmed.body as DriverState;
        console.log(`Picked up & confirmed ${closest.name}.`);
      } else {
        console.log(`Confirm returned ${confirmed.status} (may already be auto-confirmed by driver UI).`);
      }
    }

    activeTargetId = null;
    activePath = [];
    continue;
  }

  await sleep(intervalMs);
}
