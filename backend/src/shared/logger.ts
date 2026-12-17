import { Writable } from 'node:stream';
import type { FastifyServerOptions } from 'fastify';

export const LOG_LEVELS = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_FORMATS = ['auto', 'pretty', 'json'] as const;
export type LogFormat = (typeof LOG_FORMATS)[number];
export type ResolvedLogFormat = 'pretty' | 'json';

export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  '*.password',
  '*.token',
  '*.authorization',
  '*.cookie',
  'password',
  'token',
  'authorization',
  'cookie',
] as const;

export type LoggerConfig = {
  level?: LogLevel;
  format?: LogFormat;
  /** Overrides TTY detection when `format` is `'auto'` (useful in tests). */
  isTTY?: boolean;
  /** Destination stream for output (defaults to `process.stdout`). */
  destination?: NodeJS.WritableStream;
  /** Enable/disable ANSI colors in pretty mode (defaults to `true`). */
  colors?: boolean;
};

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
  white: '\x1b[37m',
  bgRed: '\x1b[41m',
} as const;

const LEVEL_NAMES: Record<number, string> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

const IGNORED_CONTEXT_KEYS = new Set([
  'level',
  'time',
  'pid',
  'hostname',
  'msg',
  'reqId',
  'err',
  'method',
  'url',
  'statusCode',
  'responseTime',
]);

export function resolveLogFormat(format: LogFormat = 'auto', isTTY: boolean = Boolean(process.stdout.isTTY)): ResolvedLogFormat {
  if (format === 'auto') return isTTY ? 'pretty' : 'json';
  return format;
}

function paint(text: string, code: string, colors: boolean): string {
  return colors ? `${code}${text}${ANSI.reset}` : text;
}

