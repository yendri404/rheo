import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import type { buildApp } from '../src/http/app.ts';
import {
  createLoggerOptions,
  createPrettyStream,
  formatPrettyLog,
  resolveLogFormat,
} from '../src/shared/logger.ts';
import { appWorld } from './support.ts';

function captureStream() {
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(typeof chunk === 'string' ? chunk : chunk.toString('utf8'));
      callback();
    },
  });
  return {
    stream,
    output: () => chunks.join(''),
    lines: () =>
      chunks
        .join('')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
  };
}

const apps: Awaited<ReturnType<typeof buildApp>>[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe('logger', () => {
  describe('resolveLogFormat', () => {
    it('resolves auto to pretty when TTY and json when non-TTY', () => {
      expect(resolveLogFormat('auto', true)).toBe('pretty');
      expect(resolveLogFormat('auto', false)).toBe('json');
    });

    it('respects explicit pretty and json formats regardless of TTY', () => {
      expect(resolveLogFormat('pretty', false)).toBe('pretty');
      expect(resolveLogFormat('json', true)).toBe('json');
    });
  });

  describe('formatPrettyLog & createPrettyStream', () => {
    it('formats timestamp, colored level badge, HTTP status icon/color, route, responseTime, reqId and context', () => {
      const time = new Date(2026, 5, 10, 9, 4, 5, 42).getTime();

      const okLine = formatPrettyLog(
        {
          level: 'info',
          time,
          reqId: 'req-1',
          method: 'GET',
          url: '/trips/current',
          statusCode: 200,
          responseTime: 12.34,
          ip: '127.0.0.1',
          msg: 'Request completed',
        },
        { colors: true },
      );
      expect(okLine).toContain('09:04:05.042');
      expect(okLine).toContain('INFO');
      expect(okLine).toContain('[req-1]');
      expect(okLine).toContain('✓');
      expect(okLine).toContain('\x1b[32m'); // green for 2xx
      expect(okLine).toContain('GET');
      expect(okLine).toContain('/trips/current');
      expect(okLine).toContain('200');
      expect(okLine).toContain('12.3ms');
      expect(okLine).toContain('ip=');
      expect(okLine).toContain('127.0.0.1');

      const redirectLine = formatPrettyLog(
        { level: 30, time, method: 'GET', url: '/old', statusCode: 302, responseTime: 4 },
        { colors: true },
      );
      expect(redirectLine).toContain('↪');
      expect(redirectLine).toContain('\x1b[36m'); // cyan for 3xx

      const warnLine = formatPrettyLog(
        {
          level: 'warn',
          time,
          reqId: 'very-long-request-identifier-123456',
          method: 'POST',
          url: '/auth/login',
          statusCode: 401,
          responseTime: 35.2,
          errorCode: 'INVALID_CREDENTIALS',
        },
        { colors: true },
      );
      expect(warnLine).toContain('WARN');
      expect(warnLine).toContain('▲');
      expect(warnLine).toContain('\x1b[33m'); // yellow for 4xx
      expect(warnLine).toContain('[very-long-re]'); // truncated reqId
      expect(warnLine).toContain('INVALID_CREDENTIALS');

      const errLine = formatPrettyLog(
        {
          level: 'error',
          time,
          method: 'GET',
          url: '/boom',
          statusCode: 500,
          responseTime: 150.8,
          err: {
            type: 'Error',
            message: 'Database exploded',
            stack: 'Error: Database exploded\n    at query (db.ts:10:5)\n    at handler (app.ts:42:3)',
          },
        },
        { colors: true },
      );
      expect(errLine).toContain('ERROR');
      expect(errLine).toContain('✖');
      expect(errLine).toContain('\x1b[31m'); // red for 5xx
      expect(errLine).toContain('151ms');
      expect(errLine).toContain('Error: Database exploded');
      expect(errLine).toContain('at query (db.ts:10:5)');
    });

    it('streams multiple JSON lines and passes non-JSON lines through safely', () => {
      const cap = captureStream();
      const pretty = createPrettyStream(cap.stream, { colors: false });
      pretty.write(`${JSON.stringify({ level: 'debug', time: Date.now(), msg: 'Booting', port: 3000 })}\n`);
      pretty.write('plain non-json line\n');
      pretty.end();

      const out = cap.output();
      expect(out).toContain('DEBUG Booting port=3000');
      expect(out).toContain('plain non-json line');
    });
  });

  describe('secret redaction', () => {
    it('redacts authorization headers, cookies, passwords and tokens in JSON logs', async () => {
      const cap = captureStream();
      const baseLogger = createLoggerOptions({ level: 'info', format: 'json', destination: cap.stream });
      const fastify = Fastify({
        // Override Fastify's default `req` serializer (which strips headers) so `req.headers.*` reaches Pino's redact paths.
        logger:
          typeof baseLogger === 'object' && baseLogger !== null
            ? { ...baseLogger, serializers: { req: (req) => req as unknown as Record<string, unknown> } }
            : baseLogger,
      });

      fastify.log.info(
        {
          req: {
            headers: {
              authorization: 'Bearer super-secret-jwt',
              cookie: 'session=top-secret-cookie',
              'user-agent': 'vitest',
            },
          },
          body: { email: 'ana@test.dev', password: 'my-secret-password', token: 'expo-secret-token' },
          password: 'root-password',
          token: 'root-token',
        },
        'Sensitive payload check',
      );
      await fastify.close();

      const raw = cap.output();
      expect(raw).not.toContain('super-secret-jwt');
      expect(raw).not.toContain('top-secret-cookie');
      expect(raw).not.toContain('my-secret-password');
      expect(raw).not.toContain('expo-secret-token');
      expect(raw).not.toContain('root-password');
      expect(raw).not.toContain('root-token');

      const parsed = JSON.parse(cap.lines()[0]!) as Record<string, unknown>;
      expect(parsed.req).toEqual({
        headers: {
          authorization: '[REDACTED]',
          cookie: '[REDACTED]',
          'user-agent': 'vitest',
        },
      });
      expect(parsed.body).toEqual({
        email: 'ana@test.dev',
        password: '[REDACTED]',
        token: '[REDACTED]',
      });
      expect(parsed.password).toBe('[REDACTED]');
      expect(parsed.token).toBe('[REDACTED]');
    });

    it('redacts secrets in pretty format as well', async () => {
      const cap = captureStream();
      const fastify = Fastify({
        logger: createLoggerOptions({ level: 'info', format: 'pretty', destination: cap.stream, colors: false }),
      });

      fastify.log.info({ user: { password: 'hidden-password', token: 'hidden-token' } }, 'Pretty redaction');
      await fastify.close();

      const raw = cap.output();
      expect(raw).not.toContain('hidden-password');
      expect(raw).not.toContain('hidden-token');
      expect(raw).toContain('[REDACTED]');
    });
  });

  describe('HTTP request logging in buildApp', () => {
    it('logs one concise summary per request, warns on 4xx with errorCode, suppresses /health 200 at info, and logs /health 503 as error', async () => {
      const cap = captureStream();
      let dbHealthy = true;
      const { app } = await appWorld({
        checkDatabase: async () => {
          if (!dbHealthy) throw new Error('db down');
        },
        logger: createLoggerOptions({ level: 'info', format: 'json', destination: cap.stream }),
      });
      apps.push(app);

      // /health 200 should be logged at debug (not emitted at info level).
      const healthOk = await app.inject({ method: 'GET', url: '/health' });
      expect(healthOk.statusCode).toBe(200);
      expect(cap.lines()).toHaveLength(0);

      // /health 503 should be logged at error level.
      dbHealthy = false;
      const healthFail = await app.inject({ method: 'GET', url: '/health' });
      expect(healthFail.statusCode).toBe(503);

      // 4xx AppError should be logged at warn with errorCode and no incoming-request duplicate.
      const badLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'ana@test.dev', password: 'wrong-password' },
      });
      expect(badLogin.statusCode).toBe(401);

      // 2xx request should be logged at info.
      const okLogin = await app.inject({
        method: 'POST',
        url: '/auth/login',
        payload: { email: 'ana@test.dev', password: 'secret123' },
      });
      expect(okLogin.statusCode).toBe(200);

      const entries = cap.lines().map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(entries).toHaveLength(3);

      expect(entries[0]).toMatchObject({
        level: 'error',
        method: 'GET',
        url: '/health',
        statusCode: 503,
      });

      expect(entries[1]).toMatchObject({
        level: 'warn',
        method: 'POST',
        url: '/auth/login',
        statusCode: 401,
        errorCode: 'INVALID_CREDENTIALS',
      });
      expect(typeof entries[1]?.responseTime).toBe('number');
      expect(typeof entries[1]?.ip).toBe('string');

      expect(entries[2]).toMatchObject({
        level: 'info',
        method: 'POST',
        url: '/auth/login',
        statusCode: 200,
      });
    });

    it('logs /health 200 when LOG_LEVEL is debug', async () => {
      const cap = captureStream();
      const { app } = await appWorld({
        logger: createLoggerOptions({ level: 'debug', format: 'json', destination: cap.stream }),
      });
      apps.push(app);

      const res = await app.inject({ method: 'GET', url: '/health' });
      expect(res.statusCode).toBe(200);

      const entries = cap.lines().map((line) => JSON.parse(line) as Record<string, unknown>);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        level: 'debug',
        method: 'GET',
        url: '/health',
        statusCode: 200,
      });
    });
  });

  describe('loadConfig logging env vars', () => {
    const baseEnv = { DATABASE_URL: 'postgres://localhost/test', JWT_SECRET: 'x'.repeat(32) };

    it('defaults LOG_LEVEL to info and LOG_FORMAT to auto', () => {
      const config = loadConfig(baseEnv);
      expect(config.LOG_LEVEL).toBe('info');
      expect(config.LOG_FORMAT).toBe('auto');
    });

    it('accepts valid LOG_LEVEL and LOG_FORMAT values', () => {
      const config = loadConfig({ ...baseEnv, LOG_LEVEL: 'debug', LOG_FORMAT: 'pretty' });
      expect(config.LOG_LEVEL).toBe('debug');
      expect(config.LOG_FORMAT).toBe('pretty');

      const silentJson = loadConfig({ ...baseEnv, LOG_LEVEL: 'silent', LOG_FORMAT: 'json' });
      expect(silentJson.LOG_LEVEL).toBe('silent');
      expect(silentJson.LOG_FORMAT).toBe('json');
    });

    it('rejects invalid LOG_LEVEL or LOG_FORMAT values', () => {
      expect(() => loadConfig({ ...baseEnv, LOG_LEVEL: 'verbose' })).toThrow(/Invalid configuration/);
      expect(() => loadConfig({ ...baseEnv, LOG_FORMAT: 'xml' })).toThrow(/Invalid configuration/);
    });
  });
});
