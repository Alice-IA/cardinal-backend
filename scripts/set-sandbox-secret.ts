/**
 * Registra (o actualiza) el secreto compartido cifrado de un sandbox en la BD.
 *
 * Existe porque todavía no hay aprovisionamiento automatizado y hay que
 * registrar a mano el secreto generado en la máquina del sandbox antes de que
 * `/internal/credentials` o `/internal/attach-credentials` puedan emitir JWTs
 * HS256 para ese contenedor.
 *
 * Uso:
 *   npm run sandbox:set-secret -- <sandboxId> --kind=ws --file=/ruta/secreto
 *   npm run sandbox:set-secret -- <sandboxId> --kind=attach --file=/ruta/secreto
 *
 * - Lee el archivo, valida que tenga al menos 32 caracteres, lo cifra con
 *   `encryptToken` (AES-256-GCM) y lo guarda en `ws_secret_ciphertext` o
 *   `attach_secret_ciphertext`.
 * - Es idempotente: correrlo de nuevo reemplaza el ciphertext de la columna.
 * - Nunca imprime el secreto ni la clave de cifrado: solo muestra el sha256
 *   truncado a 16 caracteres hexadecimales.
 *
 * No importa `src/config/env.ts` a propósito: solo necesita `DATABASE_URL` y
 * `TOKEN_ENCRYPTION_KEY`, para poder ejecutarse en hosts sin el resto de
 * secretos del servidor HTTP.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import dotenv from 'dotenv';
import { encryptToken } from '../src/utils/crypto';

dotenv.config({ quiet: true });

type SecretKind = 'ws' | 'attach';

interface Args {
  sandboxId: string;
  kind: SecretKind;
  file: string;
}

const MIN_SECRET_LENGTH = 32;
const USAGE = 'Uso: npm run sandbox:set-secret -- <sandboxId> --kind=ws|attach --file=/ruta/secreto';

function fail(message: string): never {
  console.error(`\n  Error: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  let kindRaw: string | undefined;
  let file: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i]!;
    if (raw.startsWith('--kind=')) {
      kindRaw = raw.slice('--kind='.length);
    } else if (raw === '--kind') {
      kindRaw = argv[++i];
    } else if (raw.startsWith('--file=')) {
      file = raw.slice('--file='.length);
    } else if (raw === '--file') {
      file = argv[++i];
    } else if (raw.startsWith('--')) {
      fail(`opción desconocida: ${raw}. ${USAGE}`);
    } else {
      positional.push(raw);
    }
  }

  const sandboxId = positional[0]?.trim();
  if (!sandboxId) {
    fail(`falta <sandboxId>. ${USAGE}`);
  }
  if (positional.length > 1) {
    fail(`solo se espera un <sandboxId> como argumento posicional. ${USAGE}`);
  }
  if (kindRaw !== 'ws' && kindRaw !== 'attach') {
    fail(`--kind debe ser "ws" o "attach". ${USAGE}`);
  }
  if (!file || !file.trim()) {
    fail(`falta --file=/ruta/secreto. ${USAGE}`);
  }

  return { sandboxId, kind: kindRaw, file: file.trim() };
}

function loadEncryptionKey(): Buffer {
  const raw = process.env.TOKEN_ENCRYPTION_KEY;
  if (!raw) {
    fail('TOKEN_ENCRYPTION_KEY no está definida');
  }
  const decoded = Buffer.from(raw, 'base64');
  if (decoded.length !== 32 || decoded.toString('base64') !== raw) {
    fail('TOKEN_ENCRYPTION_KEY debe ser base64 de exactamente 32 bytes');
  }
  return decoded;
}

function readSecretFromFile(filePath: string): string {
  let raw: string;
  try {
    raw = readFileSync(filePath, 'utf8');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail(`no se pudo leer el archivo de secreto (${filePath}): ${message}`);
  }

  const secret = raw.trim();
  if (secret.length < MIN_SECRET_LENGTH) {
    fail(`el secreto debe tener al menos ${MIN_SECRET_LENGTH} caracteres`);
  }
  return secret;
}

async function main(): Promise<void> {
  const { sandboxId, kind, file } = parseArgs(process.argv.slice(2));
  const key = loadEncryptionKey();
  const secret = readSecretFromFile(file);
  const ciphertext = encryptToken(secret, key);
  const fingerprint = createHash('sha256').update(secret, 'utf8').digest('hex').slice(0, 16);

  const prisma = new PrismaClient();
  try {
    const existing = await prisma.container.findUnique({
      where: { id: sandboxId },
      select: { id: true },
    });

    if (!existing) {
      throw new Error(`contenedor no encontrado: ${sandboxId}`);
    }

    await prisma.container.update({
      where: { id: sandboxId },
      data:
        kind === 'ws'
          ? { wsSecretCiphertext: ciphertext }
          : { attachSecretCiphertext: ciphertext },
      select: { id: true },
    });

    console.log(
      `Secreto guardado para sandbox=${sandboxId} kind=${kind} sha256=${fingerprint}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`\n  Falló sandbox:set-secret: ${message}\n`);
  process.exitCode = 1;
});
