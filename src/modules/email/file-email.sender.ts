import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { env } from '../../config/env';
import type { EmailMessage, EmailSender } from './email.types';

export interface FileEmailSenderOptions {
  /** Directorio donde se guardan los archivos .json (por defecto var/emails/). */
  dir?: string;
  /** Dirección remitente registrada en el archivo (por defecto env.EMAIL_FROM). */
  from?: string;
}

/** Formato de cada archivo .json escrito por FileEmailSender. */
export interface WrittenEmailRecord extends EmailMessage {
  from: string;
  sentAt: string;
}

/**
 * Implementación de desarrollo/beta sin proveedor SMTP: escribe cada correo
 * como un archivo .json con timestamp en el nombre para inspección local.
 */
export class FileEmailSender implements EmailSender {
  readonly dir: string;
  readonly from: string;

  constructor(options: FileEmailSenderOptions = {}) {
    this.dir = resolve(options.dir ?? 'var/emails');
    this.from = options.from ?? env.EMAIL_FROM;
  }

  async send(msg: EmailMessage): Promise<void> {
    await mkdir(this.dir, { recursive: true });

    const now = new Date();
    // Timestamp compatible con Windows y Linux (sin `:` ni `.` conflictivos)
    // más un sufijo aleatorio corto para evitar colisiones en el mismo ms.
    const timestamp = now.toISOString().replace(/[:.]/g, '-');
    const suffix = randomBytes(4).toString('hex');
    const filePath = join(this.dir, `${timestamp}-${suffix}.json`);

    const record: WrittenEmailRecord = {
      from: this.from,
      to: msg.to,
      subject: msg.subject,
      text: msg.text,
      ...(msg.html !== undefined ? { html: msg.html } : {}),
      sentAt: now.toISOString(),
    };

    await writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  }
}
