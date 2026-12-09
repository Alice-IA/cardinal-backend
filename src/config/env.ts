import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ quiet: true });

/**
 * Validación de variables de entorno. Falla rápido: si algo falta o está mal,
 * el proceso no arranca (exit 1) en vez de fallar a mitad de un request.
 */

const secret = (name: string) =>
  z
    .string({ error: `${name} es obligatorio` })
    .min(32, `${name} debe tener al menos 32 caracteres`);

const rawSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z
    .string({ error: 'DATABASE_URL es obligatorio' })
    .refine((v) => v.startsWith('postgresql://') || v.startsWith('postgres://'), {
      message: 'DATABASE_URL debe ser una URL de PostgreSQL',
    }),
  CORS_ORIGINS: z
    .string({ error: 'CORS_ORIGINS es obligatorio' })
    .transform((v) => v.split(',').map((o) => o.trim()).filter(Boolean))
    .refine((origins) => origins.length > 0, { message: 'CORS_ORIGINS no puede estar vacío' }),
  ACCESS_TOKEN_SECRET: secret('ACCESS_TOKEN_SECRET'),
  REFRESH_TOKEN_SECRET: secret('REFRESH_TOKEN_SECRET'),
  // Secreto compartido con cardinal-gateway para autenticar /internal/*.
  //
  // Es el ÚNICO secreto que el gateway conoce. El `WS_TICKET_SECRET` vive SOLO
  // en el backend: el gateway ya no canjea tickets en proceso, los consume por
  // HTTP contra /internal/tickets/consume. Tampoco tiene Redis.
  INTERNAL_TOKEN: secret('INTERNAL_TOKEN'),
  // Redis del backend: reservas NX de tickets (ticket:used:<jti>).
  // En `NODE_ENV=test` basta una URL ficticia: los tests inyectan FakeRedis.
  // Nunca se loguea (puede contener credenciales en la URL).
  REDIS_URL: z.url({ error: 'REDIS_URL es obligatorio' }),
  // Clave HMAC de los tickets WS. Solo la conoce el backend.
  WS_TICKET_SECRET: secret('WS_TICKET_SECRET'),
  // Clave de cifrado del capability token en la BD: base64 de 32 bytes.
  // Se valida la forma canónica (ida y vuelta base64) para no aceptar texto
  // que Buffer.from(..., 'base64') "decodifique" ignorando caracteres.
  TOKEN_ENCRYPTION_KEY: z
    .string({ error: 'TOKEN_ENCRYPTION_KEY es obligatorio' })
    .refine(
      (value) => {
        const decoded = Buffer.from(value, 'base64');
        return decoded.length === 32 && decoded.toString('base64') === value;
      },
      { message: 'TOKEN_ENCRYPTION_KEY debe ser base64 de exactamente 32 bytes' },
    ),
  // ── JWT efímeros de sandbox (HS256 por servicio) ────────────────────────
  // Emisor y tiempos de vida de los tokens que el control plane firma para
  // autenticar peticiones al App Server (`appserver`) y al servicio de
  // adjuntos (`attach`).
  SANDBOX_JWT_ISSUER: z.string().min(1).default('alice-control'),
  SANDBOX_JWT_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  ATTACH_JWT_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  // ── Aprovisionamiento (fase provision) ──────────────────────────────────
  // URL del Sandbox Manager (servicio aparte; habla Docker y no toca Prisma).
  // No es un secreto: el token interno viaja en el header.
  MANAGER_URL: z
    .url({ error: 'MANAGER_URL debe ser una URL' })
    .default('http://sandbox-manager:8090'),
  // Nombre del agente primario creado con el SDK.
  AGENT_NAME: z.string().min(1).default('Alice'),
  // Fuente del systemPrompt. Si es relativa se resuelve desde el archivo
  // compilado (__dirname), NUNCA desde process.cwd(): el cwd cambia según
  // cómo se arranque el proceso. Si no existe, el arranque falla.
  AGENT_SYSTEM_PROMPT_PATH: z
    .string()
    .min(1)
    .default('assets/alice-persona.md'),
  // Timeout de las llamadas HTTP al manager (el manager tiene el suyo para
  // deploy.sh).
  PROVISION_TIMEOUT_MS: z.coerce.number().int().positive().default(180_000),
  // ── Aprovisionamiento VPS (Contabo) y LiteLLM ───────────────────────────
  // Cuando está activo (`true`), se exige LITELLM_MASTER_KEY al arrancar.
  VPS_PROVISION_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // URL base de LiteLLM compatible con OpenAI (debe terminar en `/v1`; se pasa
  // al cloud-init como `modelBaseUrl` y `litellm.service` deriva la base de
  // administración quitando el `/v1` final).
  LITELLM_BASE_URL: z
    .url({ error: 'LITELLM_BASE_URL debe ser una URL válida' })
    .default('http://litellm:4000/v1'),
  // Master key de LiteLLM. Obligatoria solo cuando VPS_PROVISION_ENABLED=true.
  // Nunca se loguea ni se expone en errores.
  LITELLM_MASTER_KEY: z.string().min(1).optional(),
  // Base de la API de administración de LiteLLM (sin `/v1`): `/key/generate`,
  // `/key/delete`, `/key/info`. En producción es la URL INTERNA
  // (`http://litellm:4000`) porque la pública está restringida a `/v1/*` en el
  // túnel y su raíz responde 503. Si falta, se deriva de LITELLM_BASE_URL.
  LITELLM_ADMIN_URL: z.url({ error: 'LITELLM_ADMIN_URL debe ser una URL válida' }).optional(),
  // Presupuesto por defecto por virtual key (USD) y ventana de renovación.
  LITELLM_DEFAULT_BUDGET_USD: z.coerce.number().positive().default(5),
  LITELLM_BUDGET_DURATION: z.string().min(1).default('1m'),
  // Defaults de Contabo enviados al Sandbox Manager.
  CONTABO_DEFAULT_PRODUCT_ID: z.string().min(1).default('V153'),
  CONTABO_DEFAULT_REGION: z.string().min(1).default('EU'),
  CONTABO_DEFAULT_IMAGE_ID: z.string().min(1).optional(),
  // ── Correo (beta-onboarding) ────────────────────────────────────────────
  // `file` escribe cada correo como .json en var/emails/; `none` no hace nada.
  EMAIL_TRANSPORT: z.enum(['file', 'none', 'resend']).default('file'),
  EMAIL_FROM: z.string().min(1).default('Alice Beta <no-reply@alice.local>'),
  // API key de Resend. Solo se exige cuando EMAIL_TRANSPORT=resend; el factory
  // de src/modules/email falla al arrancar si falta.
  RESEND_API_KEY: z.string().min(1).optional(),
  // URL pública del portal web para enlaces en correos (invitaciones, etc.).
  // Obligatoria en producción; en desarrollo/test cae en http://localhost:5173.
  PUBLIC_PORTAL_URL: z
    .url({ error: 'PUBLIC_PORTAL_URL debe ser una URL válida' })
    .optional(),
  // Habilita el registro abierto legado en POST /auth/register.
  // Por defecto false (la entrada pública es exclusivamente vía invitación beta).
  ALLOW_OPEN_REGISTRATION: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // ── Stripe (facturación automática con tarjeta) ───────────────────────────
  // Cuando está activo (`true`), STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET y
  // STRIPE_PRICE_ID son obligatorias al arrancar. Nunca se loguean.
  STRIPE_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  STRIPE_SECRET_KEY: z.string().min(1).optional(),
  STRIPE_WEBHOOK_SECRET: z.string().min(1).optional(),
  STRIPE_PRICE_ID: z.string().min(1).optional(),
  STRIPE_SUCCESS_URL: z
    .url({ error: 'STRIPE_SUCCESS_URL debe ser una URL válida' })
    .optional(),
  STRIPE_CANCEL_URL: z
    .url({ error: 'STRIPE_CANCEL_URL debe ser una URL válida' })
    .optional(),
});

