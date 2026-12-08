import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Writable } from 'node:stream';
import { jwtVerify } from 'jose';
import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env';
import { prisma } from '../src/config/prisma';
import { buildControlPlaneApp } from '../src/control-plane/app';
import { resolvePrimaryRoute } from '../src/modules/agents/ownership.service';
import {
  createLiteLlmClient,
  deriveLiteLlmAdminBaseUrl,
  resolveLiteLlmAdminBaseUrl,
  LiteLlmError,
  type CreateSandboxKeyInput,
  type CreatedSandboxKey,
  type LiteLlmClient,
} from '../src/modules/billing/litellm.service';
import type { AgentFactory, CreateAgentInput } from '../src/modules/provision/agent-factory';
import type {
  ManagerJobStatus,
  ManagerProvisionRequest,
  SandboxManagerClient,
} from '../src/modules/provision/manager-client';
import {
  enqueueVpsProvision,
  onManagerCallback,
  type ProvisionDeps,
} from '../src/modules/provision/provision.service';
import { decryptToken } from '../src/utils/crypto';
import { resetDb } from './helpers/db';
import { makeTicketDeps } from './helpers/ticket-deps';
import { signAccessToken } from './helpers/tokens';

const ENCRYPTION_KEY = Buffer.from(env.TOKEN_ENCRYPTION_KEY, 'base64');
const SYSTEM_PROMPT = 'Persona de prueba para aprovisionamiento VPS.';
const FAKE_MODEL_KEY = 'sk-litellm-virtual-key-super-secret-001';
const FAKE_KEY_ID = 'litellm-key-id-abc123';

interface FakeManager extends SandboxManagerClient {
  provisionCalls: ManagerProvisionRequest[];
}

function makeFakeManager(provisionStatus = 202): FakeManager {
  const provisionCalls: ManagerProvisionRequest[] = [];
  return {
    provisionCalls,
    provision: vi.fn(async (input: ManagerProvisionRequest) => {
      provisionCalls.push(input);
      return { status: provisionStatus };
    }),
    get: vi.fn(async (jobId: string): Promise<ManagerJobStatus> => ({
      jobId,
      status: 'unknown',
    })),
    listOrphans: vi.fn(async () => []),
  };
}

interface FakeFactory extends AgentFactory {
  calls: CreateAgentInput[];
}

function makeFakeFactory(): FakeFactory {
  const calls: CreateAgentInput[] = [];
  return {
    calls,
    create: vi.fn(async (input: CreateAgentInput) => {
      calls.push(input);
      return { agentId: `agent-vps-${calls.length}` };
    }),
  };
}

interface FakeLiteLlm extends LiteLlmClient {
  createCalls: CreateSandboxKeyInput[];
}

function makeFakeLiteLlm(
  options: { failWith?: Error; key?: string; keyId?: string } = {},
): FakeLiteLlm {
  const createCalls: CreateSandboxKeyInput[] = [];
  return {
    createCalls,
    createSandboxKey: vi.fn(async (input: CreateSandboxKeyInput): Promise<CreatedSandboxKey> => {
      createCalls.push(input);
      if (options.failWith) {
        throw options.failWith;
      }
      return {
        key: options.key ?? FAKE_MODEL_KEY,
        keyId: options.keyId ?? FAKE_KEY_ID,
      };
    }),
    deleteSandboxKey: vi.fn(async () => {}),
    getKeySpend: vi.fn(async (keyId: string) => ({
      keyId,
      spendUsd: 0,
      maxBudgetUsd: 5,
      totalTokens: 0,
    })),
  };
}

function makeDeps(overrides: Partial<ProvisionDeps> = {}): ProvisionDeps {
  return {
    prisma,
    manager: makeFakeManager(),
    agentFactory: makeFakeFactory(),
    encryptionKey: ENCRYPTION_KEY,
    logger: pino({ level: 'silent' }),
    systemPrompt: SYSTEM_PROMPT,
    litellm: makeFakeLiteLlm(),
    vpsDefaults: {
      modelBaseUrl: 'http://litellm.internal:4000/v1',
      productId: 'V153',
      region: 'EU',
    },
    ...overrides,
  };
}

