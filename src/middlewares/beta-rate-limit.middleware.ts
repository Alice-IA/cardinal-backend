import type { RequestHandler } from 'express';
import { rateLimited } from '../utils/errors';
import { readEmailFromBody } from './rate-limit.middleware';

const DEFAULT_MAX_KEYS = 10_000;
const DEFAULT_PRUNE_INTERVAL_MS = 60 * 1000;

/**
 * Limitador de ventana deslizante en memoria para rutas públicas de la beta.
 *
 * El schema actual no tiene tabla para rate-limit de /beta/* (y la app Express
 * no recibe cliente Redis). Para evitar que el Map crezca sin límite, poda las
 * claves expiradas por intervalo y aplica un tope de claves desalojando la más
 * vieja si se alcanza el máximo. Si más adelante corre detrás de varias
 * réplicas, este store deberá moverse a Redis.
 */
class SlidingWindowCounter {
  private readonly buckets = new Map<string, number[]>();
  private lastPruneAt = 0;

  constructor(
    readonly maxRequests: number,
    readonly windowMs: number,
    readonly maxKeys: number = DEFAULT_MAX_KEYS,
    readonly pruneIntervalMs: number = DEFAULT_PRUNE_INTERVAL_MS,
  ) {}

  /** Elimina todas las claves sin actividad dentro de la ventana actual. */
  private pruneExpired(now: number): void {
    const cutoff = now - this.windowMs;
    for (const [key, timestamps] of this.buckets) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else if (active.length !== timestamps.length) {
        this.buckets.set(key, active);
      }
    }
    this.lastPruneAt = now;
  }

  /** Poda periódica + tope duro de memoria desalojando la clave más vieja. */
  private maintain(now: number): void {
    if (now - this.lastPruneAt >= this.pruneIntervalMs) {
      this.pruneExpired(now);
    }

    if (this.buckets.size >= this.maxKeys) {
      this.pruneExpired(now);
      // Map preserva el orden de inserción: la primera entrada es la más vieja.
      while (this.buckets.size >= this.maxKeys) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }
  }

  /**
   * Comprueba si la clave está dentro del límite. Devuelve `retryAfterSeconds`
   * cuando se rechaza o `null` si se permite (y registra el intento).
   */
  consume(key: string, now = Date.now()): number | null {
    this.maintain(now);

    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const remainingMs = Math.max(1000, oldest + this.windowMs - now);
      // Re-insertamos para mantener el orden por uso reciente.
      this.buckets.delete(key);
      this.buckets.set(key, active);
      return Math.ceil(remainingMs / 1000);
    }

    active.push(now);
    this.buckets.delete(key);
    this.buckets.set(key, active);
    return null;
  }

  /** Verifica sin consumir (para no gastar cuota en una clave si la otra falla). */
  check(key: string, now = Date.now()): number | null {
    if (now - this.lastPruneAt >= this.pruneIntervalMs) {
      this.pruneExpired(now);
    }

    const cutoff = now - this.windowMs;
    const existing = this.buckets.get(key);
    if (!existing) return null;

    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
      return null;
    }
    this.buckets.set(key, active);

    if (active.length >= this.maxRequests) {
      const oldest = active[0] ?? now;
      const remainingMs = Math.max(1000, oldest + this.windowMs - now);
      return Math.ceil(remainingMs / 1000);
    }
    return null;
  }

  clear(): void {
    this.buckets.clear();
    this.lastPruneAt = 0;
  }
}

const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;

/** POST /beta/apply: 20 solicitudes por IP y 5 por correo en 15 minutos. */
export const APPLY_IP_LIMIT = 20;
export const APPLY_EMAIL_LIMIT = 5;

/** POST /beta/register: 10 intentos por IP en 15 minutos. */
export const REGISTER_IP_LIMIT = 10;

/** POST /beta/verify-email/resend: máximo 3 envíos por hora por correo. */
export const RESEND_EMAIL_LIMIT = 3;

const applyByIp = new SlidingWindowCounter(APPLY_IP_LIMIT, FIFTEEN_MINUTES_MS);
const applyByEmail = new SlidingWindowCounter(APPLY_EMAIL_LIMIT, FIFTEEN_MINUTES_MS);
const registerByIp = new SlidingWindowCounter(REGISTER_IP_LIMIT, FIFTEEN_MINUTES_MS);
const resendByEmail = new SlidingWindowCounter(RESEND_EMAIL_LIMIT, ONE_HOUR_MS);

/** Resetea los contadores en memoria (uso exclusivo en tests). */
export function resetBetaRateLimits(): void {
  applyByIp.clear();
  applyByEmail.clear();
  registerByIp.clear();
  resendByEmail.clear();
}

/**
 * Rate limit para POST /beta/apply por IP y por correo normalizado.
 * Ambos límites se evalúan antes de consumir para que el bloqueo sea limpio.
 */
export const betaApplyRateLimit: RequestHandler = (req, res, next) => {
  const now = Date.now();
  const ip = req.ip ?? '0.0.0.0';
  const email = readEmailFromBody(req.body);

  const ipRetry = applyByIp.check(ip, now);
  if (ipRetry !== null) {
    res.setHeader('Retry-After', String(ipRetry));
    next(rateLimited());
    return;
  }

  if (email) {
    const emailRetry = applyByEmail.check(email, now);
    if (emailRetry !== null) {
      res.setHeader('Retry-After', String(emailRetry));
      next(rateLimited());
      return;
    }
  }

  applyByIp.consume(ip, now);
  if (email) {
    applyByEmail.consume(email, now);
  }
  next();
};

/**
 * Rate limit por IP para POST /beta/register: frena fuerza bruta de tokens de
 * invitación y consumo de CPU en argon2id.
 */
export const betaRegisterRateLimit: RequestHandler = (req, res, next) => {
  const ip = req.ip ?? '0.0.0.0';
  const retryAfter = registerByIp.consume(ip, Date.now());
  if (retryAfter !== null) {
    res.setHeader('Retry-After', String(retryAfter));
    next(rateLimited());
    return;
  }
  next();
};

/**
 * Rate limit para POST /beta/verify-email/resend: máximo 3 por hora por correo.
 * Se aplica por correo normalizado antes de consultar la BD para que cuentas
 * existentes y no existentes respondan igual.
 */
export const resendVerificationRateLimit: RequestHandler = (req, res, next) => {
  const email = readEmailFromBody(req.body);
  // Sin correo válido en el body, dejamos que Zod devuelva 400.
  if (!email) {
    next();
    return;
  }

  const retryAfter = resendByEmail.consume(email, Date.now());
  if (retryAfter !== null) {
    res.setHeader('Retry-After', String(retryAfter));
    next(rateLimited());
    return;
  }

  next();
};
