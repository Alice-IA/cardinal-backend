import pino from 'pino';
import pinoHttp from 'pino-http';
import { env } from '../config/env';

const level =
  env.NODE_ENV === 'test' ? 'silent' : env.NODE_ENV === 'production' ? 'info' : 'debug';

const STRIPE_SECRET_VALUE_RE = /\b(?:sk|whsec)_[A-Za-z0-9_]+/g;

export function scrubStripeSecretsInString(value: string): string {
  return value.replace(STRIPE_SECRET_VALUE_RE, '[REDACTED]');
}

function scrubStripeSecretsInValue(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (typeof value === 'string') {
    return scrubStripeSecretsInString(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => scrubStripeSecretsInValue(item, seen));
  }

  // Conserva objetos no planos (Date, Buffer, etc.) sin corromper su forma.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    out[key] = scrubStripeSecretsInValue(entry, seen);
  }
  return out;
}

export const REDACT_PATHS = [
  'password',
  '*.password',
  'newPassword',
  '*.newPassword',
  'token',
  '*.token',
  'accessToken',
  '*.accessToken',
  'refreshToken',
  '*.refreshToken',
  'passwordHash',
  '*.passwordHash',
  'tokenHash',
  '*.tokenHash',
  'authorization',
  '*.authorization',
  'cookie',
  '*.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  // Secreto backend → gateway: nunca debe aparecer en un access log.
  '["x-internal-token"]',
  'req.headers["x-internal-token"]',
  '*.headers["x-internal-token"]',
  // Secretos de sandbox VPS y LiteLLM: nunca deben aparecer en logs.
  'wsSecret',
  '*.wsSecret',
  'attachSecret',
  '*.attachSecret',
  'modelKey',
  '*.modelKey',
  'masterKey',
  '*.masterKey',
  'litellmMasterKey',
  '*.litellmMasterKey',
  'wsSecretCiphertext',
  '*.wsSecretCiphertext',
  'attachSecretCiphertext',
  '*.attachSecretCiphertext',
  'litellmKeyCiphertext',
  '*.litellmKeyCiphertext',
  // Secretos de Stripe: nunca deben aparecer en logs.
  'stripeSecretKey',
  '*.stripeSecretKey',
  'stripeWebhookSecret',
  '*.stripeWebhookSecret',
  'STRIPE_SECRET_KEY',
  '*.STRIPE_SECRET_KEY',
  'STRIPE_WEBHOOK_SECRET',
  '*.STRIPE_WEBHOOK_SECRET',
];

export function createLoggerOptions(
  destinationLevel: string = level,
): pino.LoggerOptions {
  return {
    level: destinationLevel,
    base: { service: 'alice-backend' },
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    serializers: {
      err(error: unknown) {
        const serialized = pino.stdSerializers.err(error as Error);
        const plain: Record<string, unknown> = {
          type: serialized.type,
          message:
            typeof serialized.message === 'string'
              ? scrubStripeSecretsInString(serialized.message)
              : serialized.message,
          stack:
            typeof serialized.stack === 'string'
              ? scrubStripeSecretsInString(serialized.stack)
              : serialized.stack,
        };
        for (const [k, v] of Object.entries(serialized)) {
          if (k !== 'type' && k !== 'message' && k !== 'stack') {
            plain[k] = scrubStripeSecretsInValue(v);
          }
        }
        return plain;
      },
    },
    formatters: {
      log(object) {
        return scrubStripeSecretsInValue(object) as Record<string, unknown>;
      },
    },
    hooks: {
      logMethod(inputArgs, method) {
        const sanitized = inputArgs.map((arg) =>
          typeof arg === 'string' ? scrubStripeSecretsInString(arg) : arg,
        );
        return method.apply(this, sanitized as Parameters<typeof method>);
      },
    },
  };
}

/**
 * Logger estructurado. La lista de redacción es explícita y defensiva: la regla
 * es no loguear nunca secretos, esto es la red de seguridad si algo se cuela.
 *
 * `pino-http` loguea req/res completos en debug, así que los headers sensibles
 * también están cubiertos aquí.
 */
export const logger = pino(createLoggerOptions());

export const httpLogger = pinoHttp({ logger });
