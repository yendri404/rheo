import { loadConfig } from './config.ts';
import { buildApp } from './http/app.ts';
import { PostgresCompanyRepository } from './infrastructure/postgres/postgres-company-repository.ts';
import { connect, migrate } from './infrastructure/postgres/database.ts';
import { PostgresRouteCacheStore } from './infrastructure/postgres/postgres-route-cache-store.ts';
import { PostgresTripRepository } from './infrastructure/postgres/postgres-trip-repository.ts';
import { PostgresUserRepository } from './infrastructure/postgres/postgres-user-repository.ts';
import { MultiPushNotifier } from './infrastructure/push/multi-push-notifier.ts';
import { WsHub } from './infrastructure/realtime/ws-hub.ts';
import { DailyReminderScheduler } from './notifications/daily-reminder.ts';
import { DrivingRouteService } from './routing/driving-route-service.ts';
import { RouteOpenScheduler } from './trips/route-open-scheduler.ts';
import { TripService } from './trips/trip-service.ts';
import { AuthService } from './users/auth-service.ts';

const config = loadConfig();
const sql = connect(config.DATABASE_URL);
await migrate(sql);

const users = new PostgresUserRepository(sql);
const companies = new PostgresCompanyRepository(sql);
const hub = new WsHub();
hub.startHeartbeat();

const notifier = new MultiPushNotifier({
  expoAccessToken: config.EXPO_ACCESS_TOKEN,
  vapidPublicKey: config.VAPID_PUBLIC_KEY,
  vapidPrivateKey: config.VAPID_PRIVATE_KEY,
  vapidSubject: config.VAPID_SUBJECT,
  onWebPushError: (error) => app.log.error({ err: error }, 'Web push notification failed'),
});

const tripService = new TripService({
  trips: new PostgresTripRepository(sql),
  users,
  companies,
  events: hub,
  notifier,
  timeZone: config.REMINDER_TIMEZONE,
  onBackgroundError: (error) => app.log.error({ err: error }, 'Push notification failed'),
});

const routesService = new DrivingRouteService({
  enabled: config.ROUTING_ENABLED,
  osrmBaseUrl: config.OSRM_BASE_URL,
  valhallaUrl: config.VALHALLA_URL,
  store: new PostgresRouteCacheStore(sql),
  cacheTtlMs: config.ROUTES_CACHE_TTL_MINUTES * 60 * 1000,
  onError: (error) => app.log.warn({ err: error }, 'Driving route lookup failed'),
});

const app = await buildApp({
  users,
  companies,
  hub,
  authService: new AuthService(users),
  jwtSecret: config.JWT_SECRET,
  adminPassword: config.ADMIN_PASSWORD,
  trustProxy: config.TRUST_PROXY,
  vapidPublicKey: config.VAPID_PUBLIC_KEY,
  routesService,
  logger: true,
  tripService,
});

const reminder = new DailyReminderScheduler({
  users,
  sender: notifier,
  targetTime: config.REMINDER_TIME,
  timeZone: config.REMINDER_TIMEZONE,
  onError: (error) => app.log.error({ err: error }, 'Daily reminder failed'),
});
if (config.REMINDER_ENABLED) reminder.start();

const routeOpenScheduler = new RouteOpenScheduler({
  companies,
  tripService,
  timeZone: config.REMINDER_TIMEZONE,
  onError: (error) => app.log.error({ err: error }, 'Route open publish failed'),
});
routeOpenScheduler.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    reminder.close();
    routeOpenScheduler.close();
    await app.close();
    await sql.end({ timeout: 5 });
    process.exit(0);
  });
}

await app.listen({ port: config.PORT, host: config.HOST });
