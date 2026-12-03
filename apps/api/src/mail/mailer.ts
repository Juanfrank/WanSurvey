import { Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import { external } from '../common/log.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** Sender name shown before the configured address. */
  fromName?: string;
  /** Extra headers (List-Unsubscribe, the invitation id for provider webhooks…). */
  headers?: Record<string, string>;
  /**
   * The message's identity, the same on every retry. SMTP has no idempotency: a message whose
   * send succeeded but was not recorded (a crash, a lost commit) goes out again (at least once).
   * Over SMTP the key becomes a stable Message-ID, so mail servers and clients that drop
   * duplicates by it show the message once; the in-memory test mailer drops repeats outright.
   */
  idempotencyKey?: string;
}

/**
 * Provider-agnostic mail port: logged (development), written as files (development and
 * end-to-end tests), kept in memory (unit tests) or sent by SMTP, which every provider
 * (SES, Postmark, SendGrid…) offers.
 */
export interface Mailer {
  send(message: MailMessage): Promise<void>;
}

export const MAILER = Symbol('MAILER');

/**
 * Logs each message. Messages carry sign-in, reset and respondent links, which are bearer
 * tokens, so their text is logged only outside production.
 */
export class ConsoleMailer implements Mailer {
  private readonly logger = new Logger('Mailer');
  constructor(private readonly withText = true) {}
  async send(message: MailMessage): Promise<void> {
    this.logger.log(
      this.withText
        ? `To: ${message.to} | ${message.subject}\n${message.text}`
        : `To: ${message.to} | ${message.subject} (not sent: set MAILER=smtp)`,
    );
  }
}

export class MemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    if (
      message.idempotencyKey &&
      this.sent.some((m) => m.idempotencyKey === message.idempotencyKey)
    )
      return;
    this.sent.push(message);
  }
  last(to?: string): MailMessage | undefined {
    return [...this.sent].reverse().find((m) => !to || m.to === to);
  }
}

/** One JSON file per message, named so a folder listing is in sending order. */
export class FileMailer implements Mailer {
  private n = 0;
  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
  }
  async send(message: MailMessage): Promise<void> {
    const name = `${Date.now()}-${String(++this.n).padStart(6, '0')}.json`;
    writeFileSync(join(this.dir, name), JSON.stringify(message, null, 2));
  }
}

/**
 * The Message-ID of a message with an idempotency key: a hash of the key at the sender's domain,
 * so a resend carries the same one (RFC 5322 §3.6.4) and the key itself is not shown.
 */
export function messageIdOf(key: string, from: string): string {
  const at = from.lastIndexOf('@');
  const domain = (at >= 0 ? from.slice(at + 1).trim() : '') || 'wansurvey.invalid';
  return `<${createHash('sha256').update(key).digest('hex').slice(0, 40)}@${domain}>`;
}

export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;
  constructor(
    url: string,
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport(url);
  }
  async send(message: MailMessage): Promise<void> {
    const open = this.from.indexOf('<');
    const close = open < 0 ? -1 : this.from.indexOf('>', open + 1);
    const address = close > open + 1 ? this.from.slice(open + 1, close) : this.from;
    const done = external('smtp', 'send');
    await this.transport
      .sendMail({
        from: message.fromName ? { name: message.fromName, address } : this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(message.idempotencyKey
          ? { messageId: messageIdOf(message.idempotencyKey, address) }
          : {}),
        headers: {
          ...(message.headers ?? {}),
          ...(message.idempotencyKey ? { 'X-Idempotency-Key': message.idempotencyKey } : {}),
        },
      })
      .then(
        () => done('ok'),
        (e: unknown) => {
          done('error', e);
          throw e;
        },
      );
  }
}