const parsed = rawSchema
  .refine((v) => v.ACCESS_TOKEN_SECRET !== v.REFRESH_TOKEN_SECRET, {
    message: 'ACCESS_TOKEN_SECRET y REFRESH_TOKEN_SECRET deben ser distintos',
    path: ['REFRESH_TOKEN_SECRET'],
  })
  .refine((v) => v.NODE_ENV !== 'production' || v.PUBLIC_PORTAL_URL !== undefined, {
    message: 'PUBLIC_PORTAL_URL es obligatorio en producción',
    path: ['PUBLIC_PORTAL_URL'],
  })
  .refine((v) => !v.VPS_PROVISION_ENABLED || v.LITELLM_MASTER_KEY !== undefined, {
    message: 'LITELLM_MASTER_KEY es obligatorio cuando VPS_PROVISION_ENABLED=true',
    path: ['LITELLM_MASTER_KEY'],
  })
  .refine(
    (v) =>
      !v.VPS_PROVISION_ENABLED ||
      new URL(v.LITELLM_BASE_URL).pathname.replace(/\/+$/, '').endsWith('/v1'),
    {
      message: 'LITELLM_BASE_URL debe terminar en /v1 cuando VPS_PROVISION_ENABLED=true',
      path: ['LITELLM_BASE_URL'],
    },
  )
  // Con el provisionamiento VPS activo, la base de administración tiene que ser
  // explícita: derivarla de la pública deja de funcionar en cuanto el túnel
  // restringe el host a `/v1/*`, y el fallo aparecería como un 503 al crear la
  // primera key en lugar de al arrancar.
  .refine((v) => !v.VPS_PROVISION_ENABLED || v.LITELLM_ADMIN_URL !== undefined, {
    message: 'LITELLM_ADMIN_URL es obligatoria cuando VPS_PROVISION_ENABLED=true (URL interna, sin /v1)',
    path: ['LITELLM_ADMIN_URL'],
  })
  .refine(
    (v) =>
      v.LITELLM_ADMIN_URL === undefined ||
      !new URL(v.LITELLM_ADMIN_URL).pathname.replace(/\/+$/, '').endsWith('/v1'),
    {
      message: 'LITELLM_ADMIN_URL es la base de administración y NO debe terminar en /v1',
      path: ['LITELLM_ADMIN_URL'],
    },
  )
  .refine((v) => !v.STRIPE_ENABLED || v.STRIPE_SECRET_KEY !== undefined, {
    message: 'STRIPE_SECRET_KEY es obligatorio cuando STRIPE_ENABLED=true',
    path: ['STRIPE_SECRET_KEY'],
  })
  .refine((v) => !v.STRIPE_ENABLED || v.STRIPE_WEBHOOK_SECRET !== undefined, {
    message: 'STRIPE_WEBHOOK_SECRET es obligatorio cuando STRIPE_ENABLED=true',
    path: ['STRIPE_WEBHOOK_SECRET'],
  })
  .refine((v) => !v.STRIPE_ENABLED || v.STRIPE_PRICE_ID !== undefined, {
    message: 'STRIPE_PRICE_ID es obligatorio cuando STRIPE_ENABLED=true',
    path: ['STRIPE_PRICE_ID'],
  })
  .transform((v) => {
    const portalUrl = v.PUBLIC_PORTAL_URL ?? 'http://localhost:5173';
    const portalBase = portalUrl.replace(/\/+$/, '');
    return {
      ...v,
      PUBLIC_PORTAL_URL: portalUrl,
      STRIPE_SUCCESS_URL:
        v.STRIPE_SUCCESS_URL ?? `${portalBase}/facturacion?checkout=success`,
      STRIPE_CANCEL_URL:
        v.STRIPE_CANCEL_URL ?? `${portalBase}/facturacion?checkout=cancel`,
    };
  })
  .safeParse(process.env);

if (!parsed.success) {
  // No usamos el logger aquí a propósito: el logger depende del env.
  const detail = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(raíz)'}: ${issue.message}`)
    .join('\n');
  process.stderr.write(`Configuración de entorno inválida:\n${detail}\n`);
  process.exit(1);
}

export const env = parsed.data;

export type Env = typeof env;