function formatTimestamp(time: unknown): string {
  let date: Date;
  if (typeof time === 'number') {
    date = new Date(time);
  } else if (typeof time === 'string') {
    date = new Date(time);
  } else {
    date = new Date();
  }
  if (Number.isNaN(date.getTime())) date = new Date();

  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function normalizeLevel(level: unknown): string {
  if (typeof level === 'number') return LEVEL_NAMES[level] ?? 'info';
  if (typeof level === 'string' && level.trim()) return level.trim().toLowerCase();
  return 'info';
}

function formatLevelBadge(level: string, colors: boolean): string {
  const label = level.toUpperCase().padEnd(5, ' ');
  switch (level) {
    case 'fatal':
      return paint(` ${label.trim()} `, `${ANSI.bgRed}${ANSI.white}${ANSI.bold}`, colors);
    case 'error':
      return paint(label, `${ANSI.red}${ANSI.bold}`, colors);
    case 'warn':
      return paint(label, `${ANSI.yellow}${ANSI.bold}`, colors);
    case 'info':
      return paint(label, `${ANSI.cyan}${ANSI.bold}`, colors);
    case 'debug':
      return paint(label, ANSI.blue, colors);
    case 'trace':
      return paint(label, ANSI.gray, colors);
    default:
      return paint(label, ANSI.white, colors);
  }
}

function formatStatus(statusCode: number, colors: boolean): { icon: string; badge: string } {
  if (statusCode >= 500) {
    return {
      icon: paint('✖', ANSI.red, colors),
      badge: paint(String(statusCode), `${ANSI.red}${ANSI.bold}`, colors),
    };
  }
  if (statusCode >= 400) {
    return {
      icon: paint('▲', ANSI.yellow, colors),
      badge: paint(String(statusCode), `${ANSI.yellow}${ANSI.bold}`, colors),
    };
  }
  if (statusCode >= 300) {
    return {
      icon: paint('↪', ANSI.cyan, colors),
      badge: paint(String(statusCode), `${ANSI.cyan}${ANSI.bold}`, colors),
    };
  }
  return {
    icon: paint('✓', ANSI.green, colors),
    badge: paint(String(statusCode), `${ANSI.green}${ANSI.bold}`, colors),
  };
}

function formatDuration(responseTime: number, colors: boolean): string {
  const formatted = responseTime >= 100 ? `${Math.round(responseTime)}ms` : `${Number(responseTime.toFixed(1))}ms`;
  const color = responseTime >= 1000 ? ANSI.red : responseTime >= 300 ? ANSI.yellow : ANSI.gray;
  return paint(formatted, color, colors);
}

function formatShortReqId(reqId: unknown, colors: boolean): string | null {
  if (typeof reqId !== 'string' || !reqId.trim()) return null;
  const trimmed = reqId.trim();
  const shortId = trimmed.length > 12 ? trimmed.slice(0, 12) : trimmed;
  return paint(`[${shortId}]`, ANSI.dim, colors);
}

function formatContextValue(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') {
    return /\s/.test(value) ? JSON.stringify(value) : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatContext(record: Record<string, unknown>, colors: boolean): string {
  const pairs: string[] = [];
  for (const [key, value] of Object.entries(record)) {
    if (IGNORED_CONTEXT_KEYS.has(key) || value === undefined) continue;
    const formattedKey = paint(`${key}=`, ANSI.gray, colors);
    const formattedVal = key === 'errorCode' ? paint(formatContextValue(value), ANSI.yellow, colors) : formatContextValue(value);
    pairs.push(`${formattedKey}${formattedVal}`);
  }
  return pairs.join(' ');
}

function formatErrorBlock(err: unknown, colors: boolean): string {
  if (!err || typeof err !== 'object') return '';
  const errorObj = err as { type?: unknown; message?: unknown; stack?: unknown };
  const rawStack = typeof errorObj.stack === 'string' && errorObj.stack.trim() ? errorObj.stack.trim() : null;
  if (rawStack) {
    const lines = rawStack.split(/\r?\n/);
    const [head, ...frames] = lines;
    const formattedHead = paint(`    ${head ?? ''}`, ANSI.red, colors);
    const formattedFrames = frames.map((frame) => paint(`    ${frame.trim()}`, ANSI.gray, colors));
    return `\n${[formattedHead, ...formattedFrames].join('\n')}`;
  }
  const type = typeof errorObj.type === 'string' ? `${errorObj.type}: ` : '';
  const message = typeof errorObj.message === 'string' ? errorObj.message : JSON.stringify(err);
  return `\n${paint(`    ${type}${message}`, ANSI.red, colors)}`;
}

export function formatPrettyLog(record: Record<string, unknown>, options: { colors?: boolean } = {}): string {
  const colors = options.colors ?? true;
  const timestamp = paint(formatTimestamp(record.time), ANSI.gray, colors);
  const level = normalizeLevel(record.level);
  const levelBadge = formatLevelBadge(level, colors);
  const reqId = formatShortReqId(record.reqId, colors);

  const parts: string[] = [timestamp, levelBadge];
  if (reqId) parts.push(reqId);

  const method = typeof record.method === 'string' ? record.method : undefined;
  const url = typeof record.url === 'string' ? record.url : undefined;
  const statusCode = typeof record.statusCode === 'number' ? record.statusCode : undefined;
  const responseTime = typeof record.responseTime === 'number' ? record.responseTime : undefined;

  if (method && url && statusCode !== undefined) {
    const { icon, badge } = formatStatus(statusCode, colors);
    parts.push(icon, paint(method.padEnd(6, ' '), ANSI.bold, colors), url, badge);
    if (responseTime !== undefined) parts.push(formatDuration(responseTime, colors));
  } else if (typeof record.msg === 'string' && record.msg.length > 0) {
    parts.push(record.msg);
  }

  const context = formatContext(record, colors);
  if (context) parts.push(context);

  const errorBlock = formatErrorBlock(record.err, colors);
  return `${parts.join(' ')}${errorBlock}\n`;
}

export function createPrettyStream(
  destination: NodeJS.WritableStream = process.stdout,
  options: { colors?: boolean } = {},
): Writable {
  let buffer = '';

  const flushLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        destination.write(formatPrettyLog(parsed, options));
        return;
      }
    } catch {
      // Non-JSON line: pass through unchanged.
    }
    destination.write(`${line}\n`);
  };

  return new Writable({
    write(chunk, _encoding, callback) {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) flushLine(line);
      callback();
    },
    final(callback) {
      if (buffer.length > 0) {
        flushLine(buffer);
        buffer = '';
      }
      callback();
    },
  });
}

export function createLoggerOptions(config: LoggerConfig = {}): FastifyServerOptions['logger'] {
  const level = config.level ?? 'info';
  const format = resolveLogFormat(config.format ?? 'auto', config.isTTY);
  const destination = config.destination ?? process.stdout;

  const baseOptions = {
    level,
    redact: {
      paths: [...REDACTED_PATHS],
      censor: '[REDACTED]',
    },
    formatters: {
      level: (label: string) => ({ level: label }),
    },
  };

  if (format === 'pretty') {
    return {
      ...baseOptions,
      stream: createPrettyStream(destination, { colors: config.colors ?? true }),
    };
  }

  return config.destination ? { ...baseOptions, stream: destination } : baseOptions;
}
