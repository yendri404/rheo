import cors from '@fastify/cors';
import jwt from '@fastify/jwt';
import websocket from '@fastify/websocket';
import Fastify, {
  LogController,
  type FastifyInstance,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import { z, ZodError } from 'zod';
import type { WsHub } from '../infrastructure/realtime/ws-hub.ts';
import { registerAdminRoutes } from '../admin/admin-routes.ts';
import { AdminService } from '../admin/admin-service.ts';
import type { LoginThrottle } from '../admin/login-throttle.ts';
import { resolveCompany } from '../companies/access.ts';
import type { CompanyRepository } from '../companies/company.ts';
import { registerLocationRoutes } from '../location/location-relay.ts';
import { DrivingRouteService } from '../routing/driving-route-service.ts';
import { InMemoryRouteCacheStore } from '../routing/route-cache.ts';
import { registerRoutingRoutes } from '../routing/routing-routes.ts';
import { AppError, type ErrorCode } from '../shared/app-error.ts';
import { renderTripReportPdf } from '../trips/report-pdf.ts';
import type { TripService } from '../trips/trip-service.ts';
import { viewFor } from '../trips/views.ts';
import type { AuthService } from '../users/auth-service.ts';
import type { User, UserRepository } from '../users/user.ts';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    /** `scope: 'admin'` marks admin-panel sessions, which the app routes reject. */
    payload: { sub: string; scope?: 'admin' };
  }
}

export type AppDependencies = {
  users: UserRepository;
  companies: CompanyRepository;
  hub: WsHub;
  tripService: TripService;
  authService: AuthService;
  jwtSecret: string;
  tokenTtl?: string;
  logger?: FastifyServerOptions['logger'];
  /** Master password for the admin panel. When unset, the panel and its API do not exist. */
  adminPassword?: string;
  /** Trust X-Forwarded-* headers. Only enable behind a reverse proxy you control. */
  trustProxy?: boolean;
  /** Public VAPID key for PWA Web Push subscriptions (optional). */
  vapidPublicKey?: string;
  /** Optional driving routes service (defaults to disabled in unit tests when omitted). */
  routesService?: DrivingRouteService;
  /** Optional brute-force throttle for `/auth/login` (controlled by LOGIN_THROTTLE_ENABLED). */
  loginThrottle?: LoginThrottle;
  /** Optional database readiness check for `GET /health`. */
  checkDatabase?: () => Promise<void>;
  /** Timeout for the database health check (defaults to 3 000 ms). */
  healthCheckTimeoutMs?: number;
};

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  EMAIL_TAKEN: 409,
  FORBIDDEN: 403,
  PASSENGER_NOT_IN_TRIP: 404,
  TRIP_ALREADY_ACTIVE: 409,
  NO_ACTIVE_TRIP: 409,
  TRIP_NOT_FOUND: 404,
  PENDING_STOPS: 409,
  STOP_ALREADY_CONFIRMED: 409,
  VALIDATION_FAILED: 400,
  USER_NOT_FOUND: 404,
  USER_IN_ACTIVE_TRIP: 409,
  TOO_MANY_ATTEMPTS: 429,
  NO_ROUTES: 409,
  NO_COMPANY: 409,
  COMPANY_REQUIRED: 400,
  ROUTE_NOT_FOUND: 404,
  COMPANY_NOT_FOUND: 404,
  COMPANY_NAME_TAKEN: 409,
  COMPANY_HAS_MEMBERS: 409,
  COMPANY_IN_ACTIVE_TRIP: 409,
};

const WS_AUTH_TIMEOUT_MS = 5_000;
const WS_UNAUTHORIZED = 4401;
/** The session is fine but the requested company is not available to this user. */
const WS_FORBIDDEN = 4403;
const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 3_000;

const emailField = z.string().trim().toLowerCase().pipe(z.email().max(254));
const loginBody = z.object({ email: emailField, password: z.string().min(1).max(200) });
const pushTokenBody = z.object({ token: z.string().min(1).max(2048).nullable() });
const passengerParams = z.object({ userId: z.uuid() });
/** Drivers registered in several companies say which one they are working with. */
const companyQuery = z.object({ companyId: z.uuid().optional() });
/** Driver may optionally name the route to start (overrides the cyclic next one). */
const startTripBody = z.object({ routeId: z.uuid().optional() }).optional();
const wsAuthMessage = z.object({ type: z.literal('auth'), token: z.string(), companyId: z.uuid().optional() });

