import { createHash, createHmac } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  AcsSms,
  ConsoleSms,
  isE164,
  isOptOut,
  maskPhone,
  segments,
  smsSends,
  smsText,
  uuidFromKey,
} from '../src/sms/sms.js';
import { messageIdOf } from '../src/mail/mailer.js';

describe('SMS helpers', () => {
  it('knows E.164 numbers', () => {
    for (const ok of ['+51987654321', '+14155552671', '+442071838750'])
      expect(isE164(ok), ok).toBe(true);
    for (const bad of [
      '987654321',
      '+0123456789',
      '+51 987 654 321',
      '+5198',
      '+519876543210123456',
      '',
    ])
      expect(isE164(bad), bad).toBe(false);
    expect(maskPhone('+51987654321')).toBe('+51••••21');
  });

  it('counts the messages a text takes', () => {
    expect(segments('Hola, ¿cómo está?')).toMatchObject({ count: 1, encoding: 'ucs2' }); // í is outside GSM-7
    expect(segments('Hola, como esta?')).toMatchObject({ count: 1, encoding: 'gsm7', length: 16 });
    expect(segments('a'.repeat(160)).count).toBe(1);
    expect(segments('a'.repeat(161)).count).toBe(2);
    expect(segments('a'.repeat(306)).count).toBe(2);
    expect(segments('a'.repeat(307)).count).toBe(3);
    // Extension characters take two places.
    expect(segments('€'.repeat(80))).toMatchObject({ count: 1, length: 160 });
    expect(segments('€'.repeat(81)).count).toBe(2);
    // One character outside the set moves the whole text to UCS-2.
    expect(segments(`${'a'.repeat(70)}\u{1F600}`)).toMatchObject({ count: 2, encoding: 'ucs2' });
    expect(segments('a'.repeat(70)).count).toBe(1);
  });

  it('recognises a reply that asks to stop, in Spanish and English', () => {
    for (const yes of ['STOP', 'stop', ' Baja ', 'BAJA.', 'cancelar', 'Unsubscribe', 'parar'])
      expect(isOptOut(yes), yes).toBe(true);
    for (const no of ['hola', 'no puedo ahora, llámeme', 'gracias', 'stop calling me please'])
      expect(isOptOut(no), no).toBe(false);
  });

  it('writes a short message with the link and the way out', () => {
    const t = smsText('invitation', 'es', { link: 'https://x.org/t/c/abc', firstName: 'Ana' });
    expect(t).toContain('https://x.org/t/c/abc');
    expect(t).toContain('BAJA');
    expect(smsText('reminder', 'en', { link: 'https://x.org/t/c/abc' })).toContain('STOP');
  });
});

