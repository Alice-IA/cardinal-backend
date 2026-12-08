import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';
import { env } from '../../config/env';
import { decryptToken, encryptToken } from '../../utils/crypto';
import { nodeUnavailable, notFound, tokenInvalid } from '../../utils/errors';
import {
  createLiteLlmClient,
  type LiteLlmClient,
} from '../billing/litellm.service';
import { mintSandboxToken } from '../sandbox/jwt.service';
import { normalizeProvisionError, type AgentFactory } from './agent-factory';
import type {
  ManagerCallback,
  ManagerJobStatus,
  ManagerProvisionRequest,
  OrphanContainer,
  SandboxManagerClient,
} from './manager-client';

/**
 * Orquestación del aprovisionamiento en el BACKEND (fuente de verdad).
 *
 * Flujo:
 *   enqueueProvision  → INSERT provisioning + setImmediate(runProvision)
 *   runProvision      → POST al manager (202) y espera el callback
 *   onManagerCallback → escribe conexión + crea el agente (3 intentos)
 *   reconcileOnStartup→ recupera filas tras un reinicio del backend/manager
 *
 * Dos contadores SEPARADOS (corrección 1):
 *   - provision_attempts: fallos del MANAGER (runProvision).
 *   - agent_creation_attempts: intentos de createAgent (onManagerCallback).
 * Así tres fallos del agente no parecen tres fallos del manager y no se borra
 * un contenedor sano.
 *
 * Cola: `setImmediate` + `Map` de locks en memoria. Suficiente para UN proceso;
 * con réplicas hay que mover la cola y los locks a Redis (ver README).
 */

export interface VpsProvisionDefaults {
  modelBaseUrl?: string;
  productId?: string;
  region?: string;
  imageId?: string;
}

export interface ProvisionDeps {
  prisma: PrismaClient;
  manager: SandboxManagerClient;
  agentFactory: AgentFactory;
  encryptionKey: Buffer;
  logger: Logger;
  systemPrompt: string;
  now?: () => Date;
  /** Cliente de LiteLLM para virtual keys en el camino VPS (Contabo). */
  litellm?: LiteLlmClient;
  /** Defaults de modelo y Contabo para el camino VPS. */
  vpsDefaults?: VpsProvisionDefaults;
}

export interface ReconcileReport {
  recovered: number;
  failed: number;
  orphaned: number;
}

/** Filas a recuperar al arrancar (el manager perdió su Map en memoria). */
export const RECONCILABLE_STATUSES = ['provisioning', 'agent_failed'] as const;

/** Estados que bloquean crear un segundo sandbox para el mismo usuario (idempotencia). */
export const ACTIVE_SANDBOX_STATUSES = [
  'provisioning',
  'provisioned',
  'agent_failed',
  'running',
] as const;

const DEFAULT_VPS_PORT = 4500;

const MAX_MANAGER_ATTEMPTS = 3;
const MAX_AGENT_ATTEMPTS = 3;
/** Backoff en memoria: 1 s, 4 s, 16 s. */
const BACKOFF_MS = [1_000, 4_000, 16_000] as const;

/** Lock en memoria por jobId: evita doble ejecución dentro del proceso. */
const inFlight = new Map<string, Promise<void>>();

/**
 * SHA-256 del STRING que viaja en `Authorization: Bearer <token>`.
 *
 * Letta hashea `utf8(tokenString)`. NO es el hash de los 32 bytes crudos: el
 * token en BD es el mismo string de 43 chars (base64url de 32 bytes).
 */
