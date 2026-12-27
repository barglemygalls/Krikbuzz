import { z } from 'zod'

const DEV_JWT_PLACEHOLDER = 'dev-only-change-this-to-a-random-secret-of-at-least-32-characters'

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().url().refine((value) => value.startsWith('postgresql://') || value.startsWith('postgres://'), 'DATABASE_URL must be a PostgreSQL connection URL'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must contain at least 32 characters'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  CORS_ORIGIN: z.string().url().default('http://127.0.0.1:5173'),
  TRUST_PROXY: z.enum(['true', 'false']).optional().transform((value) => value === 'true'),
  WS_MAX_CONNECTIONS: z.coerce.number().int().min(10).max(200_000).optional(),
  WS_MAX_CONNECTIONS_PER_MATCH: z.coerce.number().int().min(10).max(200_000).optional(),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(250).max(3000).default(3000),
  SIMULATOR_LEASE_MS: z.coerce.number().int().min(1000).default(10_000),
  DEMO_RESET_PAUSE_MS: z.coerce.number().int().min(500).max(300_000).default(15_000),
  MODERATION_PROVIDER: z.enum(['unconfigured', 'openai', 'http']).default('unconfigured'),
  MODERATION_API_KEY: z.string().min(1).optional(),
  MODERATION_API_URL: z.string().url().optional(),
  MODERATION_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  MODERATION_MODEL: z.string().min(1).default('omni-moderation-latest'),
  MODERATION_TIMEOUT_MS: z.coerce.number().int().min(250).max(15_000).default(4_000),
  AI_PROVIDER: z.enum(['unconfigured', 'openai', 'http']).default('unconfigured'),
  AI_API_KEY: z.string().min(1).optional(),
  AI_API_URL: z.string().url().optional(),
  AI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  AI_MODEL: z.string().min(1).default('gpt-4o-mini'),
  AI_TIMEOUT_MS: z.coerce.number().int().min(250).max(15_000).default(4_000),
}).refine((config) => config.SIMULATOR_LEASE_MS > config.SIMULATOR_INTERVAL_MS * 2, {
  message: 'SIMULATOR_LEASE_MS must exceed twice the simulator interval', path: ['SIMULATOR_LEASE_MS'],
}).refine((config) => config.NODE_ENV !== 'production' || config.JWT_SECRET !== DEV_JWT_PLACEHOLDER, {
  message: 'JWT_SECRET must be replaced with a unique secret in production', path: ['JWT_SECRET'],
}).refine((config) => {
  if (config.NODE_ENV !== 'production') return true
  const hostname = new URL(config.CORS_ORIGIN).hostname.toLowerCase()
  return hostname !== 'localhost' && hostname !== '127.0.0.1' && hostname !== '::1' && hostname !== '[::1]'
}, {
  message: 'CORS_ORIGIN must not use a localhost/loopback address in production', path: ['CORS_ORIGIN'],
}).refine((config) => config.NODE_ENV !== 'production' || config.MODERATION_PROVIDER !== 'openai' || Boolean(config.MODERATION_API_KEY), {
  message: 'MODERATION_API_KEY is required in production when MODERATION_PROVIDER=openai', path: ['MODERATION_API_KEY'],
}).refine((config) => config.NODE_ENV !== 'production' || config.MODERATION_PROVIDER !== 'http' || Boolean(config.MODERATION_API_URL), {
  message: 'MODERATION_API_URL is required in production when MODERATION_PROVIDER=http', path: ['MODERATION_API_URL'],
}).refine((config) => config.NODE_ENV !== 'production' || config.AI_PROVIDER !== 'openai' || Boolean(config.AI_API_KEY), {
  message: 'AI_API_KEY is required in production when AI_PROVIDER=openai', path: ['AI_API_KEY'],
}).refine((config) => config.NODE_ENV !== 'production' || config.AI_PROVIDER !== 'http' || Boolean(config.AI_API_URL), {
  message: 'AI_API_URL is required in production when AI_PROVIDER=http', path: ['AI_API_URL'],
})

export type AppConfig = z.infer<typeof environmentSchema>

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = environmentSchema.safeParse(env)
  if (!parsed.success) {
    const keys = parsed.error.issues.map((issue) => String(issue.path[0])).join(', ')
    throw new Error(`Invalid environment configuration: ${keys}`)
  }
  return parsed.data
}
