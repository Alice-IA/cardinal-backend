/**
 * Crea o promueve el primer administrador de Alice.
 *
 * Existe porque hay un huevo y gallina: registrarse exige una invitación, las
 * invitaciones solo las emite un administrador, y la base arranca sin ninguno.
 * Este script es la única puerta de entrada a ese rol, y se corre desde la
 * máquina, nunca por HTTP.
 *
 * Uso:
 *   npm run seed:admin -- correo@dominio.com
 *   npm run seed:admin -- correo@dominio.com --password="..." --name="Jesus"
 *
 * Si no se pasa --password y el usuario no existe, se genera una contraseña
 * aleatoria y se imprime UNA vez. No se guarda en claro en ningún lado.
 *
 * Es idempotente: correrlo dos veces no duplica ni rompe nada. Si el usuario
 * ya existía, solo garantiza role='admin', status='active' y correo verificado.
 *
 * No usa src/config/env.ts a propósito: solo necesita DATABASE_URL, y así puede
 * correr en una máquina recién provisionada sin el resto de los secretos.
 */
import { PrismaClient } from '@prisma/client';
import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';

const prisma = new PrismaClient();

/**
 * Mismos parámetros que auth.service.ts (OWASP "m=19 MiB, t=2, p=1").
 * Se copian en lugar de importarse para no arrastrar la validación de todo el
 * entorno; los parámetros quedan grabados dentro del hash, así que un cambio
 * futuro en el original no invalida las contraseñas ya creadas.
 */
const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

interface Args {
  email: string;
  password?: string;
  name?: string;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(message: string): never {
  console.error(`\n  Error: ${message}\n`);
  process.exit(1);
}

function parseArgs(argv: string[]): Args {
  const positional: string[] = [];
  let password: string | undefined;
  let name: string | undefined;

  for (const raw of argv) {
    if (raw.startsWith('--password=')) {
      password = raw.slice('--password='.length);
    } else if (raw.startsWith('--name=')) {
      name = raw.slice('--name='.length);
    } else if (raw.startsWith('--')) {
      fail(`opción desconocida: ${raw}`);
    } else {
      positional.push(raw);
    }
  }

  const email = positional[0]?.trim().toLowerCase();
  if (!email) {
    fail('falta el correo. Uso: npm run seed:admin -- correo@dominio.com');
  }
  if (positional.length > 1) {
    fail('solo se espera un correo como argumento posicional');
  }
  if (!EMAIL_RE.test(email) || email.length > 254) {
    fail(`correo inválido: ${email}`);
  }
  if (password !== undefined && password.length < 12) {
    fail('la contraseña debe tener al menos 12 caracteres');
  }

  return { email, password, name };
}

/** Contraseña aleatoria legible: 24 caracteres base64url. */
function generatePassword(): string {
  return randomBytes(18).toString('base64url');
}

async function main(): Promise<void> {
  const { email, password, name } = parseArgs(process.argv.slice(2));

  const existing = await prisma.user.findFirst({
    where: { email: { equals: email, mode: 'insensitive' } },
    select: { id: true, email: true, role: true, status: true, emailVerifiedAt: true },
  });

  const now = new Date();

  if (existing) {
    const data: {
      role: string;
      status: string;
      emailVerifiedAt?: Date;
      passwordHash?: string;
      name?: string;
    } = { role: 'admin', status: 'active' };

    if (!existing.emailVerifiedAt) {
      data.emailVerifiedAt = now;
    }
    if (name !== undefined) {
      data.name = name;
    }
    if (password !== undefined) {
      data.passwordHash = await argon2.hash(password, ARGON2_OPTIONS);
    }

    await prisma.user.update({ where: { id: existing.id }, data });

    console.log(`\n  Usuario existente, promovido a administrador.`);
    console.log(`  Correo: ${existing.email}`);
    console.log(`  Rol anterior: ${existing.role} → admin`);
    if (!existing.emailVerifiedAt) {
      console.log(`  Correo marcado como verificado.`);
    }
    if (password !== undefined) {
      console.log(`  Contraseña actualizada.`);
    }
    console.log('');
    return;
  }

  const effectivePassword = password ?? generatePassword();
  const passwordHash = await argon2.hash(effectivePassword, ARGON2_OPTIONS);

  const created = await prisma.user.create({
    data: {
      email,
      passwordHash,
      name: name ?? null,
      role: 'admin',
      status: 'active',
      emailVerifiedAt: now,
    },
    select: { id: true, email: true },
  });

  console.log(`\n  Administrador creado.`);
  console.log(`  Correo: ${created.email}`);
  if (password === undefined) {
    console.log(`  Contraseña: ${effectivePassword}`);
    console.log(`  Guárdala ahora: no se vuelve a mostrar y no queda en ningún log.`);
  } else {
    console.log(`  Contraseña: la que pasaste por --password.`);
  }
  console.log('');
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n  Falló el seed: ${message}\n`);
    process.exitCode = 1;
  })
  .finally(() => {
    void prisma.$disconnect();
  });