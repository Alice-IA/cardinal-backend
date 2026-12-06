import { env } from '../../config/env';
import type { EmailMessage, EmailSender } from './email.types';

export interface ResendEmailSenderOptions {
  /** API key de Resend (`re_...`). Por defecto env.RESEND_API_KEY. */
  apiKey?: string;
  /** Remitente verificado en Resend. Por defecto env.EMAIL_FROM. */
  from?: string;
  /** Endpoint de la API (se puede sobreescribir en pruebas). */
  endpoint?: string;
  /** Implementación de fetch inyectable para tests. */
  fetchFn?: typeof fetch;
}

interface ResendResponseBody {
  id?: string;
  message?: string;
  name?: string;
}

/**
 * Envío real de correo por Resend usando `fetch` directo: sin SDK ni
 * dependencias nuevas. Respeta la interfaz EmailSender, así que el resto de la
 * aplicación no sabe (ni debe saber) qué transporte está activo.
 */
export class ResendEmailSender implements EmailSender {
  readonly from: string;
  readonly endpoint: string;
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;

  constructor(options: ResendEmailSenderOptions = {}) {
    const apiKey = options.apiKey ?? env.RESEND_API_KEY;
    if (!apiKey) {
      throw new Error(
        'EMAIL_TRANSPORT=resend requiere RESEND_API_KEY. Configúrala en el entorno.',
      );
    }
    this.apiKey = apiKey;
    this.from = options.from ?? env.EMAIL_FROM;
    this.endpoint = options.endpoint ?? 'https://api.resend.com/emails';
    this.fetchFn = options.fetchFn ?? ((input, init) => fetch(input, init));
  }

  async send(msg: EmailMessage): Promise<void> {
    const response = await this.fetchFn(this.endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: this.from,
        to: [msg.to],
        subject: msg.subject,
        text: msg.text,
        ...(msg.html !== undefined ? { html: msg.html } : {}),
      }),
    });

    if (!response.ok) {
      // El cuerpo de Resend explica el motivo (dominio sin verificar, remitente
      // no permitido, cuota). Se recorta para no arrastrar respuestas enormes
      // al log, pero se conserva lo suficiente para diagnosticar.
      let detail = '';
      try {
        const body = (await response.json()) as ResendResponseBody;
        detail = body.message ?? body.name ?? JSON.stringify(body);
      } catch {
        detail = 'sin cuerpo legible';
      }
      throw new Error(`Resend respondió ${response.status}: ${detail}`);
    }
  }
}