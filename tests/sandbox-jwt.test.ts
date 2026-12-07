import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errors as joseErrors, jwtVerify } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import { prisma } from '../src/config/prisma';
import { mintSandboxToken } from '../src/modules/sandbox/jwt.service';
import { encryptToken } from '../src/utils/crypto';
import { resetDb } from './helpers/db';
import { seedTenantFixture, type TenantFixture } from './helpers/fixtures';

const ENCRYPTION_KEY = Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64');
const WS_SECRET = 'sandbox-ws-secret-para-jwt-hs256-test-32-chars!!';
const ATTACH_SECRET = 'sandbox-attach-secret-para-jwt-hs256-test-32ch!!';

const SCRIPT_PATH = join(process.cwd(), 'scripts', 'set-sandbox-secret.ts');

let fixture: TenantFixture;
let tempDir: string;

beforeAll(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'cardinal-sandbox-jwt-'));
});

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await resetDb();
  fixture = await seedTenantFixture({ includeAliceSubAgent: false });
});

describe('sandbox JWT: mintSandboxToken', () => {
  it('mint ws emite un JWT HS256 verificable con el secreto original, iss/aud/sub correctos y exp≈now+TTL', async () => {
    await prisma.container.update({
      where: { id: fixture.alice.containerId },
      data: { wsSecretCiphertext: encryptToken(WS_SECRET, ENCRYPTION_KEY) },
    });

    const before = Math.floor(Date.now() / 1000);
    const token = await mintSandboxToken(fixture.alice.containerId, 'ws', ENCRYPTION_KEY);
    const after = Math.floor(Date.now() / 1000);

    const { payload, protectedHeader } = await jwtVerify(
      token,
      new TextEncoder().encode(WS_SECRET),
      {
        algorithms: ['HS256'],
        issuer: env.SANDBOX_JWT_ISSUER,
        audience: 'appserver',
        subject: fixture.alice.containerId,
      },
    );

    expect(protectedHeader).toMatchObject({ alg: 'HS256', typ: 'JWT' });
    expect(payload.iss).toBe(env.SANDBOX_JWT_ISSUER);
    expect(payload.aud).toBe('appserver');
    expect(payload.sub).toBe(fixture.alice.containerId);
    expect(typeof payload.jti).toBe('string');
    expect(payload.jti!.length).toBeGreaterThan(0);
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect(payload.iat).toBeLessThanOrEqual(after);
    expect(payload.exp).toBe(payload.iat! + env.SANDBOX_JWT_TTL_SECONDS);
  });

  it('mint attach emite un JWT HS256 con aud "attach"', async () => {
    await prisma.container.update({
      where: { id: fixture.alice.containerId },
      data: { attachSecretCiphertext: encryptToken(ATTACH_SECRET, ENCRYPTION_KEY) },
    });

    const before = Math.floor(Date.now() / 1000);
    const token = await mintSandboxToken(fixture.alice.containerId, 'attach', ENCRYPTION_KEY);
    const after = Math.floor(Date.now() / 1000);

    const { payload } = await jwtVerify(token, new TextEncoder().encode(ATTACH_SECRET), {
      algorithms: ['HS256'],
      issuer: env.SANDBOX_JWT_ISSUER,
      audience: 'attach',
      subject: fixture.alice.containerId,
    });

    expect(payload.iss).toBe(env.SANDBOX_JWT_ISSUER);
    expect(payload.aud).toBe('attach');
    expect(payload.sub).toBe(fixture.alice.containerId);
    expect(payload.iat).toBeGreaterThanOrEqual(before);
    expect(payload.iat).toBeLessThanOrEqual(after);
    expect(payload.exp).toBe(payload.iat! + env.ATTACH_JWT_TTL_SECONDS);
  });

  it('un token ws NO verifica con aud "attach" y un token attach NO verifica con aud "appserver"', async () => {
    // Incluso compartiendo el mismo secreto, la audiencia impide cruzar servicios.
    const sharedSecret = 'mismo-secreto-para-probar-aislamiento-audiencia-32!';
    const encrypted = encryptToken(sharedSecret, ENCRYPTION_KEY);
    await prisma.container.update({
      where: { id: fixture.alice.containerId },
      data: {
        wsSecretCiphertext: encrypted,
        attachSecretCiphertext: encrypted,
      },
    });

    const keyBytes = new TextEncoder().encode(sharedSecret);
    const wsToken = await mintSandboxToken(fixture.alice.containerId, 'ws', ENCRYPTION_KEY);
    const attachToken = await mintSandboxToken(fixture.alice.containerId, 'attach', ENCRYPTION_KEY);

    await expect(
      jwtVerify(wsToken, keyBytes, {
        algorithms: ['HS256'],
        issuer: env.SANDBOX_JWT_ISSUER,
        audience: 'attach',
      }),
    ).rejects.toThrow(joseErrors.JWTClaimValidationFailed);

    await expect(
      jwtVerify(attachToken, keyBytes, {
        algorithms: ['HS256'],
        issuer: env.SANDBOX_JWT_ISSUER,
        audience: 'appserver',
      }),
    ).rejects.toThrow(joseErrors.JWTClaimValidationFailed);
  });

  it('un token emitido con TTL negativo falla la verificación por expiración', async () => {
    await prisma.container.update({
      where: { id: fixture.alice.containerId },
      data: { wsSecretCiphertext: encryptToken(WS_SECRET, ENCRYPTION_KEY) },
    });

    const expiredToken = await mintSandboxToken(
      fixture.alice.containerId,
      'ws',
      ENCRYPTION_KEY,
      { ttlSeconds: -10 },
    );

    await expect(
      jwtVerify(expiredToken, new TextEncoder().encode(WS_SECRET), {
        algorithms: ['HS256'],
        issuer: env.SANDBOX_JWT_ISSUER,
        audience: 'appserver',
      }),
    ).rejects.toThrow(joseErrors.JWTExpired);
  });
});

