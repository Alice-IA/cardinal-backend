import { env } from '../../config/env';

/**
 * Cliente HTTP mínimo para LiteLLM usando `fetch` nativo (sin SDK ni
 * dependencias nuevas).
 *
 * Seguridad: NUNCA se loguea ni se incluye en mensajes de error la
 * `LITELLM_MASTER_KEY` ni la virtual key creada. En fallos HTTP solo se
 * conserva el código HTTP y el mensaje del proveedor (sanitizado).
 */

export interface CreateSandboxKeyInput {
  sandboxId: string;
  userId: string;
  maxBudgetUsd?: number;
  budgetDuration?: string;
}

export interface CreatedSandboxKey {
  key: string;
  keyId: string;
}

export interface KeySpend {
  keyId: string;
  spendUsd: number;
  maxBudgetUsd: number | null;
  totalTokens: number;
}

export interface LiteLlmClient {
  createSandboxKey(input: CreateSandboxKeyInput): Promise<CreatedSandboxKey>;
  deleteSandboxKey(keyId: string): Promise<void>;
  getKeySpend(keyId: string): Promise<KeySpend>;
}

export interface LiteLlmClientOptions {
  baseUrl?: string;
  /**
   * Base de la API de administración (sin `/v1`). Si no se pasa, se usa
   * `LITELLM_ADMIN_URL` y, en último caso, se deriva de `baseUrl`.
   */
  adminUrl?: string;
  masterKey?: string;
  defaultBudgetUsd?: number;
  budgetDuration?: string;
  timeoutMs?: number;
  /** Inyectable para tests; por defecto el `fetch` global de Node. */
  fetchImpl?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_PROVIDER_MESSAGE_CHARS = 300;

export class LiteLlmError extends Error {
  readonly code = 'MODEL_KEY_FAILED';
  readonly httpStatus?: number;

