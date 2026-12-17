import { LoginThrottle } from './admin/login-throttle.ts';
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
import { createLoggerOptions, resolveLogFormat } from './shared/logger.ts';
import { RouteOpenScheduler } from './trips/route-open-scheduler.ts';
import { TripService } from './trips/trip-service.ts';
import { AuthService } from './users/auth-service.ts';

const config = loadConfig();
const dbStartMs = Date.now();
const sql = connect(config.DATABASE_URL);
await migrate(sql);
const dbReadyMs = Date.now() - dbStartMs;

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
  loginThrottle: config.LOGIN_THROTTLE_ENABLED ? new LoginThrottle() : undefined,
  checkDatabase: async () => {
    await sql`SELECT 1`;
  },
  logger: createLoggerOptions({ level: config.LOG_LEVEL, format: config.LOG_FORMAT }),
  tripService,
});

app.log.info({ dbReadyMs }, 'Database connected and migrations applied');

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

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutdown signal received, closing server...');
    try {
      reminder.close();
      routeOpenScheduler.close();
      await app.close();
      await sql.end({ timeout: 5 });
      app.log.info({ signal }, 'Server stopped cleanly');
      process.exit(0);
    } catch (error) {
      app.log.fatal({ err: error, signal }, 'Error during graceful shutdown');
      process.exit(1);
    }
  });
}

await app.listen({ port: config.PORT, host: config.HOST });
app.log.info(
  {
    host: config.HOST,
    port: config.PORT,
    logLevel: config.LOG_LEVEL,
    logFormat: resolveLogFormat(config.LOG_FORMAT),
    adminPanel: config.ADMIN_PASSWORD ? 'enabled' : 'disabled',
    routing: config.ROUTING_ENABLED ? 'enabled' : 'disabled',
    dailyReminder: config.REMINDER_ENABLED ? `${config.REMINDER_TIME} (${config.REMINDER_TIMEZONE})` : 'disabled',
    loginThrottle: config.LOGIN_THROTTLE_ENABLED ? 'enabled' : 'disabled',
    trustProxy: config.TRUST_PROXY,
  },
  `Rheo API ready on http://${config.HOST}:${config.PORT}`,
);