describe('CLI: scripts/set-sandbox-secret.ts', () => {
  function runSetSecret(args: string[]): { status: number; stdout: string; stderr: string } {
    try {
      const stdout = execFileSync(
        process.execPath,
        ['--import', 'tsx', SCRIPT_PATH, ...args],
        {
          env: {
            ...process.env,
            DATABASE_URL: process.env.TEST_DATABASE_URL!,
          },
          stdio: 'pipe',
          encoding: 'utf8',
        },
      );
      return { status: 0, stdout, stderr: '' };
    } catch (error) {
      const failure = error as { status?: number; stdout?: string; stderr?: string };
      return {
        status: failure.status ?? 1,
        stdout: failure.stdout ?? '',
        stderr: failure.stderr ?? '',
      };
    }
  }

  it('guarda los secretos ws y attach cifrados (idempotente, sin imprimir el secreto) y mintSandboxToken los usa', async () => {
    const wsSecret = 'secreto-ws-generado-en-la-maquina-del-sandbox-001';
    const attachSecret = 'secreto-attach-generado-en-la-maquina-del-sandbox';
    const wsFile = join(tempDir, 'ws.secret');
    const attachFile = join(tempDir, 'attach.secret');
    writeFileSync(wsFile, `${wsSecret}\n`, 'utf8');
    writeFileSync(attachFile, `${attachSecret}\n`, 'utf8');

    const expectedWsHash = createHash('sha256').update(wsSecret, 'utf8').digest('hex').slice(0, 16);
    const expectedAttachHash = createHash('sha256')
      .update(attachSecret, 'utf8')
      .digest('hex')
      .slice(0, 16);

    // Primera ejecución para ws
    const firstWs = runSetSecret([
      fixture.alice.containerId,
      '--kind=ws',
      `--file=${wsFile}`,
    ]);
    expect(firstWs.status, firstWs.stderr).toBe(0);
    expect(firstWs.stdout).toContain(expectedWsHash);
    expect(firstWs.stdout, 'nunca debe imprimir el secreto').not.toContain(wsSecret);
    expect(firstWs.stdout, 'nunca debe imprimir la clave de cifrado').not.toContain(
      env.TOKEN_ENCRYPTION_KEY,
    );

    // Segunda ejecución para ws (idempotente)
    const secondWs = runSetSecret([
      fixture.alice.containerId,
      '--kind=ws',
      `--file=${wsFile}`,
    ]);
    expect(secondWs.status, secondWs.stderr).toBe(0);
    expect(secondWs.stdout).toContain(expectedWsHash);
    expect(secondWs.stdout).not.toContain(wsSecret);

    // Ejecución para attach
    const attachRun = runSetSecret([
      fixture.alice.containerId,
      '--kind=attach',
      `--file=${attachFile}`,
    ]);
    expect(attachRun.status, attachRun.stderr).toBe(0);
    expect(attachRun.stdout).toContain(expectedAttachHash);
    expect(attachRun.stdout).not.toContain(attachSecret);

    // Ida y vuelta: mintSandboxToken usa los secretos guardados por el script
    const wsJwt = await mintSandboxToken(fixture.alice.containerId, 'ws', ENCRYPTION_KEY);
    const wsVerified = await jwtVerify(wsJwt, new TextEncoder().encode(wsSecret), {
      algorithms: ['HS256'],
      issuer: env.SANDBOX_JWT_ISSUER,
      audience: 'appserver',
      subject: fixture.alice.containerId,
    });
    expect(wsVerified.payload.aud).toBe('appserver');

    const attachJwt = await mintSandboxToken(fixture.alice.containerId, 'attach', ENCRYPTION_KEY);
    const attachVerified = await jwtVerify(attachJwt, new TextEncoder().encode(attachSecret), {
      algorithms: ['HS256'],
      issuer: env.SANDBOX_JWT_ISSUER,
      audience: 'attach',
      subject: fixture.alice.containerId,
    });
    expect(attachVerified.payload.aud).toBe('attach');
  });

  it('rechaza un secreto menor a 32 caracteres sin imprimirlo', () => {
    const shortSecret = 'demasiado-corto-123';
    const shortFile = join(tempDir, 'short.secret');
    writeFileSync(shortFile, shortSecret, 'utf8');

    const result = runSetSecret([
      fixture.alice.containerId,
      '--kind=ws',
      `--file=${shortFile}`,
    ]);

    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('32');
    expect(result.stdout).not.toContain(shortSecret);
    expect(result.stderr).not.toContain(shortSecret);
  });
});
