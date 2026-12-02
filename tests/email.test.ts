import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  generateInvitationToken,
  generatePromoCode,
  generateVerificationCode,
  hashInvitationToken,
  hashPromoCode,
  hashVerificationCode,
  PROMO_CODE_LENGTH,
  promoCodeHint,
} from '../src/modules/beta/beta.secrets';
import {
  createEmailSender,
  FileEmailSender,
  NullEmailSender,
  renderInvitationEmail,
  renderVerificationEmail,
  type WrittenEmailRecord,
} from '../src/modules/email';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'cardinal-emails-'));
  tempDirs.push(dir);
  return dir;
}

describe('módulo de correo y secretos de beta', () => {
  it('FileEmailSender escribe un archivo .json con timestamp en el nombre', async () => {
    const dir = makeTempDir();
    const sender = new FileEmailSender({ dir, from: 'Alice <beta@alice.local>' });

    await sender.send({
      to: 'ada@example.com',
      subject: 'Prueba de correo',
      text: 'Contenido en texto plano',
    });

    const files = readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}\.json$/);

    const written = JSON.parse(readFileSync(join(dir, files[0]!), 'utf8')) as WrittenEmailRecord;
    expect(written).toMatchObject({
      from: 'Alice <beta@alice.local>',
      to: 'ada@example.com',
      subject: 'Prueba de correo',
      text: 'Contenido en texto plano',
    });
    expect(new Date(written.sentAt).toISOString()).toBe(written.sentAt);
  });

  it('NullEmailSender no falla ni escribe archivos', async () => {
    const sender = new NullEmailSender();
    await expect(
      sender.send({ to: 'ada@example.com', subject: 'Hola', text: 'Nada' }),
    ).resolves.toBeUndefined();
  });

  it('createEmailSender elige la implementación según transport', () => {
    expect(createEmailSender({ transport: 'none' })).toBeInstanceOf(NullEmailSender);
    expect(createEmailSender({ transport: 'file', dir: makeTempDir() })).toBeInstanceOf(
      FileEmailSender,
    );
  });

  it('las plantillas de invitación y verificación incluyen enlace, código y caducidad legibles', () => {
    const invite = renderInvitationEmail({
      name: 'Ada',
      inviteUrl: 'https://alice.example/beta/register?token=abc123',
      promoCode: 'ABCD2345EFGH',
      expiresInDays: 7,
    });
    expect(invite.subject).toContain('invitación');
    expect(invite.text).toContain('Hola Ada,');
    expect(invite.text).toContain('https://alice.example/beta/register?token=abc123');
    expect(invite.text).toContain('ABCD2345EFGH');
    expect(invite.text).toContain('7 días');

    const verify = renderVerificationEmail({
      name: null,
      code: '042918',
      expiresInMinutes: 10,
    });
    expect(verify.subject).toContain('verificación');
    expect(verify.text).toContain('Hola,');
    expect(verify.text).toContain('042918');
    expect(verify.text).toContain('10 minutos');
  });

  it('genera secretos con el formato y hash esperados (sin caracteres ambiguos en promo)', () => {
    const token = generateInvitationToken();
    // 32 bytes en base64url sin padding = 43 caracteres
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashInvitationToken(token)).toBe(
      createHash('sha256').update(token, 'utf8').digest('hex'),
    );

    const code = generateVerificationCode();
    expect(code).toMatch(/^\d{6}$/);
    expect(hashVerificationCode('user-1', code)).toBe(
      createHash('sha256').update(`user-1:${code}`, 'utf8').digest('hex'),
    );

    for (let i = 0; i < 50; i += 1) {
      const promo = generatePromoCode();
      expect(promo).toHaveLength(PROMO_CODE_LENGTH);
      expect(promo).not.toMatch(/[0O1IL]/);
      expect(promoCodeHint(promo)).toBe(promo.slice(-4));
      expect(hashPromoCode(promo)).toBe(
        createHash('sha256').update(promo, 'utf8').digest('hex'),
      );
    }
  });
});