async function createUser(options: { activeSubscription?: boolean; subStatus?: string; expired?: boolean } = {}) {
  const user = await prisma.user.create({
    data: {
      email: `vps-${randomUUID()}@example.com`,
      passwordHash: 'test-only-not-a-real-hash',
      emailVerifiedAt: new Date(),
    },
    select: { id: true, email: true },
  });

  if (options.activeSubscription || options.subStatus) {
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    const periodStart = new Date(now - (options.expired ? 40 : 1) * dayMs);
    const periodEnd = new Date(now + (options.expired ? -5 : 29) * dayMs);

    await prisma.subscription.create({
      data: {
        userId: user.id,
        status: options.subStatus ?? 'active',
        source: 'manual',
        periodStart,
        periodEnd,
      },
    });
  }

  const token = await signAccessToken(user.id);
  return { userId: user.id, token };
}

describe('POST /api/sandbox y aprovisionamiento VPS (Contabo)', () => {
  beforeEach(async () => {
    await resetDb();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. sin token responde 401', async () => {
    const app = buildControlPlaneApp({
      ticketDeps: makeTicketDeps(),
      provisionDeps: makeDeps(),
    });
    await app.ready();

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
      });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({
        error: { code: 'TOKEN_INVALID' },
      });
    } finally {
      await app.close();
    }
  });

  it('2. sin suscripción activa responde 402 SUBSCRIPTION_REQUIRED (no 403) y NO crea contenedor', async () => {
    const { userId, token } = await createUser({ activeSubscription: false });
    const manager = makeFakeManager();
    const litellm = makeFakeLiteLlm();
    const app = buildControlPlaneApp({
      ticketDeps: makeTicketDeps(),
      provisionDeps: makeDeps({ manager, litellm }),
    });
    await app.ready();

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
      });

      expect(response.statusCode).toBe(402);
      const body = response.json() as { error: { code: string; message: string } };
      expect(body.error.code).toBe('SUBSCRIPTION_REQUIRED');
      expect(body.error.message.length).toBeGreaterThan(0);

      const count = await prisma.container.count({ where: { userId } });
      expect(count).toBe(0);
      expect(manager.provision).not.toHaveBeenCalled();
      expect(litellm.createSandboxKey).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('2b. con suscripción vencida o cancelada también responde 402 SUBSCRIPTION_REQUIRED', async () => {
    const expired = await createUser({ subStatus: 'active', expired: true });
    const canceled = await createUser({ subStatus: 'canceled' });
    const app = buildControlPlaneApp({
      ticketDeps: makeTicketDeps(),
      provisionDeps: makeDeps(),
    });
    await app.ready();

    try {
      const resExpired = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${expired.token}` },
        payload: {},
      });
      expect(resExpired.statusCode).toBe(402);
      expect(resExpired.json()).toMatchObject({
        error: { code: 'SUBSCRIPTION_REQUIRED' },
      });

      const resCanceled = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${canceled.token}` },
        payload: {},
      });
      expect(resCanceled.statusCode).toBe(402);
      expect(resCanceled.json()).toMatchObject({
        error: { code: 'SUBSCRIPTION_REQUIRED' },
      });
    } finally {
      await app.close();
    }
  });

  it('3. con suscripción y sin contenedor → 202, contenedor provisioning, provider contabo, nodeId null, ambos ciphertext NO nulos', async () => {
    const { userId, token } = await createUser({ activeSubscription: true });
    const manager = makeFakeManager();
    const litellm = makeFakeLiteLlm();
    const app = buildControlPlaneApp({
      ticketDeps: makeTicketDeps(),
      provisionDeps: makeDeps({ manager, litellm }),
    });
    await app.ready();

    try {
      const response = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });

      expect(response.statusCode).toBe(202);
      const body = response.json() as { status: string; jobId: string };
      expect(body.status).toBe('creating');
      expect(body.jobId).toBeTruthy();

      await vi.waitFor(() => expect(manager.provision).toHaveBeenCalledTimes(1), {
        timeout: 5_000,
      });

      const row = await prisma.container.findUnique({
        where: { jobId: body.jobId },
        select: {
          id: true,
          userId: true,
          status: true,
          provider: true,
          nodeId: true,
          transport: true,
          wsSecretCiphertext: true,
          attachSecretCiphertext: true,
          litellmKeyId: true,
          litellmKeyCiphertext: true,
        },
      });

      expect(row).not.toBeNull();
      expect(row!.userId).toBe(userId);
      expect(row!.status).toBe('provisioning');
      expect(row!.provider).toBe('contabo');
      expect(row!.nodeId).toBeNull();
      expect(row!.transport).toBe('ws');
      expect(row!.wsSecretCiphertext).toBeTruthy();
      expect(row!.attachSecretCiphertext).toBeTruthy();
      expect(row!.litellmKeyId).toBe(FAKE_KEY_ID);
      expect(row!.litellmKeyCiphertext).toBeTruthy();

      const wsSecret = decryptToken(row!.wsSecretCiphertext!, ENCRYPTION_KEY);
      const attachSecret = decryptToken(row!.attachSecretCiphertext!, ENCRYPTION_KEY);
      const modelKey = decryptToken(row!.litellmKeyCiphertext!, ENCRYPTION_KEY);
      expect(wsSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(attachSecret).toMatch(/^[0-9a-f]{64}$/);
      expect(wsSecret).not.toBe(attachSecret);
      expect(modelKey).toBe(FAKE_MODEL_KEY);
    } finally {
      await app.close();
    }
  });

  it('4. segunda llamada con contenedor en provisioning → 200 con estado actual y UNA sola llamada al manager', async () => {
    const { userId, token } = await createUser({ activeSubscription: true });
    const manager = makeFakeManager();
    const litellm = makeFakeLiteLlm();
    const app = buildControlPlaneApp({
      ticketDeps: makeTicketDeps(),
      provisionDeps: makeDeps({ manager, litellm }),
    });
    await app.ready();

    try {
      const first = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(first.statusCode).toBe(202);
      const firstBody = first.json() as { status: string; jobId: string };

      const second = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual({
        status: 'provisioning',
        jobId: firstBody.jobId,
        node: null,
        lastSeenAt: null,
      });

      await vi.waitFor(() => expect(manager.provision).toHaveBeenCalledTimes(1), {
        timeout: 5_000,
      });

      // Un tercer intento tampoco duplica ni crea otro contenedor.
      const third = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
        payload: {},
      });
      expect(third.statusCode).toBe(200);
      expect(manager.provision).toHaveBeenCalledTimes(1);
      expect(litellm.createSandboxKey).toHaveBeenCalledTimes(1);
      expect(await prisma.container.count({ where: { userId } })).toBe(1);
    } finally {
      await app.close();
    }
  });

  it('5. el manager recibe wsSecret, attachSecret y modelKey no vacíos más modelBaseUrl, productId y region', async () => {
    const { userId } = await createUser({ activeSubscription: true });
    const manager = makeFakeManager();
    const litellm = makeFakeLiteLlm();
    const deps = makeDeps({
      manager,
      litellm,
      vpsDefaults: {
        modelBaseUrl: 'https://models.alice.internal/v1',
        productId: 'V153',
        region: 'EU',
        imageId: 'img-alice-ubuntu-24',
      },
    });

    const { jobId } = await enqueueVpsProvision(userId, deps);

    await vi.waitFor(() => expect(manager.provision).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });

    const call = manager.provisionCalls[0]!;
    expect(call.jobId).toBe(jobId);
    expect(call.userId).toBe(userId);
    expect(call.wsSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(call.attachSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(call.wsSecret).not.toBe(call.attachSecret);
    expect(call.modelKey).toBe(FAKE_MODEL_KEY);
    expect(call.modelBaseUrl).toBe('https://models.alice.internal/v1');
    expect(call.productId).toBe('V153');
    expect(call.region).toBe('EU');
    expect(call.imageId).toBe('img-alice-ubuntu-24');

    const row = await prisma.container.findUnique({
      where: { jobId },
      select: { wsSecretCiphertext: true, attachSecretCiphertext: true, litellmKeyCiphertext: true },
    });
    expect(decryptToken(row!.wsSecretCiphertext!, ENCRYPTION_KEY)).toBe(call.wsSecret);
    expect(decryptToken(row!.attachSecretCiphertext!, ENCRYPTION_KEY)).toBe(call.attachSecret);
    expect(decryptToken(row!.litellmKeyCiphertext!, ENCRYPTION_KEY)).toBe(call.modelKey);
  });

  it('6. si LiteLLM falla → job marcado fallido con MODEL_KEY_FAILED y el manager NO fue llamado', async () => {
    const { userId } = await createUser({ activeSubscription: true });
    const manager = makeFakeManager();
    const litellm = makeFakeLiteLlm({
      failWith: new LiteLlmError('LiteLLM respondió 502: bad gateway', 502),
    });
    const deps = makeDeps({ manager, litellm });

    const { jobId } = await enqueueVpsProvision(userId, deps);

    await vi.waitFor(
      async () => {
        const row = await prisma.container.findUnique({
          where: { jobId },
          select: { status: true, provisionErrorCode: true, provisionError: true, errorMessage: true },
        });
        expect(row?.status).toBe('error');
        expect(row?.provisionErrorCode).toBe('MODEL_KEY_FAILED');
        expect(row?.provisionError).toContain('502');
        expect(row?.errorMessage).toBeTruthy();
      },
      { timeout: 5_000 },
    );

    expect(manager.provision).not.toHaveBeenCalled();
  });

  it('7. callback ok:true con host → crea la fila nodes, enlaza el contenedor, guarda instanceId y resolvePrimaryRoute funciona', async () => {
    const { userId } = await createUser({ activeSubscription: true });
    const manager = makeFakeManager();
    const factory = makeFakeFactory();
    const litellm = makeFakeLiteLlm();
    const deps = makeDeps({ manager, agentFactory: factory, litellm });

    const { jobId } = await enqueueVpsProvision(userId, deps);
    await vi.waitFor(() => expect(manager.provision).toHaveBeenCalledTimes(1), {
      timeout: 5_000,
    });

    const sentWsSecret = manager.provisionCalls[0]!.wsSecret!;

    await onManagerCallback(
      {
        jobId,
        ok: true,
        internalHost: '203.0.113.42',
        port: 4500,
        transport: 'ws',
        instanceId: '100987654',
      },
      deps,
    );

    const row = await prisma.container.findUnique({
      where: { jobId },
      select: {
        id: true,
        status: true,
        nodeId: true,
        internalHost: true,
        containerPort: true,
        instanceId: true,
        node: {
          select: {
            id: true,
            host: true,
            port: true,
            status: true,
            lastSeenAt: true,
          },
        },
      },
    });

    expect(row).not.toBeNull();
    expect(row!.status).toBe('running');
    expect(row!.nodeId).toBe(`vps-${row!.id}`);
    expect(row!.instanceId).toBe('100987654');
    expect(row!.internalHost).toBe('203.0.113.42');
    expect(row!.containerPort).toBe(4500);
    expect(row!.node).not.toBeNull();
    expect(row!.node!.host).toBe('203.0.113.42');
    expect(row!.node!.port).toBe(4500);
    expect(row!.node!.status).toBe('up');
    expect(row!.node!.lastSeenAt).not.toBeNull();

    // El agente primario fue creado con un JWT HS256 verificable con wsSecret.
    expect(factory.calls).toHaveLength(1);
    expect(factory.calls[0]!.baseUrl).toBe('ws://203.0.113.42:4500');
    const verified = await jwtVerify(
      factory.calls[0]!.token,
      new TextEncoder().encode(sentWsSecret),
      {
        algorithms: ['HS256'],
        issuer: env.SANDBOX_JWT_ISSUER,
        audience: 'appserver',
        subject: row!.id,
      },
    );
    expect(verified.payload.sub).toBe(row!.id);

    // resolvePrimaryRoute encuentra la ruta (el gateway ya NO devuelve 503).
    const route = await resolvePrimaryRoute(userId);
    expect(route).toEqual({
      sandboxId: row!.id,
      endpoint: '203.0.113.42',
      port: 4500,
      transport: 'ws',
      host: '203.0.113.42',
      nodeId: `vps-${row!.id}`,
    });
  });

  it('8. la respuesta HTTP y los logs nunca contienen secretos ni la model key', async () => {
    const { token } = await createUser({ activeSubscription: true });
    const manager = makeFakeManager();
    const litellm = makeFakeLiteLlm();
    const logs: string[] = [];
    const logStream = new Writable({
      write(chunk, _encoding, cb) {
        logs.push(String(chunk));
        cb();
      },
    });
    const logger = pino({ level: 'debug' }, logStream);
    const deps = makeDeps({ manager, litellm, logger });
    const app = buildControlPlaneApp({
      ticketDeps: makeTicketDeps(),
      provisionDeps: deps,
      logger,
    });
    await app.ready();

    try {
      const created = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(created.statusCode).toBe(202);

      await vi.waitFor(() => expect(manager.provision).toHaveBeenCalledTimes(1), {
        timeout: 5_000,
      });

      const idempotent = await app.inject({
        method: 'POST',
        url: '/api/sandbox',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(idempotent.statusCode).toBe(200);

      const { wsSecret, attachSecret, modelKey } = manager.provisionCalls[0]!;
      const row = await prisma.container.findUnique({
        where: { jobId: (created.json() as { jobId: string }).jobId },
        select: {
          wsSecretCiphertext: true,
          attachSecretCiphertext: true,
          litellmKeyCiphertext: true,
        },
      });

      const combinedResponses = `${created.body}\n${idempotent.body}`;
      const combinedLogs = logs.join('\n');

      for (const secret of [
        wsSecret!,
        attachSecret!,
        modelKey!,
        row!.wsSecretCiphertext!,
        row!.attachSecretCiphertext!,
        row!.litellmKeyCiphertext!,
      ]) {
        expect(combinedResponses).not.toContain(secret);
        expect(combinedLogs).not.toContain(secret);
      }

      // Tampoco aparecen claves de propiedad de secretos en el JSON.
      expect(Object.keys(created.json() as Record<string, unknown>).sort()).toEqual([
        'jobId',
        'status',
      ]);
    } finally {
      await app.close();
    }
  });
});

describe('deriveLiteLlmAdminBaseUrl', () => {
  it('quita un /v1 final (con o sin barra) y deja intacto el resto', () => {
    expect(deriveLiteLlmAdminBaseUrl('http://litellm:4000/v1')).toBe('http://litellm:4000');
    expect(deriveLiteLlmAdminBaseUrl('http://litellm:4000/v1/')).toBe('http://litellm:4000');
    expect(deriveLiteLlmAdminBaseUrl('http://litellm:4000')).toBe('http://litellm:4000');
    expect(deriveLiteLlmAdminBaseUrl('http://litellm:4000/v1/proxy')).toBe(
      'http://litellm:4000/v1/proxy',
    );
    expect(deriveLiteLlmAdminBaseUrl('https://proxy.example.com/litellm/v1')).toBe(
      'https://proxy.example.com/litellm',
    );
    expect(deriveLiteLlmAdminBaseUrl('http://litellm:4000/v10')).toBe(
      'http://litellm:4000/v10',
    );
  });
});

describe('resolveLiteLlmAdminBaseUrl', () => {
  it('prefiere la URL de administración explícita sobre la derivación', () => {
    // Producción: la pública sólo sirve `/v1/*` por el túnel, así que su raíz
    // no existe; la administración tiene que ir por la red interna.
    expect(
      resolveLiteLlmAdminBaseUrl({
        adminUrl: 'http://litellm:4000',
        baseUrl: 'https://llm.argus-ai.dev/v1',
      }),
    ).toBe('http://litellm:4000');
  });

  it('sin URL explícita deriva la base quitando el /v1 final', () => {
    expect(resolveLiteLlmAdminBaseUrl({ baseUrl: 'http://litellm:4000/v1' })).toBe(
      'http://litellm:4000',
    );
  });

  it('createSandboxKey usa la base de administración y nunca la pública con /v1', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ key: 'sk-virtual-abc', token_id: 'kid-abc' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const client = createLiteLlmClient({
      baseUrl: 'https://llm.argus-ai.dev/v1',
      adminUrl: 'http://litellm:4000',
      masterKey: 'sk-master-test',
      fetchImpl: fetchMock,
    });

    await client.createSandboxKey({ sandboxId: 'sbx-1', userId: 'usr-1' });

    expect(calls[0]!.url).toBe('http://litellm:4000/key/generate');
    expect(calls[0]!.url).not.toContain('argus-ai.dev');
  });
});