  constructor(message: string, httpStatus?: number) {
    super(message);
    this.name = 'LiteLlmError';
    this.httpStatus = httpStatus;
  }
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function redactSecret(text: string, secret: string): string {
  const withoutSecret = secret.length > 0 ? text.split(secret).join('[REDACTED]') : text;
  return withoutSecret.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
}

async function extractProviderMessage(response: Response, masterKey: string): Promise<string> {
  let raw = '';
  try {
    const text = await response.text();
    if (text.trim().length > 0) {
      try {
        const parsed = JSON.parse(text) as unknown;
        const record = asRecord(parsed);
        const nestedError = asRecord(record?.error);
        const extracted =
          asNonEmptyString(nestedError?.message) ??
          asNonEmptyString(record?.detail) ??
          asNonEmptyString(record?.message) ??
          asNonEmptyString(record?.error);
        raw = extracted ?? text.trim();
      } catch {
        raw = text.trim();
      }
    }
  } catch {
    raw = '';
  }

  const sanitized = redactSecret(raw || 'sin detalle del proveedor', masterKey);
  return sanitized.slice(0, MAX_PROVIDER_MESSAGE_CHARS);
}

/**
 * Deriva la URL base de administración de LiteLLM a partir de `LITELLM_BASE_URL`.
 *
 * En LiteLLM los endpoints OpenAI (`/chat/completions`) viven bajo `/v1`,
 * mientras que los endpoints de administración (`/key/generate`, `/key/delete`,
 * `/key/info`) viven en la raíz. Esta función quita únicamente un `/v1` final
 * (con o sin barra final) sin tocar `/v1` que aparezca en medio del path.
 */
export function deriveLiteLlmAdminBaseUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  const adminPath = trimmedPath.endsWith('/v1') ? trimmedPath.slice(0, -3) : trimmedPath;
  return `${url.origin}${adminPath}`;
}

/**
 * Resuelve la base de administración: la explícita manda, luego la del entorno
 * y, como último recurso, la derivada de la pública quitando `/v1`.
 *
 * La derivación vale para desarrollo local, pero NO en producción: la URL
 * pública está restringida a `/v1/*` en el túnel, así que su raíz no existe.
 * Por eso `LITELLM_ADMIN_URL` es obligatoria con el aprovisionamiento VPS
 * activo, y apunta a la red interna del compose.
 */
export function resolveLiteLlmAdminBaseUrl(
  options: { adminUrl?: string; baseUrl?: string } = {},
): string {
  return (
    options.adminUrl ??
    env.LITELLM_ADMIN_URL ??
    deriveLiteLlmAdminBaseUrl(options.baseUrl ?? env.LITELLM_BASE_URL)
  );
}

export function createLiteLlmClient(options: LiteLlmClientOptions = {}): LiteLlmClient {
  const adminBaseUrl = resolveLiteLlmAdminBaseUrl({
    adminUrl: options.adminUrl,
    baseUrl: options.baseUrl,
  });
  const rawMasterKey = options.masterKey ?? env.LITELLM_MASTER_KEY;
  if (!rawMasterKey) {
    throw new LiteLlmError('LITELLM_MASTER_KEY no está configurada');
  }
  const masterKey: string = rawMasterKey;

  const defaultBudgetUsd = options.defaultBudgetUsd ?? env.LITELLM_DEFAULT_BUDGET_USD;
  const defaultBudgetDuration = options.budgetDuration ?? env.LITELLM_BUDGET_DURATION;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const doFetch = options.fetchImpl ?? fetch;

  async function request(path: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();

    let response: Response;
    try {
      response = await doFetch(`${adminBaseUrl}${path}`, {
        ...init,
        headers: {
          Authorization: `Bearer ${masterKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
    } catch (error) {
      const reason =
        error instanceof Error ? redactSecret(error.message, masterKey) : 'error de red';
      throw new LiteLlmError(`No se pudo contactar con LiteLLM: ${reason}`);
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      const providerMessage = await extractProviderMessage(response, masterKey);
      throw new LiteLlmError(
        `LiteLLM respondió ${response.status}: ${providerMessage}`,
        response.status,
      );
    }

    return response;
  }

  return {
    async createSandboxKey(input) {
      const maxBudget = input.maxBudgetUsd ?? defaultBudgetUsd;
      const budgetDuration = input.budgetDuration ?? defaultBudgetDuration;

      const response = await request('/key/generate', {
        method: 'POST',
        body: JSON.stringify({
          key_alias: input.sandboxId,
          max_budget: maxBudget,
          budget_duration: budgetDuration,
          metadata: {
            userId: input.userId,
            sandboxId: input.sandboxId,
          },
        }),
      });

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new LiteLlmError('Respuesta inválida de LiteLLM al generar virtual key');
      }

      const body = asRecord(parsed);
      const key = asNonEmptyString(body?.key);
      // LiteLLM puede devolver el identificador como `key_id`, `token_id` o `token`.
      const keyId =
        asNonEmptyString(body?.key_id) ??
        asNonEmptyString(body?.token_id) ??
        asNonEmptyString(body?.token);

      if (!key || !keyId) {
        throw new LiteLlmError('Respuesta incompleta de LiteLLM: faltan key o key_id');
      }

      return { key, keyId };
    },

    async deleteSandboxKey(keyId) {
      await request('/key/delete', {
        method: 'POST',
        body: JSON.stringify({ keys: [keyId] }),
      });
    },

    async getKeySpend(keyId) {
      const response = await request(`/key/info?key=${encodeURIComponent(keyId)}`, {
        method: 'GET',
      });

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new LiteLlmError('Respuesta inválida de LiteLLM al consultar gasto');
      }

      const body = asRecord(parsed);
      const info = asRecord(body?.info) ?? body;

      const spendUsd = asFiniteNumber(info?.spend) ?? 0;
      const maxBudgetUsd = asFiniteNumber(info?.max_budget) ?? null;
      const totalTokens =
        asFiniteNumber(info?.total_tokens) ?? asFiniteNumber(info?.tokens) ?? 0;

      return {
        keyId,
        spendUsd,
        maxBudgetUsd,
        totalTokens,
      };
    },
  };
}

export async function createSandboxKey(
  input: CreateSandboxKeyInput,
  options?: LiteLlmClientOptions,
): Promise<CreatedSandboxKey> {
  return createLiteLlmClient(options).createSandboxKey(input);
}

export async function deleteSandboxKey(
  keyId: string,
  options?: LiteLlmClientOptions,
): Promise<void> {
  return createLiteLlmClient(options).deleteSandboxKey(keyId);
}

export async function getKeySpend(
  keyId: string,
  options?: LiteLlmClientOptions,
): Promise<KeySpend> {
  return createLiteLlmClient(options).getKeySpend(keyId);
}
