import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignJWT } from 'jose';
import { buildControlPlaneApp } from '../src/control-plane/app';
import { resetDb } from './helpers/db';
import { seedTenantFixture, type TenantFixture } from './helpers/fixtures';
import { makeTicketDeps } from './helpers/ticket-deps';
import { signAccessToken } from './helpers/tokens';

const app = buildControlPlaneApp({ ticketDeps: makeTicketDeps() });
let fixture: TenantFixture;

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDb();
  fixture = await seedTenantFixture({ includeAliceSubAgent: false });
});

describe('control plane auth: validación de tokens', () => {
  it('GET /api/agents con token expirado responde 401 TOKEN_EXPIRED', async () => {
    const expiredToken = await signAccessToken(fixture.alice.id, { expiresInSeconds: -60 });
    const response = await app.inject({
      method: 'GET',
      url: '/api/agents',
      headers: { authorization: `Bearer ${expiredToken}` },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      error: { code: 'TOKEN_EXPIRED' },
    });
  });

  it('GET /api/agents con token firmado con otro secreto responde 401 TOKEN_INVALID', async () => {
    const otherSecret = new TextEncoder().encode('other_secret_at_least_32_characters_long');
    const fakeToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(fixture.alice.id)
      .setExpirationTime('15m')
      .sign(otherSecret);

    const response = await app.inject({
      method: 'GET',
      url: '/api/agents',
      headers: { authorization: `Bearer ${fakeToken}` },
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      error: { code: 'TOKEN_INVALID' },
    });
  });

  it('GET /api/agents?access_token=<jwt> (token en query) responde 401 (no se acepta)', async () => {
    const validToken = await signAccessToken(fixture.alice.id);
    const response = await app.inject({
      method: 'GET',
      url: `/api/agents?access_token=${validToken}`,
    });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({
      error: { code: 'TOKEN_INVALID' },
    });
  });
});
