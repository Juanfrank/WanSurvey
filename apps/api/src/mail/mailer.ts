import { Logger, type OnApplicationShutdown } from '@nestjs/common';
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
    // The process id keeps names apart when several processes write to one folder
    // (WEB_CONCURRENCY), each counting from 0; `wx` refuses to overwrite all the same.
    const name = `${Date.now()}-${process.pid}-${String(++this.n).padStart(6, '0')}.json`;
    writeFileSync(join(this.dir, name), JSON.stringify(message, null, 2), { flag: 'wx' });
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

/**
 * How the SMTP connection is used. A pool keeps up to 3 connections open and reuses each for up
 * to 100 messages (instead of TCP + TLS + AUTH for every e-mail), and short timeouts stop a hung
 * server holding a job lane for nodemailer's defaults (2 min to connect, 10 min of silence).
 * Parameters in SMTP_URL (`?pool=false`, `?socketTimeout=…`) take precedence over these.
 */
export const SMTP_OPTIONS = {
  pool: true,
  maxConnections: 3,
  maxMessages: 100,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 30_000,
} as const;

export class SmtpMailer implements Mailer, OnApplicationShutdown {
  private readonly transport: Transporter;
  private closed = false;
  constructor(
    private readonly url: string,
    /** The sender, or how to read it at each message (it may be changed in the app). */
    private readonly sender: string | (() => string),
    private readonly create: typeof nodemailer.createTransport = nodemailer.createTransport,
  ) {
    this.transport = create({ url, ...SMTP_OPTIONS });
  }

  /** After the jobs have drained (their onModuleDestroy): the pooled connections are closed. */
  onApplicationShutdown() {
    this.closed = true;
    this.transport.close();
  }

  async send(message: MailMessage): Promise<void> {
    const from = typeof this.sender === 'function' ? this.sender() : this.sender;
    const open = from.indexOf('<');
    const close = open < 0 ? -1 : from.indexOf('>', open + 1);
    const address = close > open + 1 ? from.slice(open + 1, close).trim() : from;
    const done = external('smtp', 'send');
    // A request still running while the server shuts down sends through a transport of its own.
    const transport = this.closed
      ? this.create({ url: this.url, ...SMTP_OPTIONS })
      : this.transport;
    await transport
      .sendMail({
        from: message.fromName ? { name: message.fromName, address } : from,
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
      )
      .finally(() => {
        if (transport !== this.transport) transport.close();
      });
  }
}