describe('cliente de LiteLLM (litellm.service.ts, sin red)', () => {
  const MASTER_KEY = 'sk-master-super-secret-never-log-me';

  it('createSandboxKey envía POST /key/generate en la raíz de administración (sin /v1)', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({ key: 'sk-virtual-123', token_id: 'kid-999' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const client = createLiteLlmClient({
      baseUrl: 'http://litellm.test:4000/v1/',
      masterKey: MASTER_KEY,
      defaultBudgetUsd: 5,
      budgetDuration: '1m',
      fetchImpl: fetchMock,
    });

    const result = await client.createSandboxKey({
      sandboxId: 'sandbox-1',
      userId: 'user-1',
    });

    expect(result).toEqual({ key: 'sk-virtual-123', keyId: 'kid-999' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://litellm.test:4000/key/generate');
    expect(calls[0]!.init?.method).toBe('POST');
    expect((calls[0]!.init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${MASTER_KEY}`,
    );
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      key_alias: 'sandbox-1',
      max_budget: 5,
      budget_duration: '1m',
      metadata: { userId: 'user-1', sandboxId: 'sandbox-1' },
    });
  });

  it('deleteSandboxKey envía POST /key/delete en la raíz (sin /v1) con keys:[keyId]', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(JSON.stringify({ deleted_keys: ['kid-999'] }), { status: 200 });
    };

    const client = createLiteLlmClient({
      baseUrl: 'http://litellm.test:4000/v1',
      masterKey: MASTER_KEY,
      fetchImpl: fetchMock,
    });

    await client.deleteSandboxKey('kid-999');

    expect(calls[0]!.url).toBe('http://litellm.test:4000/key/delete');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({ keys: ['kid-999'] });
  });

  it('getKeySpend consulta GET /key/info en la raíz (sin /v1) y devuelve gasto y tokens', async () => {
    const fetchMock: typeof fetch = async (input) => {
      expect(String(input)).toBe('http://litellm.test:4000/key/info?key=kid-999');
      return new Response(
        JSON.stringify({
          key: 'kid-999',
          info: { spend: 1.42, max_budget: 5, total_tokens: 18420 },
        }),
        { status: 200 },
      );
    };

    const client = createLiteLlmClient({
      baseUrl: 'http://litellm.test:4000/v1',
      masterKey: MASTER_KEY,
      fetchImpl: fetchMock,
    });

    const spend = await client.getKeySpend('kid-999');
    expect(spend).toEqual({
      keyId: 'kid-999',
      spendUsd: 1.42,
      maxBudgetUsd: 5,
      totalTokens: 18420,
    });
  });

  it('regresión: contra un servidor LiteLLM simulado que devuelve 404 en /v1/key/*, createSandboxKey pega a /key/generate y el sandbox sigue recibiendo modelBaseUrl con /v1', async () => {
    const receivedPaths: string[] = [];
    const server = createServer((req, res) => {
      receivedPaths.push(req.url ?? '');
      if (req.method === 'POST' && req.url === '/key/generate') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ key: 'sk-litellm-root-ok', token_id: 'kid-root-ok' }));
        return;
      }
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ detail: 'Not Found' }));
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrlWithV1 = `http://127.0.0.1:${port}/v1`;

    try {
      const client = createLiteLlmClient({
        baseUrl: baseUrlWithV1,
        masterKey: MASTER_KEY,
      });

      const created = await client.createSandboxKey({
        sandboxId: 'sb-regression',
        userId: 'user-regression',
      });
      expect(created).toEqual({ key: 'sk-litellm-root-ok', keyId: 'kid-root-ok' });
      expect(receivedPaths).toEqual(['/key/generate']);
      expect(receivedPaths).not.toContain('/v1/key/generate');

      // También verificamos el flujo completo de provisión: el manager recibe modelBaseUrl con /v1.
      await resetDb();
      const { userId } = await createUser({ activeSubscription: true });
      const manager = makeFakeManager();
      const deps = makeDeps({
        manager,
        litellm: client,
        vpsDefaults: {
          modelBaseUrl: baseUrlWithV1,
          productId: 'V153',
          region: 'EU',
        },
      });

      await enqueueVpsProvision(userId, deps);
      await vi.waitFor(() => expect(manager.provision).toHaveBeenCalledTimes(1), {
        timeout: 5_000,
      });

      expect(manager.provisionCalls[0]!.modelKey).toBe('sk-litellm-root-ok');
      expect(manager.provisionCalls[0]!.modelBaseUrl).toBe(baseUrlWithV1);
      expect(receivedPaths).toEqual(['/key/generate', '/key/generate']);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }
  });

  it('en error HTTP solo expone código y mensaje del proveedor y redacta la master key', async () => {
    const fetchMock: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: { message: `Invalid master key ${MASTER_KEY} in Authorization` },
        }),
        { status: 401 },
      );

    const client = createLiteLlmClient({
      baseUrl: 'http://litellm.test:4000/v1',
      masterKey: MASTER_KEY,
      fetchImpl: fetchMock,
    });

    let caught: unknown;
    try {
      await client.createSandboxKey({ sandboxId: 'sb-1', userId: 'u-1' });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(LiteLlmError);
    const err = caught as LiteLlmError;
    expect(err.httpStatus).toBe(401);
    expect(err.message).toContain('401');
    expect(err.message).not.toContain(MASTER_KEY);
  });
});
