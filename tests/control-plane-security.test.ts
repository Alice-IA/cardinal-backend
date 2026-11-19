import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildControlPlaneApp } from '../src/control-plane/app';
import { prisma } from '../src/config/prisma';
import { consumeTicket } from '../src/modules/tickets/ticket.service';
import { resetDb } from './helpers/db';
import { seedTenantFixture, type TenantFixture } from './helpers/fixtures';
import { makeTicketDeps } from './helpers/ticket-deps';
import { signAccessToken } from './helpers/tokens';

const ticketDeps = makeTicketDeps();
const app = buildControlPlaneApp({ ticketDeps });
let fixture: TenantFixture;
let aliceToken: string;

beforeAll(async () => {
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  await resetDb();
  fixture = await seedTenantFixture({ includeAliceSubAgent: false });
  aliceToken = await signAccessToken(fixture.alice.id);
});

const FORBIDDEN_KEYS = [
  'internalHost',
  'containerPort',
  'wsSecretPath',
  'nodeId',
  'id',
] as const;

function findForbiddenKeys(value: unknown, path = 'body'): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => findForbiddenKeys(item, `${path}[${index}]`));
  }
  if (typeof value !== 'object' || value === null) return [];

  const found: string[] = [];
  for (const [key, child] of Object.entries(value)) {
    if ((FORBIDDEN_KEYS as readonly string[]).includes(key)) {
      found.push(`${path}.${key}`);
    }
    found.push(...findForbiddenKeys(child, `${path}.${key}`));
  }
  return found;
}

describe('control plane security', () => {
  it('GET /api/sandbox con contenedor running no contiene internalHost, containerPort, wsSecretPath, nodeId ni id en escaneo recursivo', async () => {
    await prisma.container.update({
      where: { id: fixture.alice.containerId },
      data: { status: 'running' },
    });

    const response = await app.inject({
      method: 'GET',
      url: '/api/sandbox',
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.status).toBe('running');
    expect(findForbiddenKeys(body)).toEqual([]);
  });

  it('POST /api/agents/:id/ws-ticket para el agente propio se puede canjear una vez con consumeTicket y la segunda da TICKET_ALREADY_USED', async () => {
    const response = await app.inject({
      method: 'POST',
      url: `/api/agents/${fixture.alice.primaryAgentId}/ws-ticket`,
      headers: { authorization: `Bearer ${aliceToken}` },
    });

    expect(response.statusCode).toBe(200);
    const { ticket } = response.json() as { ticket: string };
    expect(ticket).toBeDefined();

    // Primer canje: exitoso
    const consumed = await consumeTicket(ticket, ticketDeps);
    expect(consumed.userId).toBe(fixture.alice.id);
    expect(consumed.agentId).toBe(fixture.alice.primaryAgentId);

    // Segundo canje: debe fallar con TICKET_ALREADY_USED
    await expect(consumeTicket(ticket, ticketDeps)).rejects.toThrow(
      expect.objectContaining({
        code: 'TICKET_ALREADY_USED',
        statusCode: 409,
      }),
    );
  });
});
