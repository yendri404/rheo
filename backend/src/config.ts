import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  PORT: z.coerce.number().int().positive().default(3000),
  HOST: z.string().default('0.0.0.0'),
  EXPO_ACCESS_TOKEN: z.string().optional(),
  // Optional VAPID keys for Web Push (PWA background notifications). Generate with: npx web-push generate-vapid-keys
  VAPID_PUBLIC_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  VAPID_PRIVATE_KEY: z.string().optional().transform((v) => (v ? v : undefined)),
  VAPID_SUBJECT: z.string().default('mailto:admin@rheo.app'),
  // Daily reminder notification (default 06:30 America/Caracas).
  REMINDER_ENABLED: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  REMINDER_TIME: z.string().regex(/^\d{2}:\d{2}$/, 'REMINDER_TIME must be HH:MM').default('06:30'),
  REMINDER_TIMEZONE: z.string().min(1).default('America/Caracas'),
  // Set to "true" when the API sits behind a reverse proxy (Caddy, nginx, a PaaS router) so
  // request.ip is the real client and the login throttle does not lock everyone out together.
  TRUST_PROXY: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  // Admin panel master password. Empty or unset disables the panel entirely.
  ADMIN_PASSWORD: z
    .string()
    .optional()
    .transform((value) => (value ? value : undefined))
    .refine((value) => value === undefined || value.length >= 12, 'ADMIN_PASSWORD must be at least 12 characters'),
  // OpenRouteService: set ORS_BASE_URL for self-hosted (e.g. http://ors:8080/ors, no key needed),
  // or ORS_API_KEY for hosted api.openrouteservice.org (free tier: 2,000/day).
  ORS_BASE_URL: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  ORS_API_KEY: z.string().optional().transform((v) => (v?.trim() ? v.trim() : undefined)),
  // 0 = unlimited (default when self-hosting with ORS_BASE_URL); defaults to 1,800/day when using hosted ORS.
  ORS_DAILY_CAP: z
    .string()
    .optional()
    .transform((v) => (v?.trim() ? Number(v) : undefined))
    .refine((v) => v === undefined || (Number.isInteger(v) && v >= 0), 'ORS_DAILY_CAP must be a non-negative integer'),
  ROUTES_CACHE_TTL_MINUTES: z.coerce.number().int().positive().default(60),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
