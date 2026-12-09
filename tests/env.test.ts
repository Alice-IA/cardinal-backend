import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * `src/config/env.ts` valida con zod y, si falta una variable, escribe el
 * detalle en stderr y hace `process.exit(1)`. Por eso "sin INTERNAL_TOKEN el
 * proceso no arranca" se comprueba en un proceso hijo: importar el módulo
 * dentro del worker de vitest mataría la corrida, que es justo el
 * comportamiento que se quiere fijar.
 *
 * El hijo corre en un directorio sin `.env` para que dotenv no reponga la
 * variable ausente.
 */

// vitest corre desde la raíz del repo (igual que global-setup).
const repoRoot = process.cwd();
const envModuleUrl = pathToFileURL(join(repoRoot, 'src', 'config', 'env.ts')).href;

let sandboxDir: string;

beforeAll(() => {
  // node_modules está gitignored y garantizado; el directorio no tiene .env.
  sandboxDir = mkdtempSync(join(repoRoot, 'node_modules', 'env-check-'));
});

afterAll(() => {
  rmSync(sandboxDir, { recursive: true, force: true });
});

function runEnvModuleWithout(variable: string): { status: number | null; stderr: string } {
  const childEnv = { ...process.env };
  delete childEnv[variable];

  try {
    execFileSync(
      process.execPath,
      ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
      { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
    );
    return { status: 0, stderr: '' };
  } catch (error) {
    const failure = error as { status?: number | null; stderr?: string };
    return { status: failure.status ?? null, stderr: failure.stderr ?? '' };
  }
}

describe('config/env', () => {
  it('sin INTERNAL_TOKEN el proceso no arranca', () => {
    const result = runEnvModuleWithout('INTERNAL_TOKEN');

    expect(result.status, 'un deploy sin INTERNAL_TOKEN debe salir con código 1').toBe(1);
    expect(result.stderr, 'el error debe nombrar la variable que falta').toContain(
      'INTERNAL_TOKEN es obligatorio',
    );
  });

  it('sin WS_TICKET_SECRET el proceso no arranca', () => {
    const result = runEnvModuleWithout('WS_TICKET_SECRET');

    expect(result.status, 'un deploy sin WS_TICKET_SECRET debe salir con código 1').toBe(1);
    expect(result.stderr, 'el error debe nombrar la variable que falta').toContain(
      'WS_TICKET_SECRET es obligatorio',
    );
  });

  it('sin TOKEN_ENCRYPTION_KEY el proceso no arranca', () => {
    const result = runEnvModuleWithout('TOKEN_ENCRYPTION_KEY');

    expect(result.status, 'un deploy sin TOKEN_ENCRYPTION_KEY debe salir con código 1').toBe(1);
    expect(result.stderr, 'el error debe nombrar la variable que falta').toContain(
      'TOKEN_ENCRYPTION_KEY es obligatorio',
    );
  });

  it('en producción sin PUBLIC_PORTAL_URL el proceso no arranca', () => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production' };
    delete childEnv.PUBLIC_PORTAL_URL;

    let result: { status: number | null; stderr: string };
    try {
      execFileSync(
        process.execPath,
        ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
        { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
      );
      result = { status: 0, stderr: '' };
    } catch (error) {
      const failure = error as { status?: number | null; stderr?: string };
      result = { status: failure.status ?? null, stderr: failure.stderr ?? '' };
    }

    expect(result.status, 'producción sin PUBLIC_PORTAL_URL debe salir con código 1').toBe(1);
    expect(result.stderr).toContain('PUBLIC_PORTAL_URL es obligatorio en producción');
  });

  it('con VPS_PROVISION_ENABLED=true sin LITELLM_MASTER_KEY el proceso no arranca', () => {
    const childEnv: NodeJS.ProcessEnv = { ...process.env, VPS_PROVISION_ENABLED: 'true' };
    delete childEnv.LITELLM_MASTER_KEY;

    let result: { status: number | null; stderr: string };
    try {
      execFileSync(
        process.execPath,
        ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
        { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
      );
      result = { status: 0, stderr: '' };
    } catch (error) {
      const failure = error as { status?: number | null; stderr?: string };
      result = { status: failure.status ?? null, stderr: failure.stderr ?? '' };
    }

    expect(result.status, 'VPS activo sin LITELLM_MASTER_KEY debe salir con código 1').toBe(1);
    expect(result.stderr).toContain('LITELLM_MASTER_KEY');
  });

  it('con VPS_PROVISION_ENABLED=true y LITELLM_BASE_URL sin /v1 el proceso no arranca', () => {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      VPS_PROVISION_ENABLED: 'true',
      LITELLM_MASTER_KEY: 'sk-master-test-key',
      LITELLM_BASE_URL: 'http://litellm:4000',
    };

    let result: { status: number | null; stderr: string };
    try {
      execFileSync(
        process.execPath,
        ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
        { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
      );
      result = { status: 0, stderr: '' };
    } catch (error) {
      const failure = error as { status?: number | null; stderr?: string };
      result = { status: failure.status ?? null, stderr: failure.stderr ?? '' };
    }

    expect(result.status, 'LITELLM_BASE_URL sin /v1 debe salir con código 1').toBe(1);
    expect(result.stderr).toContain('LITELLM_BASE_URL debe terminar en /v1');
  });

  it('con VPS_PROVISION_ENABLED=true sin LITELLM_ADMIN_URL el proceso no arranca', () => {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      VPS_PROVISION_ENABLED: 'true',
      LITELLM_MASTER_KEY: 'sk-master-test-key',
    };
    delete childEnv.LITELLM_ADMIN_URL;

    let result: { status: number | null; stderr: string };
    try {
      execFileSync(
        process.execPath,
        ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
        { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
      );
      result = { status: 0, stderr: '' };
    } catch (error) {
      const failure = error as { status?: number | null; stderr?: string };
      result = { status: failure.status ?? null, stderr: failure.stderr ?? '' };
    }

    // Sin esta variable la administración se derivaría de la URL pública, que
    // en producción sólo sirve /v1/*: el fallo saldría al crear la primera key.
    expect(result.status, 'VPS activo sin LITELLM_ADMIN_URL debe salir con código 1').toBe(1);
    expect(result.stderr).toContain('LITELLM_ADMIN_URL');
  });

  it('LITELLM_ADMIN_URL no puede terminar en /v1', () => {
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      VPS_PROVISION_ENABLED: 'true',
      LITELLM_MASTER_KEY: 'sk-master-test-key',
      LITELLM_ADMIN_URL: 'https://llm.argus-ai.dev/v1',
    };

    let result: { status: number | null; stderr: string };
    try {
      execFileSync(
        process.execPath,
        ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
        { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
      );
      result = { status: 0, stderr: '' };
    } catch (error) {
      const failure = error as { status?: number | null; stderr?: string };
      result = { status: failure.status ?? null, stderr: failure.stderr ?? '' };
    }

    expect(result.status, 'admin con /v1 debe salir con código 1').toBe(1);
    expect(result.stderr).toContain('LITELLM_ADMIN_URL');
  });

  it('los defaults VPS/LiteLLM coinciden con la infraestructura real (V153, EU, /v1)', () => {
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        VPS_PROVISION_ENABLED: 'true',
        LITELLM_MASTER_KEY: 'sk-master-test-key',
        LITELLM_ADMIN_URL: 'http://litellm:4000',
      };
      delete childEnv.LITELLM_BASE_URL;
      delete childEnv.CONTABO_DEFAULT_PRODUCT_ID;
      delete childEnv.CONTABO_DEFAULT_REGION;

    const stdout = execFileSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--eval',
        `const { env } = await import(${JSON.stringify(envModuleUrl)}); console.log(JSON.stringify({ baseUrl: env.LITELLM_BASE_URL, productId: env.CONTABO_DEFAULT_PRODUCT_ID, region: env.CONTABO_DEFAULT_REGION }));`,
      ],
      { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
    );

    expect(JSON.parse(stdout.trim())).toEqual({
      baseUrl: 'http://litellm:4000/v1',
      productId: 'V153',
      region: 'EU',
    });
  });

  it('con STRIPE_ENABLED=true exige STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET y STRIPE_PRICE_ID', () => {
    const requiredStripeVars = [
      'STRIPE_SECRET_KEY',
      'STRIPE_WEBHOOK_SECRET',
      'STRIPE_PRICE_ID',
    ] as const;

    for (const missingVar of requiredStripeVars) {
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        STRIPE_ENABLED: 'true',
        STRIPE_SECRET_KEY: 'sk_test_dummy_123',
        STRIPE_WEBHOOK_SECRET: 'whsec_test_dummy_123',
        STRIPE_PRICE_ID: 'price_test_dummy_123',
      };
      delete childEnv[missingVar];

      let result: { status: number | null; stderr: string };
      try {
        execFileSync(
          process.execPath,
          ['--import', 'tsx', '--eval', `import(${JSON.stringify(envModuleUrl)})`],
          { cwd: sandboxDir, env: childEnv, stdio: 'pipe', encoding: 'utf8' },
        );
        result = { status: 0, stderr: '' };
      } catch (error) {
        const failure = error as { status?: number | null; stderr?: string };
        result = { status: failure.status ?? null, stderr: failure.stderr ?? '' };
      }

      expect(result.status, `STRIPE_ENABLED=true sin ${missingVar} debe salir con 1`).toBe(1);
      expect(result.stderr).toContain(missingVar);
    }
  });
});
