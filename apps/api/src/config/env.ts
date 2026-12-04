import { z } from 'zod';

/**
 * Variables de entorno validadas al arrancar. Si falta algo o un secreto es débil la API
 * no arranca (mejor fallar en el deploy que en la primera petición).
 */
const bool = z
  .enum(['true', 'false', '1', '0'])
  .transform((v) => v === 'true' || v === '1');

const secret = z.string().min(32, 'debe tener al menos 32 caracteres');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: z.string().min(1),

    /** Orígenes permitidos por CORS, separados por coma. Vacío = ninguno (las apps nativas no lo necesitan). */
    CORS_ORIGINS: z.string().default('http://localhost:5173'),
    /** Saltos de proxy inverso de confianza (Caddy/Nginx delante de la API). Necesario para leer la IP real. */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    /** URL pública de esta API (enlaces de archivos locales y webhooks GPS). */
    API_PUBLIC_URL: z.string().url().default('http://localhost:3000'),
    /** URL pública de la web: se usa en los enlaces de invitación y recuperación de contraseña. */
    APP_PUBLIC_URL: z.string().url().default('http://localhost:5173'),

    JWT_ACCESS_SECRET: secret,
    JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
    JWT_REFRESH_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /** Firma de los enlaces de invitación / cambio de contraseña. */
    PASSWORD_TOKEN_SECRET: secret,

    UNSUBSCRIBE_TOKEN_SECRET: secret,
    /** Firma de enlaces temporales a archivos (driver local) y tokens de webhooks GPS. */
    FILE_URL_SECRET: secret,
    GPS_WEBHOOK_SECRET: secret,
    /** Clave AES-256 (32 bytes en base64) para cifrar credenciales de plataformas GPS. */
    GPS_CREDENTIALS_KEY: z
      .string()
      .refine((k) => Buffer.from(k, 'base64').length === 32, 'debe ser 32 bytes en base64 (openssl rand -base64 32)'),
    /**
     * Código de primera instalación: lo genera deploy/preparar.sh y lo pide el asistente web
     * que crea al administrador de la plataforma (impide que un tercero se adelante).
     * Vacío = no se pide (solo desarrollo).
     */
    SETUP_CODE: z.string().trim().max(128).default(''),
    /** Desactiva los procesos en segundo plano (sincronización GPS, cancelaciones). Útil en pruebas. */
    DISABLE_JOBS: bool.default(false),
    /** Desactiva los límites de peticiones. Solo se acepta con NODE_ENV=test (pruebas e2e). */
    DISABLE_THROTTLE: bool.default(false),
    UNSUBSCRIBE_TOKEN_PREVIOUS_SECRETS: z.string().default(''),

    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    STORAGE_LOCAL_DIR: z.string().default('./var/uploads'),
    S3_ENDPOINT: z.string().optional(),
    S3_REGION: z.string().default('us-east-1'),
    S3_BUCKET: z.string().default('controlflota-evidence'),
    S3_ACCESS_KEY_ID: z.string().optional(),
    S3_SECRET_ACCESS_KEY: z.string().optional(),
    S3_FORCE_PATH_STYLE: bool.default(true),
    UPLOAD_MAX_BYTES: z.coerce.number().int().min(100_000).max(50_000_000).default(10_000_000),

    /** Geocodificación inversa en el servidor. `none` = no se consulta a terceros. */
    GEOCODER: z.enum(['none', 'nominatim']).default('none'),
    GEOCODER_URL: z.string().url().default('https://nominatim.openstreetmap.org'),
    GEOCODER_USER_AGENT: z.string().default('ControlFlota/1.0'),

    /**
     * Entrada desde Roadsafe GPS (Traccar) en el mismo dominio: dirección interna del servidor
     * Traccar (p. ej. http://host.docker.internal:8082). Vacío = desactivada.
     */
    TRACCAR_SSO_URL: z.union([z.literal(''), z.string().url()]).default(''),
    /** Plan de las empresas que se crean solas al entrar desde Traccar (vacío = el más barato activo). */
    TRACCAR_SSO_PLAN: z.string().trim().max(40).default(''),

  })
  .superRefine((env, ctx) => {
    if (env.STORAGE_DRIVER === 's3' && (!env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) {
      ctx.addIssue({ code: 'custom', path: ['S3_ACCESS_KEY_ID'], message: 'requerido con STORAGE_DRIVER=s3' });
    }
    if (env.NODE_ENV === 'production') {
      for (const key of ['JWT_ACCESS_SECRET', 'PASSWORD_TOKEN_SECRET', 'UNSUBSCRIBE_TOKEN_SECRET', 'FILE_URL_SECRET', 'GPS_WEBHOOK_SECRET'] as const) {
        if (/cambia-esto/i.test(env[key])) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'usa un secreto real en producción' });
        }
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Configuración inválida:\n${lines}`);
  }
  return parsed.data;
}

/** Configuración del proceso (se valida una sola vez). */
export function env(): Env {
  cached ??= loadEnv();
  return cached;
}