function sha256HexOfToken(tokenString: string): string {
  return createHash('sha256').update(tokenString, 'utf8').digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeCode(code: string | undefined): string | undefined {
  return typeof code === 'string' && /^[A-Z0-9_]{1,80}$/.test(code) ? code : undefined;
}

function logProvisionError(
  deps: ProvisionDeps,
  context: Record<string, unknown>,
  error: unknown,
  message: string,
): void {
  const normalized = normalizeProvisionError(error);
  deps.logger.error({ ...context, ...normalized }, message);
}

/**
 * Paso 1 del registro: inserta la fila y encola el trabajo. NO espera al
 * manager, por eso puede responder en <100 ms.
 */
export async function enqueueProvision(
  userId: string,
  deps: ProvisionDeps,
): Promise<{ jobId: string }> {
  const jobId = randomUUID();

  // El token es el STRING de 43 chars (base64url de 32 bytes) que viaja en
  // `Authorization: Bearer`; el hash es `sha256(utf8(tokenString))`, NO el de
  // los bytes crudos. Se cifra exactamente ese string.
  const tokenString = randomBytes(32).toString('base64url');
  const tokenSha256 = sha256HexOfToken(tokenString);
  void tokenSha256; // runProvision lo recalcula desde el ciphertext

  const node = await deps.prisma.node.findFirst({
    where: { status: 'up' },
    orderBy: { id: 'asc' },
  });
  if (!node) throw nodeUnavailable();

  await deps.prisma.container.create({
    data: {
      id: randomUUID(), // sandboxId público (containers.id)
      userId,
      jobId,
      status: 'provisioning',
      nodeId: node.id,
      tokenCiphertext: encryptToken(tokenString, deps.encryptionKey),
      provider: 'docker',
      transport: 'ws',
    },
  });

  setImmediate(() => {
    void runProvision(jobId, deps).catch((error: unknown) => {
      logProvisionError(deps, { jobId }, error, 'fallo no controlado en runProvision');
    });
  });

  return { jobId };
}

function generateDistinctHs256Secrets(): { wsSecret: string; attachSecret: string } {
  const wsSecret = randomBytes(32).toString('hex');
  let attachSecret = randomBytes(32).toString('hex');
  while (attachSecret === wsSecret) {
    attachSecret = randomBytes(32).toString('hex');
  }
  return { wsSecret, attachSecret };
}

type DbClient = PrismaClient | Prisma.TransactionClient;

async function insertVpsContainerRow(
  db: DbClient,
  userId: string,
  deps: ProvisionDeps,
): Promise<{ jobId: string; sandboxId: string }> {
  const jobId = randomUUID();
  const sandboxId = randomUUID();
  const { wsSecret, attachSecret } = generateDistinctHs256Secrets();

  await db.container.create({
    data: {
      id: sandboxId,
      userId,
      jobId,
      status: 'provisioning',
      provider: 'contabo',
      nodeId: null,
      transport: 'ws',
      wsSecretCiphertext: encryptToken(wsSecret, deps.encryptionKey),
      attachSecretCiphertext: encryptToken(attachSecret, deps.encryptionKey),
    },
  });

  return { jobId, sandboxId };
}

function scheduleVpsProvision(jobId: string, deps: ProvisionDeps): void {
  setImmediate(() => {
    void runVpsProvision(jobId, deps).catch((error: unknown) => {
      logProvisionError(deps, { jobId }, error, 'fallo no controlado en runVpsProvision');
    });
  });
}

export interface ExistingSandboxSnapshot {
  status: string;
  jobId: string | null;
  node: { status: string } | null;
  lastSeenAt: string | null;
}

export type RequestVpsSandboxResult =
  | { created: true; jobId: string }
  | { created: false; sandbox: ExistingSandboxSnapshot };

/**
 * Entrada idempotente para `POST /api/sandbox`.
 *
 * Serializa sobre la fila del usuario con `FOR UPDATE` para que dos clicks
 * simultáneos nunca creen ni facturen dos VPS: si ya existe un contenedor en
 * estado activo (`provisioning | provisioned | agent_failed | running`),
 * devuelve su estado actual sin encolar nada nuevo.
 */
export async function requestVpsSandbox(
  userId: string,
  deps: ProvisionDeps,
): Promise<RequestVpsSandboxResult> {
  const result = await deps.prisma.$transaction(async (tx): Promise<RequestVpsSandboxResult> => {
    const lockedUsers = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE
    `;
    if (!lockedUsers[0]) {
      throw tokenInvalid();
    }

    const existing = await tx.container.findFirst({
      where: {
        userId,
        status: { in: [...ACTIVE_SANDBOX_STATUSES] },
      },
      select: {
        status: true,
        jobId: true,
        node: {
          select: {
            status: true,
            lastSeenAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (existing) {
      return {
        created: false,
        sandbox: {
          status: existing.status,
          jobId: existing.jobId,
          node: existing.node ? { status: existing.node.status } : null,
          lastSeenAt: existing.node?.lastSeenAt ? existing.node.lastSeenAt.toISOString() : null,
        },
      };
    }

    const { jobId } = await insertVpsContainerRow(tx, userId, deps);
    return { created: true, jobId };
  });

  if (result.created) {
    scheduleVpsProvision(result.jobId, deps);
  }

  return result;
}

/**
 * Aprovisionamiento VPS (Contabo), paralelo a `enqueueProvision` (Docker).
 *
 * - No busca nodo: el nodo nace cuando llega el callback con la IP de la VPS.
 * - Genera dos secretos HS256 distintos (ws y attach) y los persiste cifrados.
 * - Encola `runVpsProvision`, que crea la virtual key de LiteLLM y llama al
 *   manager con `wsSecret`, `attachSecret`, `modelKey`, `modelBaseUrl`,
 *   `productId` y `region`.
 */
export async function enqueueVpsProvision(
  userId: string,
  deps: ProvisionDeps,
): Promise<{ jobId: string }> {
  const { jobId } = await insertVpsContainerRow(deps.prisma, userId, deps);
  scheduleVpsProvision(jobId, deps);
  return { jobId };
}

/**
 * Ejecuta un intento de aprovisionamiento VPS: crea (o recupera) la virtual key
 * de LiteLLM y envía la orden al Sandbox Manager. Si LiteLLM falla, marca el
 * job con código `MODEL_KEY_FAILED` y NO llama al manager.
 */
export async function runVpsProvision(jobId: string, deps: ProvisionDeps): Promise<void> {
  const running = inFlight.get(jobId);
  if (running) {
    await running.catch(() => {
      // El intento en curso ya registró su error; no se propaga al llamante.
    });
    return;
  }

  const task = runVpsProvisionOnce(jobId, deps).finally(() => {
    inFlight.delete(jobId);
  });
  inFlight.set(jobId, task);
  await task;
}

function resolveLiteLlmClient(deps: ProvisionDeps): LiteLlmClient | null {
  if (deps.litellm) return deps.litellm;
  if (!env.LITELLM_MASTER_KEY) return null;
  return createLiteLlmClient({
    baseUrl: env.LITELLM_BASE_URL,
    masterKey: env.LITELLM_MASTER_KEY,
    defaultBudgetUsd: env.LITELLM_DEFAULT_BUDGET_USD,
    budgetDuration: env.LITELLM_BUDGET_DURATION,
  });
}

async function runVpsProvisionOnce(jobId: string, deps: ProvisionDeps): Promise<void> {
  const row = await deps.prisma.container.findUnique({
    where: { jobId },
    select: {
      id: true,
      userId: true,
      status: true,
      provider: true,
      wsSecretCiphertext: true,
      attachSecretCiphertext: true,
      litellmKeyId: true,
      litellmKeyCiphertext: true,
      provisionErrorCode: true,
    },
  });
  if (!row || row.status !== 'provisioning') return;

  if (!row.wsSecretCiphertext || !row.attachSecretCiphertext) {
    await markProvisionError(
      row.id,
      'SECRETS_MISSING',
      'La fila de provisión VPS no tiene secretos ws/attach cifrados',
      deps,
    );
    return;
  }

  const claimed = await deps.prisma.container.updateMany({
    where: { jobId, status: 'provisioning' },
    data: { provisionErrorCode: row.provisionErrorCode },
  });
  if (claimed.count === 0) return;

  let wsSecret: string;
  let attachSecret: string;
  try {
    wsSecret = decryptToken(row.wsSecretCiphertext, deps.encryptionKey);
    attachSecret = decryptToken(row.attachSecretCiphertext, deps.encryptionKey);
  } catch (error) {
    const normalized = normalizeProvisionError(error);
    await markProvisionError(row.id, 'SECRET_DECRYPT_FAILED', normalized.message, deps);
    return;
  }

  let modelKey: string;
  if (row.litellmKeyCiphertext) {
    try {
      modelKey = decryptToken(row.litellmKeyCiphertext, deps.encryptionKey);
    } catch (error) {
      const normalized = normalizeProvisionError(error);
      await markProvisionError(row.id, 'MODEL_KEY_FAILED', normalized.message, deps);
      return;
    }
  } else {
    const litellm = resolveLiteLlmClient(deps);
    if (!litellm) {
      await markProvisionError(
        row.id,
        'MODEL_KEY_FAILED',
        'LiteLLM no está configurado para crear la virtual key',
        deps,
      );
      return;
    }

    try {
      const created = await litellm.createSandboxKey({
        sandboxId: row.id,
        userId: row.userId,
      });
      modelKey = created.key;

      await deps.prisma.container.update({
        where: { id: row.id },
        data: {
          litellmKeyId: created.keyId,
          litellmKeyCiphertext: encryptToken(created.key, deps.encryptionKey),
        },
      });
    } catch (error) {
      const normalized = normalizeProvisionError(error);
      await markProvisionError(row.id, 'MODEL_KEY_FAILED', normalized.message, deps);
      deps.logger.error(
        { jobId, sandboxId: row.id, code: 'MODEL_KEY_FAILED', message: normalized.message },
        'falló la creación de la virtual key de LiteLLM; no se llama al manager',
      );
      return;
    }
  }

  const modelBaseUrl = deps.vpsDefaults?.modelBaseUrl ?? env.LITELLM_BASE_URL;
  const productId = deps.vpsDefaults?.productId ?? env.CONTABO_DEFAULT_PRODUCT_ID;
  const region = deps.vpsDefaults?.region ?? env.CONTABO_DEFAULT_REGION;
  const imageId = deps.vpsDefaults?.imageId ?? env.CONTABO_DEFAULT_IMAGE_ID;

  const provisionRequest: ManagerProvisionRequest = {
    jobId,
    sandboxId: row.id,
    userId: row.userId,
    wsSecret,
    attachSecret,
    modelKey,
    modelBaseUrl,
    productId,
    region,
    ...(imageId ? { imageId } : {}),
  };

  let status: number;
  try {
    ({ status } = await deps.manager.provision(provisionRequest));
  } catch (error) {
    await handleManagerFailure(row.id, jobId, error, deps, () => runVpsProvision(jobId, deps));
    return;
  }

  if (status !== 202) {
    await handleManagerFailure(
      row.id,
      jobId,
      new Error(`manager respondió ${status} en POST /provision`),
      deps,
      () => runVpsProvision(jobId, deps),
    );
  }
}

/**
 * Un intento contra el manager. Si falla, incrementa SOLO provision_attempts y
 * programa el siguiente intento con backoff (1 s / 4 s / 16 s).
 */
export async function runProvision(jobId: string, deps: ProvisionDeps): Promise<void> {
  const running = inFlight.get(jobId);
  if (running) {
    await running.catch(() => {
      // El intento en curso ya registró su error; no se propaga al llamante.
    });
    return;
  }

  const task = runProvisionOnce(jobId, deps).finally(() => {
    inFlight.delete(jobId);
  });
  inFlight.set(jobId, task);
  await task;
}

async function runProvisionOnce(jobId: string, deps: ProvisionDeps): Promise<void> {
  const row = await deps.prisma.container.findUnique({ where: { jobId } });
  if (!row || row.status !== 'provisioning') return;

  if (!row.tokenCiphertext) {
    await markProvisionError(
      row.id,
      'TOKEN_MISSING',
      'La fila de provisión no tiene token_ciphertext',
      deps,
    );
    return;
  }

  // Claim best-effort: el Map cubre un proceso; este UPDATE evita que otro
  // proceso que ya movió la fila (error o callback) vuelva a llamar al manager.
  const claimed = await deps.prisma.container.updateMany({
    where: { jobId, status: 'provisioning' },
    data: { provisionErrorCode: row.provisionErrorCode },
  });
  if (claimed.count === 0) return;

  let tokenString: string;
  try {
    tokenString = decryptToken(row.tokenCiphertext, deps.encryptionKey);
  } catch (error) {
    const normalized = normalizeProvisionError(error);
    await markProvisionError(row.id, 'TOKEN_DECRYPT_FAILED', normalized.message, deps);
    return;
  }

  const tokenBytes = Buffer.from(tokenString, 'base64url');
  if (tokenBytes.length !== 32) {
    await markProvisionError(
      row.id,
      'TOKEN_INVALID',
      `El token descifrado no tiene 32 bytes (${tokenBytes.length})`,
      deps,
    );
    return;
  }

  let status: number;
  try {
    ({ status } = await deps.manager.provision({
      jobId,
      sandboxId: row.id,
      userId: row.userId,
      tokenSha256: sha256HexOfToken(tokenString),
    }));
  } catch (error) {
    await handleManagerFailure(row.id, jobId, error, deps);
    return;
  }

  if (status !== 202) {
    await handleManagerFailure(
      row.id,
      jobId,
      new Error(`manager respondió ${status} en POST /provision`),
      deps,
    );
  }
}

async function handleManagerFailure(
  containerId: string,
  jobId: string,
  error: unknown,
  deps: ProvisionDeps,
  retryRunner: () => Promise<void> = () => runProvision(jobId, deps),
): Promise<void> {
  const { message } = normalizeProvisionError(error);

  const updated = await deps.prisma.container.update({
    where: { id: containerId },
    data: {
      provisionAttempts: { increment: 1 },
      provisionError: message,
      provisionErrorCode: 'MANAGER_UNAVAILABLE',
    },
    select: { provisionAttempts: true },
  });

  if (updated.provisionAttempts >= MAX_MANAGER_ATTEMPTS) {
    await deps.prisma.container.update({
      where: { id: containerId },
      data: {
        status: 'error',
        // El CHECK de la DB exige diagnóstico cuando status='error'.
        errorMessage: message,
        provisionError: message,
        provisionErrorCode: 'MANAGER_UNAVAILABLE',
      },
    });
    return;
  }

  const delay =
    BACKOFF_MS[updated.provisionAttempts - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]!;
  const timer = setTimeout(() => {
    void retryRunner().catch((retryError: unknown) => {
      logProvisionError(deps, { jobId }, retryError, 'reintento de provisión falló');
    });
  }, delay);
  timer.unref?.();
}

async function markProvisionError(
  containerId: string,
  code: string,
  message: string,
  deps: ProvisionDeps,
): Promise<void> {
  await deps.prisma.container.update({
    where: { id: containerId },
    data: {
      status: 'error',
      provisionErrorCode: code,
      provisionError: message,
      errorMessage: message,
    },
  });
}

/**
 * Callback del manager. Idempotente: si la fila no existe o ya salió de
 * `provisioning`, responde sin tocar nada.
 */
export async function onManagerCallback(
  payload: ManagerCallback,
  deps: ProvisionDeps,
): Promise<void> {
  const row = await deps.prisma.container.findUnique({
    where: { jobId: payload.jobId },
    select: {
      id: true,
      userId: true,
      status: true,
      provider: true,
      transport: true,
      tokenCiphertext: true,
      wsSecretCiphertext: true,
    },
  });
  if (!row || row.status !== 'provisioning') return;

  if (!payload.ok) {
    const code = sanitizeCode(payload.code) ?? 'PROVISION_FAILED';
    const { message } = normalizeProvisionError({
      code,
      message: payload.message ?? code,
    });

    await deps.prisma.container.updateMany({
      where: { id: row.id, status: 'provisioning' },
      data: {
        status: 'error',
        provisionErrorCode: code,
        provisionError: message,
        errorMessage: message,
      },
    });
    return;
  }

  const transport = payload.transport ?? row.transport ?? 'ws';
  const internalHost = payload.internalHost ?? null;
  const isContabo = row.provider === 'contabo';
  const port = payload.port ?? (isContabo ? DEFAULT_VPS_PORT : null);
  // El callback no trae tlsServername: en wss el SNI es el host interno.
  const tlsServername = transport === 'wss' ? internalHost : null;

  if (isContabo) {
    const now = deps.now ? deps.now() : new Date();
    const claimed = await deps.prisma.$transaction(async (tx): Promise<boolean> => {
      const locked = await tx.$queryRaw<Array<{ id: string; status: string }>>`
        SELECT id, status
        FROM containers
        WHERE id = ${row.id}
        FOR UPDATE
      `;
      if (!locked[0] || locked[0].status !== 'provisioning') {
        return false;
      }

      let linkedNodeId: string | null = null;
      if (internalHost !== null && port !== null) {
        linkedNodeId = `vps-${row.id}`;
        await tx.node.upsert({
          where: { id: linkedNodeId },
          create: {
            id: linkedNodeId,
            host: internalHost,
            port,
            status: 'up',
            lastSeenAt: now,
          },
          update: {
            host: internalHost,
            port,
            status: 'up',
            lastSeenAt: now,
          },
        });
      }

      await tx.container.update({
        where: { id: row.id },
        data: {
          status: 'running',
          ...(linkedNodeId ? { nodeId: linkedNodeId } : {}),
          internalHost,
          containerPort: port,
          transport,
          tlsServername,
          containerId: payload.containerId ?? null,
          instanceId: payload.instanceId ?? null,
          provisionError: null,
          provisionErrorCode: null,
          errorMessage: null,
        },
      });

      return true;
    });

    if (!claimed) return;
  } else {
    // Escritura condicional: dos callbacks concurrentes solo crean un agente.
    const claimed = await deps.prisma.container.updateMany({
      where: { id: row.id, status: 'provisioning' },
      data: {
        status: 'running',
        internalHost,
        containerPort: port,
        transport,
        tlsServername,
        containerId: payload.containerId ?? null,
        provisionError: null,
        provisionErrorCode: null,
        errorMessage: null,
      },
    });
    if (claimed.count === 0) return;
  }

  if (internalHost === null || port === null) {
    await markAgentFailed(
      row.id,
      'El callback ok=true no trajo internalHost/port',
      deps,
    );
    return;
  }

  await createAgentWithRetries(
    {
      containerId: row.id,
      userId: row.userId,
      tokenCiphertext: row.tokenCiphertext,
      wsSecretCiphertext: row.wsSecretCiphertext,
    },
    { baseUrl: `${transport}://${internalHost}:${port}` },
    deps,
  );
}

interface AgentTarget {
  containerId: string;
  userId: string;
  tokenCiphertext: string | null;
  wsSecretCiphertext?: string | null;
}

/**
 * Reintenta SOLO el agente: 3 intentos con 1 s / 4 s / 16 s. Cada intento
 * incrementa agent_creation_attempts. Al agotarse marca agent_failed y NO
 * borra el contenedor (el borrado/recreación los dispara el retry con jobId
 * nuevo, decisión C).
 */
async function createAgentWithRetries(
  target: AgentTarget,
  connection: { baseUrl: string },
  deps: ProvisionDeps,
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_AGENT_ATTEMPTS; attempt += 1) {
    await deps.prisma.container.update({
      where: { id: target.containerId },
      data: { agentCreationAttempts: { increment: 1 } },
    });

    try {
      let token: string;
      if (target.tokenCiphertext) {
        token = decryptToken(target.tokenCiphertext, deps.encryptionKey);
      } else if (target.wsSecretCiphertext) {
        token = await mintSandboxToken(target.containerId, 'ws', deps.encryptionKey);
      } else {
        throw new Error('La fila de provisión no tiene token_ciphertext ni ws_secret_ciphertext');
      }

      const { agentId } = await deps.agentFactory.create({
        baseUrl: connection.baseUrl,
        token,
        name: env.AGENT_NAME,
        systemPrompt: deps.systemPrompt,
      });

      await deps.prisma.agent.create({
        data: {
          agentId,
          containerId: target.containerId,
          userId: target.userId,
          agentName: env.AGENT_NAME,
          isPrimary: true,
        },
      });

      await deps.prisma.container.update({
        where: { id: target.containerId },
        data: {
          status: 'running',
          provisionError: null,
          provisionErrorCode: null,
          errorMessage: null,
        },
      });
      return;
    } catch (error) {
      const normalized = normalizeProvisionError(error);

      if (attempt < MAX_AGENT_ATTEMPTS) {
        await sleep(BACKOFF_MS[attempt - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1]!);
        continue;
      }

      await deps.prisma.container.update({
        where: { id: target.containerId },
        data: {
          status: 'agent_failed',
          provisionErrorCode: 'AGENT_CREATION_FAILED',
          provisionError: normalized.message,
        },
      });
      deps.logger.warn(
        {
          containerId: target.containerId,
          code: normalized.code,
          attempts: MAX_AGENT_ATTEMPTS,
        },
        'no se pudo crear el agente tras 3 intentos',
      );
      return;
    }
  }
}

async function markAgentFailed(
  containerId: string,
  message: string,
  deps: ProvisionDeps,
): Promise<void> {
  const { message: normalized } = normalizeProvisionError(new Error(message));
  await deps.prisma.container.update({
    where: { id: containerId },
    data: {
      status: 'agent_failed',
      provisionErrorCode: 'AGENT_CREATION_FAILED',
      provisionError: normalized,
    },
  });
}

/**
 * Decisión C: jobId nuevo + token regenerado para recrear contenedor y agente.
 * Se actualiza la MISMA fila (el sandboxId no cambia); el jobId anterior deja
 * de existir, así que un callback tardío de ese job se ignora.
 */
export async function retryProvision(
  jobId: string,
  deps: ProvisionDeps,
): Promise<{ jobId: string }> {
  const row = await deps.prisma.container.findUnique({ where: { jobId } });
  if (!row) throw notFound('Provisión no encontrada');

  const newJobId = randomUUID();
  const tokenString = randomBytes(32).toString('base64url');
  const tokenSha256 = sha256HexOfToken(tokenString);
  void tokenSha256; // runProvision lo recalcula desde el ciphertext

  const tokenCiphertext = encryptToken(tokenString, deps.encryptionKey);

  await deps.prisma.$transaction([
    // El contenedor se recrea: el agente anterior (si existía) deja de valer.
    deps.prisma.agent.deleteMany({ where: { containerId: row.id } }),
    deps.prisma.container.update({
      where: { id: row.id },
      data: {
        jobId: newJobId,
        status: 'provisioning',
        tokenCiphertext,
        provisionAttempts: 0,
        agentCreationAttempts: 0,
        provisionError: null,
        provisionErrorCode: null,
        errorMessage: null,
        internalHost: null,
        containerPort: null,
        containerId: null,
        tlsServername: null,
      },
    }),
  ]);

  setImmediate(() => {
    void runProvision(newJobId, deps).catch((error: unknown) => {
      logProvisionError(deps, { jobId: newJobId }, error, 'fallo en retry de provisión');
    });
  });

  return { jobId: newJobId };
}

/**
 * Reconciliación al arrancar. El manager guarda sus jobs en un Map en memoria
 * con TTL 1 h: tras un reinicio del manager (o del backend entre el 202 y el
 * callback) la fila se queda en `provisioning` y hay que resolverla aquí.
 */
export async function reconcileOnStartup(deps: ProvisionDeps): Promise<ReconcileReport> {
  const rows = await deps.prisma.container.findMany({
    where: { status: { in: [...RECONCILABLE_STATUSES] } },
  });

  let recovered = 0;
  let failed = 0;
  let orphaned = 0;

  for (const row of rows) {
    if (!row.jobId) {
      await markProvisionError(
        row.id,
        'JOB_MISSING',
        'La fila reconcilable no tiene job_id',
        deps,
      );
      failed += 1;
      continue;
    }

    let job: ManagerJobStatus;
    try {
      job = await deps.manager.get(row.jobId);
    } catch (error) {
      // El manager no responde: no se degrada la fila; se reintenta al próximo
      // arranque (el job puede seguir vivo).
      const normalized = normalizeProvisionError(error);
      deps.logger.warn(
        { jobId: row.jobId, code: normalized.code },
        'no se pudo consultar el manager al reconciliar; se deja para el próximo arranque',
      );
      continue;
    }

    if (job.status === 'ready') {
      const transport = job.transport ?? row.transport ?? 'ws';
      const internalHost = job.internalHost ?? row.internalHost;
      const isContabo = row.provider === 'contabo';
      const port = job.port ?? row.containerPort ?? (isContabo ? DEFAULT_VPS_PORT : null);
      const tlsServername =
        transport === 'wss' ? internalHost : row.tlsServername;

      let linkedNodeId: string | undefined;
      if (isContabo && internalHost !== null && port !== null) {
        const now = deps.now ? deps.now() : new Date();
        linkedNodeId = `vps-${row.id}`;
        await deps.prisma.node.upsert({
          where: { id: linkedNodeId },
          create: {
            id: linkedNodeId,
            host: internalHost,
            port,
            status: 'up',
            lastSeenAt: now,
          },
          update: {
            host: internalHost,
            port,
            status: 'up',
            lastSeenAt: now,
          },
        });
      }

      await deps.prisma.container.update({
        where: { id: row.id },
        data: {
          status: 'running',
          ...(linkedNodeId ? { nodeId: linkedNodeId } : {}),
          internalHost,
          containerPort: port,
          transport,
          tlsServername,
          containerId: job.containerId ?? row.containerId,
          ...(job.instanceId !== undefined ? { instanceId: job.instanceId } : {}),
          provisionError: null,
          provisionErrorCode: null,
          errorMessage: null,
        },
      });

      if (internalHost === null || port === null) {
        await markAgentFailed(row.id, 'El manager no devolvió internalHost/port', deps);
        failed += 1;
        continue;
      }

      await createAgentWithRetries(
        {
          containerId: row.id,
          userId: row.userId,
          tokenCiphertext: row.tokenCiphertext,
          wsSecretCiphertext: row.wsSecretCiphertext,
        },
        { baseUrl: `${transport}://${internalHost}:${port}` },
        deps,
      );
      recovered += 1;
      continue;
    }

    if (job.status === 'failed') {
      const code = sanitizeCode(job.code) ?? 'PROVISION_FAILED';
      const { message } = normalizeProvisionError({ code, message: job.message ?? code });
      await deps.prisma.container.update({
        where: { id: row.id },
        data: {
          status: 'error',
          provisionErrorCode: code,
          provisionError: message,
          errorMessage: message,
        },
      });
      failed += 1;
      continue;
    }

    if (job.status === 'unknown') {
      // El manager reinició y perdió el job. Si el contenedor sigue existiendo
      // (label alice.jobId), se re-encola; si no, la fila quedó huérfana.
      let orphans: OrphanContainer[] = [];
      try {
        orphans = await deps.manager.listOrphans();
      } catch {
        orphans = [];
      }

      const orphan = orphans.find((item) => item.labels['alice.jobId'] === row.jobId);
      if (orphan) {
        await runProvision(row.jobId, deps);
        orphaned += 1;
      } else {
        await markProvisionError(
          row.id,
          'JOB_LOST',
          'El manager no conoce el job y no hay contenedor huérfano con ese jobId',
          deps,
        );
        failed += 1;
      }
      continue;
    }

    // pending / running: el manager sigue trabajando; se espera su callback.
    deps.logger.info(
      { jobId: row.jobId, status: job.status },
      'job en curso durante la reconciliación; se deja para el callback',
    );
  }

  const report: ReconcileReport = { recovered, failed, orphaned };
  // Solo agregados y jobIds: nunca tokens ni ciphertext.
  deps.logger.info(report, 'reconciliación de provisiones completada');
  return report;
}
