import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

/** Duraciones de negocio para el flujo de entrada a la beta. */
export const INVITATION_TTL_DAYS = 7;
export const INVITATION_TTL_MS = INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000;

export const VERIFICATION_TTL_MINUTES = 10;
export const VERIFICATION_TTL_MS = VERIFICATION_TTL_MINUTES * 60 * 1000;
export const VERIFICATION_MAX_ATTEMPTS = 5;

export const PROMO_CODE_TTL_DAYS = 30;
export const PROMO_CODE_TTL_MS = PROMO_CODE_TTL_DAYS * 24 * 60 * 60 * 1000;
export const PROMO_CODE_DEFAULT_GRANT_DAYS = 30;

/**
 * Alfabeto para códigos promocionales: 31 caracteres sin 0/O/1/I/L para que
 * puedan dictarse por teléfono o transcribirse sin ambigüedad visual.
 */
export const PROMO_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const PROMO_CODE_LENGTH = 12;

const sha256Hex = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

/** Comparación en tiempo constante para digests sha256 en hex. */
export function hashesEqual(expectedHex: string, actualHex: string): boolean {
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = Buffer.from(actualHex, 'hex');
  if (expected.length === 0 || expected.length !== actual.length) {
    return false;
  }
  return timingSafeEqual(expected, actual);
}

/** Token de invitación: 32 bytes aleatorios en base64url. */
export function generateInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

/** En BD nunca vive el token en claro, solo su sha256 en hex. */
export function hashInvitationToken(token: string): string {
  return sha256Hex(token);
}

/** Código de verificación de correo: 6 dígitos uniformes con crypto.randomInt. */
export function generateVerificationCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * El hash liga el código al userId (`sha256("${userId}:${code}")`) para que
 * el mismo código de 6 dígitos en dos usuarios distintos produzca hashes
 * distintos. Nunca se persiste el código en claro.
 */
export function hashVerificationCode(userId: string, code: string): string {
  return sha256Hex(`${userId}:${code}`);
}

/** Código promocional de 12 caracteres sin 0/O/1/I/L (sin sesgo de módulo). */
export function generatePromoCode(): string {
  let result = '';
  for (let i = 0; i < PROMO_CODE_LENGTH; i += 1) {
    result += PROMO_CODE_ALPHABET[randomInt(0, PROMO_CODE_ALPHABET.length)];
  }
  return result;
}

/**
 * Normaliza un código promocional introducido por el usuario (permite copiarlo
 * en minúsculas o separado con espacios/guiones al dictarlo).
 */
export function normalizePromoCode(code: string): string {
  return code.trim().replace(/[\s-]+/g, '').toUpperCase();
}

/** Hash sha256 en hex del código promocional normalizado. */
export function hashPromoCode(code: string): string {
  return sha256Hex(normalizePromoCode(code));
}

/** Últimos 4 caracteres del código para soporte, sin exponer el código completo. */
export function promoCodeHint(code: string): string {
  return normalizePromoCode(code).slice(-4);
}