describe('Azure Communication Services adapter', () => {
  const key = Buffer.from('secret-key-0123456789').toString('base64');
  const conn = `endpoint=https://res.communication.azure.com/;accesskey=${key}`;
  const at = new Date('2026-11-03T10:00:00Z');

  it('signs the request as the service documents', async () => {
    const calls: { url: string; headers: Record<string, string>; body: string }[] = [];
    const sms = new AcsSms(
      conn,
      '+15555550100',
      async (url, init) => {
        calls.push({ url, headers: init.headers, body: init.body });
        return { ok: true, status: 202, json: async () => ({ value: [{ successful: true }] }) };
      },
      () => at,
    );
    await sms.send({ to: '+51987654321', text: 'Hola' });
    const c = calls[0]!;
    expect(c.url).toBe('https://res.communication.azure.com/sms?api-version=2021-03-07');
    expect(JSON.parse(c.body)).toMatchObject({
      from: '+15555550100',
      message: 'Hola',
      smsRecipients: [{ to: '+51987654321' }],
    });
    const hash = createHash('sha256').update(c.body).digest('base64');
    expect(c.headers['x-ms-content-sha256']).toBe(hash);
    const sig = createHmac('sha256', Buffer.from(key, 'base64'))
      .update(
        `POST\n/sms?api-version=2021-03-07\n${at.toUTCString()};res.communication.azure.com;${hash}`,
      )
      .digest('base64');
    expect(c.headers.authorization).toBe(
      `HMAC-SHA256 SignedHeaders=x-ms-date;host;x-ms-content-sha256&Signature=${sig}`,
    );
  });

  it('makes a retried message a repeatable request, so the service drops the repeat', async () => {
    const calls: Record<string, string>[] = [];
    const sms = new AcsSms(
      conn,
      '+15555550100',
      async (_url, init) => {
        calls.push(init.headers);
        return { ok: true, status: 202, json: async () => ({ value: [{ successful: true }] }) };
      },
      () => at,
    );
    const first = new Date('2026-11-03T09:58:00Z');
    const m = {
      to: '+51987654321',
      text: 'Hola',
      idempotencyKey: 'inv:abc:0:0',
      firstSentAt: first,
    };
    await sms.send(m);
    await sms.send(m);
    await sms.send({ ...m, idempotencyKey: 'inv:abc:0:1' });
    const id = calls[0]!['repeatability-request-id']!;
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(calls[1]!['repeatability-request-id']).toBe(id);
    expect(calls[0]!['repeatability-first-sent']).toBe('Tue, 03 Nov 2026 09:58:00 GMT');
    expect(calls[1]!['repeatability-first-sent']).toBe(calls[0]!['repeatability-first-sent']);
    // Another attempt (after a recorded failure) is a new request.
    expect(calls[2]!['repeatability-request-id']).not.toBe(id);
    expect(uuidFromKey('inv:abc:0:0')).toBe(id);
    // Without a key (a one-off message), none.
    await sms.send({ to: '+51987654321', text: 'x' });
    expect(calls[3]!['repeatability-request-id']).toBeUndefined();
  });

  it('fails when the service refuses the message or answers an error', async () => {
    const refused = new AcsSms(conn, '+1', async () => ({
      ok: true,
      status: 202,
      json: async () => ({
        value: [{ successful: false, httpStatusCode: 400, errorMessage: 'bad number' }],
      }),
    }));
    await expect(refused.send({ to: '+51987654321', text: 'x' })).rejects.toThrow(/bad number/);
    const down = new AcsSms(conn, '+1', async () => ({
      ok: false,
      status: 503,
      json: async () => ({}),
    }));
    await expect(down.send({ to: '+51987654321', text: 'x' })).rejects.toThrow(/503/);
    expect(() => new AcsSms('nonsense', '+1')).toThrow(/endpoint=/);
  });
});

describe('the SMTP Message-ID', () => {
  it('is the same for every send of one message, and does not show the key', () => {
    const a = messageIdOf('inv:abc:0', 'noreply@survey.example.org');
    expect(a).toMatch(/^<[0-9a-f]{40}@survey\.example\.org>$/);
    expect(messageIdOf('inv:abc:0', 'noreply@survey.example.org')).toBe(a);
    expect(messageIdOf('inv:abc:1', 'noreply@survey.example.org')).not.toBe(a);
    expect(a).not.toContain('abc');
    expect(messageIdOf('k', 'no-domain')).toMatch(/@wansurvey\.invalid>$/);
  });
});

describe('the console provider', () => {
  it('never logs a whole number, with or without the text', async () => {
    const spy = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      await new ConsoleSms(false).send({ to: '+51987654321', text: 'Hola Rosa' });
      await new ConsoleSms(true).send({ to: '+51987654321', text: 'Hola' });
      const lines = spy.mock.calls.map((c) => String(c[0]));
      expect(lines).toEqual(['To: +51••••21 (not sent: set SMS_PROVIDER)', 'To: +51••••21 | Hola']);
      expect(lines.join(' ')).not.toContain('987654');
    } finally {
      spy.mockRestore();
    }
  });

  it('does not count as sending in production, where a wave is refused', () => {
    expect(smsSends({ NODE_ENV: 'production', SMS_PROVIDER: 'console' })).toBe(false);
    expect(smsSends({ NODE_ENV: 'production', SMS_PROVIDER: 'acs' })).toBe(true);
    expect(smsSends({ NODE_ENV: 'development', SMS_PROVIDER: 'console' })).toBe(true);
  });
});
