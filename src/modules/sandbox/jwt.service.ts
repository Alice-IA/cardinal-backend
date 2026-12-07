import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { env } from '../../config/env';
import { prisma } from '../../config/prisma';
import { decryptToken } from '../../utils/crypto';
import { sandboxNotFound } from '../../utils/errors';

export type SandboxTokenKind = 'ws' | 'attach';

export interface MintSandboxTokenOptions {
  /** Override del emisor (por defecto `env.SANDBOX_JWT_ISSUER`). */
  issuer?: string;
  /** Override del TTL en segundos (permite TTL negativo en tests). */
  ttlSeconds?: number;
  /** Reloj inyectable en ms (por defecto `Date.now`). */
  now?: () => number;
}

const ALG = 'HS256';

const AUDIENCE_BY_KIND: Readonly<Record<SandboxTokenKind, string>> = {
  ws: 'appserver',
  attach: 'attach',
};

/**
 * Emisión de JWTs efímeros HS256 para autenticar peticiones hacia los
 * servicios de un sandbox (`appserver` para WS/HTTP del App Server, `attach`
 * para el servicio de adjuntos).
 *
 * El aislamiento entre sandboxes lo da el secreto compartido distinto por
 * contenedor (`ws_secret_ciphertext` / `attach_secret_ciphertext`); la
 * audiencia distingue el servicio para que un token de un servicio no sirva en
 * el otro.
 *
 * Ambas columnas las escribe el aprovisionamiento (o `sandbox:set-secret`). Si
 * el contenedor no existe o la columna correspondiente está en NULL, se lanza
 * `sandboxNotFound()` (404 SANDBOX_NOT_FOUND) a propósito.
 *
 * `decryptToken` propaga `TokenDecryptionError` si el ciphertext está corrupto;
 * la ruta lo traduce a 500 INTERNAL_ERROR sin loguear ciphertext, clave,
 * secreto ni firma.
 */
export async function mintSandboxToken(
  sandboxId: string,
  kind: SandboxTokenKind,
  key: Buffer,
  options: MintSandboxTokenOptions = {},
): Promise<string> {
  const ciphertext = await readSecretCiphertext(sandboxId, kind);

  if (!ciphertext) {
    throw sandboxNotFound();
  }

  const secret = decryptToken(ciphertext, key);
  const secretBytes = new TextEncoder().encode(secret);

  const issuer = options.issuer ?? env.SANDBOX_JWT_ISSUER;
  const ttlSeconds =
    options.ttlSeconds ??
    (kind === 'ws' ? env.SANDBOX_JWT_TTL_SECONDS : env.ATTACH_JWT_TTL_SECONDS);
  const iat = Math.floor((options.now ? options.now() : Date.now()) / 1000);
  const exp = iat + ttlSeconds;

  return new SignJWT({})
    .setProtectedHeader({ alg: ALG, typ: 'JWT' })
    .setIssuer(issuer)
    .setAudience(AUDIENCE_BY_KIND[kind])
    .setSubject(sandboxId)
    .setIssuedAt(iat)
    .setExpirationTime(exp)
    .setJti(randomUUID())
    .sign(secretBytes);
}

async function readSecretCiphertext(
  sandboxId: string,
  kind: SandboxTokenKind,
): Promise<string | null> {
  if (kind === 'ws') {
    const container = await prisma.container.findUnique({
      where: { id: sandboxId },
      select: { wsSecretCiphertext: true },
    });
    return container?.wsSecretCiphertext ?? null;
  }

  const container = await prisma.container.findUnique({
    where: { id: sandboxId },
    select: { attachSecretCiphertext: true },
  });
  return container?.attachSecretCiphertext ?? null;
}