export async function buildApp(deps: AppDependencies): Promise<FastifyInstance> {
  const { users, hub, tripService, authService } = deps;
  const app = Fastify({
    logger: deps.logger ?? false,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: deps.trustProxy ?? false,
  });
  const errorCodes = new WeakMap<FastifyRequest, string>();

  // @fastify/cors only allows GET/HEAD/POST by default; browsers would block PUT and DELETE preflights.
  await app.register(cors, { origin: true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'] });
  await app.register(jwt, { secret: deps.jwtSecret, sign: { expiresIn: deps.tokenTtl ?? '30d' } });
  await app.register(websocket, { options: { maxPayload: 4096 } });

  app.addHook('onResponse', async (request, reply) => {
    const statusCode = reply.statusCode;
    const url = request.url;
    const pathname = url.split('?')[0];
    const responseTime = Math.round(reply.elapsedTime * 100) / 100;
    const errorCode = errorCodes.get(request);
    const fields = {
      method: request.method,
      url,
      statusCode,
      responseTime,
      ip: request.ip,
      ...(errorCode ? { errorCode } : {}),
    };

    if (pathname === '/health') {
      if (statusCode >= 500) {
        request.log.error(fields, 'Health check failed');
      } else {
        request.log.debug(fields, 'Health check ok');
      }
      return;
    }

    if (statusCode >= 500) {
      request.log.error(fields, 'Request failed');
    } else if (statusCode >= 400) {
      request.log.warn(fields, 'Request error');
    } else {
      request.log.info(fields, 'Request completed');
    }
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      errorCodes.set(request, error.code);
      return reply.status(STATUS_BY_CODE[error.code]).send({ error: { code: error.code, message: error.message } });
    }
    if (error instanceof ZodError) {
      errorCodes.set(request, 'VALIDATION_FAILED');
      return reply.status(400).send({ error: { code: 'VALIDATION_FAILED', message: z.prettifyError(error) } });
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      errorCodes.set(request, 'VALIDATION_FAILED');
      return reply.status(status).send({ error: { code: 'VALIDATION_FAILED', message: (error as Error).message } });
    }
    errorCodes.set(request, 'INTERNAL');
    request.log.error({ err: error }, 'Unhandled request error');
    return reply.status(500).send({ error: { code: 'INTERNAL', message: 'Unexpected error.' } });
  });

  async function userFromToken(token: string): Promise<User> {
    let payload: { sub: string; scope?: 'admin' };
    try {
      payload = app.jwt.verify<{ sub: string; scope?: 'admin' }>(token);
    } catch {
      throw new AppError('UNAUTHENTICATED', 'Invalid or expired session.');
    }
    // Admin-panel sessions are not app users (and their `sub` is not a user id).
    if (payload.scope === 'admin') throw new AppError('UNAUTHENTICATED', 'Invalid or expired session.');
    const user = await users.findById(payload.sub);
    if (!user) throw new AppError('UNAUTHENTICATED', 'Invalid or expired session.');
    return user;
  }

  async function currentUser(request: FastifyRequest): Promise<User> {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError('UNAUTHENTICATED', 'Missing session.');
    return userFromToken(header.slice('Bearer '.length));
  }

  /** The user and the company the request is about (`?companyId=`, optional with a single company). */
  async function currentAccess(request: FastifyRequest): Promise<{ user: User; companyId: string }> {
    const user = await currentUser(request);
    return { user, companyId: resolveCompany(user, companyQuery.parse(request.query).companyId) };
  }

  const startedAt = Date.now();
  const routesService = deps.routesService ?? new DrivingRouteService({ enabled: false, store: new InMemoryRouteCacheStore() });
  const healthTimeoutMs = deps.healthCheckTimeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS;

  app.get('/health', async (_request, reply) => {
    let db: 'ok' | 'error' | 'skipped';
    let dbLatencyMs: number | undefined;
    if (!deps.checkDatabase) {
      db = 'skipped';
    } else {
      const t0 = Date.now();
      try {
        await withTimeout(deps.checkDatabase(), healthTimeoutMs);
        db = 'ok';
        dbLatencyMs = Date.now() - t0;
      } catch {
        db = 'error';
        dbLatencyMs = Date.now() - t0;
      }
    }

    const ok = db !== 'error';
    const body = {
      ok,
      api: 'ok' as const,
      db,
      ...(dbLatencyMs !== undefined ? { dbLatencyMs } : {}),
      routing: routesService.enabled ? ('enabled' as const) : ('disabled' as const),
      uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
    };
    return reply.status(ok ? 200 : 503).send(body);
  });

  app.post('/auth/login', async (request) => {
    const { email, password } = loginBody.parse(request.body);
    const throttle = deps.loginThrottle;
    const throttleKey = `${request.ip}:${email}`;
    if (throttle?.isLocked(throttleKey)) {
      throw new AppError('TOO_MANY_ATTEMPTS', 'Too many failed attempts. Try again in a few minutes.');
    }
    try {
      const user = await authService.login(email, password);
      throttle?.recordSuccess(throttleKey);
      return { token: app.jwt.sign({ sub: user.id }), user };
    } catch (error) {
      if (throttle && error instanceof AppError && error.code === 'INVALID_CREDENTIALS') {
        throttle.recordFailure(throttleKey);
      }
      throw error;
    }
  });

  // No self sign-up: the app is private, users are created by an administrator.
  app.get('/me', async (request) => currentUser(request));

  app.get('/push/vapid-public-key', async () => ({ publicKey: deps.vapidPublicKey ?? null }));

  app.put('/me/push-token', async (request, reply) => {
    const user = await currentUser(request);
    const { token } = pushTokenBody.parse(request.body);
    await users.setPushToken(user.id, token);
    return reply.status(204).send();
  });

  app.get('/trips/current', async (request) => {
    const { user, companyId } = await currentAccess(request);
    return viewFor(await tripService.state(companyId), user);
  });

  app.post('/trips', async (request, reply) => {
    const { user, companyId } = await currentAccess(request);
    const body = startTripBody.parse(request.body);
    return reply.status(201).send(viewFor(await tripService.start(user, companyId, body?.routeId), user));
  });

  app.post('/trips/current/passengers', async (request) => {
    const { user, companyId } = await currentAccess(request);
    return viewFor(await tripService.join(user, companyId), user);
  });

  app.delete('/trips/current/passengers', async (request) => {
    const { user, companyId } = await currentAccess(request);
    return viewFor(await tripService.leave(user, companyId), user);
  });

  app.post('/trips/current/passengers/:userId/confirm', async (request) => {
    const { user, companyId } = await currentAccess(request);
    const { userId } = passengerParams.parse(request.params);
    return viewFor(await tripService.confirmStop(user, companyId, userId), user);
  });

  app.post('/trips/current/finish', async (request) => {
    const { user, companyId } = await currentAccess(request);
    return viewFor(await tripService.finish(user, companyId), user);
  });

  app.get('/trips/:id/report', async (request, reply) => {
    const user = await currentUser(request);
    const { id } = z.object({ id: z.uuid() }).parse(request.params);
    const report = await tripService.reportForDriver(user, id);
    return reply
      .type('application/pdf')
      .header('content-disposition', 'attachment; filename="lista-pasajeros.pdf"')
      .send(await renderTripReportPdf(report));
  });

  // The token travels in the first message, not the URL, so it never lands in access logs.
  app.get('/ws', { websocket: true }, (socket) => {
    const timeout = setTimeout(() => socket.close(WS_UNAUTHORIZED, 'Authentication timeout'), WS_AUTH_TIMEOUT_MS);
    socket.once('message', async (raw) => {
      clearTimeout(timeout);
      try {
        const { token, companyId: requested } = wsAuthMessage.parse(JSON.parse(raw.toString()));
        const user = await userFromToken(token);
        let companyId: string;
        try {
          companyId = resolveCompany(user, requested);
        } catch {
          // Not a session problem: the client keeps its session and picks a company it belongs to.
          socket.close(WS_FORBIDDEN, 'Company not available');
          return;
        }
        hub.add(socket, user, await tripService.state(companyId));
      } catch {
        socket.close(WS_UNAUTHORIZED, 'Unauthorized');
      }
    });
    socket.once('close', () => clearTimeout(timeout));
  });

  registerLocationRoutes(app, { authenticate: userFromToken, tripService, routesService });
  registerRoutingRoutes(app, {
    authenticate: userFromToken,
    routesService,
    tripService,
  });

  if (deps.adminPassword) {
    registerAdminRoutes(app, {
      adminPassword: deps.adminPassword,
      adminService: new AdminService({
        users,
        companies: deps.companies,
        tripService,
        // A changed or deleted user reconnects, so they stop watching companies they no longer belong to.
        onUserChanged: (userId) => hub.disconnectUser(userId),
        onCompanyChanged: (companyId) => {
          tripService.publishState(companyId).catch(() => {});
        },
      }),
    });
  }

  app.addHook('onClose', async () => hub.close());

  return app;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Health check timed out')), timeoutMs);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
