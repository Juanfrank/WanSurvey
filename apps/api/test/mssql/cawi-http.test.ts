import { createInterview, type CompiledQuestionnaire } from '@wansurvey/logic';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { isSealed } from '../../src/common/crypto.js';
import { contactSeal } from '../../src/common/keys.js';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CawiDispatch } from '../../src/cawi/cawi-dispatch.service.js';
import { LINK_DEFAULT_DAYS } from '../../src/cawi/cawi-waves.service.js';
import { WaveDispatcher } from '../../src/cawi/dispatcher.js';
import { resetConfigCache } from '../../src/config.js';
import { createQuestionnaire, get, patch, post, put } from './fixtures.js';
import {
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
  type Session,
} from './harness.js';

const definition = {
  id: 'WEB',
  title: { es: 'Web' },
  defaultLanguage: 'es',
  languages: ['es'],
  sections: [
    {
      id: 'S',
      title: { es: 'S' },
      items: [
        { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: { es: '¿Edad?' } },
        {
          kind: 'question',
          id: 'NAME',
          name: 'NAME',
          type: 'text',
          personal: true,
          text: { es: '¿Su nombre, {{case.first_name}}?' },
        },
      ],
    },
  ],
};
const SECRET = 'webhook-secret-1234567890';

/**
 * Web surveys by e-mail over HTTP on SQL Server: templates,
 * a wave sent in batches with reminders, tracking, the respondent resuming on another device,
 * bounces and unsubscribing, the open link, and links-only waves.
 */
describe.skipIf(!configured)('SQL Server: web surveys by e-mail over HTTP', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let qid: string;
  let pm: Session;
  let dispatcher: WaveDispatcher;

  beforeAll(async () => {
    process.env.MAIL_WEBHOOK_SECRET = SECRET;
    process.env.PUBLIC_URL = 'http://survey.test';
    resetConfigCache();
    t = await bootstrap();
    dispatcher = t.app.get(WaveDispatcher);
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    qid = await createQuestionnaire(t.owner, tenant.id, project, { definition, publish: true });
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
      tenant.slug,
    );
  });
  afterAll(async () => {
    delete process.env.MAIL_WEBHOOK_SECRET;
    delete process.env.PUBLIC_URL;
    resetConfigCache();
    await t?.close();
  });

  const api = () => request(t.app.getHttpServer());
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  /** Adds cases with an e-mail each. */
  async function addCases(
    n: number,
    prefix: string,
    extra: { consent?: Record<string, boolean> } = {},
  ) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = randomUUID();
      ids.push(id);
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status)
                VALUES (${id}, ${tenant.id}, ${project},
                  ${`${prefix}${String(i).padStart(4, '0')}`},
                  ${JSON.stringify({ first_name: `Ana${i}`, region: i % 3 })}, 'fresh')`.execute(
        t.owner,
      );
      await sql`INSERT INTO contacts (id, tenant_id, case_id, type, value, consent)
                VALUES (${randomUUID()}, ${tenant.id}, ${id}, 'email',
                  ${`${prefix.toLowerCase()}${i}@example.org`}, ${JSON.stringify(extra.consent ?? {})})`.execute(
        t.owner,
      );
    }
    return ids;
  }
  async function drain() {
    let total = 0;
    for (let i = 0; i < 20; i++) {
      const n = await dispatcher.tick();
      total += n;
      if (!n) break;
    }
    return total;
  }
  const tokenOf = (text: string) => text.match(/\/t\/c\/([A-Za-z0-9_-]+)/)![1]!;
  const mailsTo = (to: string) => t.mailer.sent.filter((m) => m.to === to);
  const ops = (s: ReturnType<typeof createInterview>) =>
    s.drainEvents().map((e, i) => ({
      seq: i + 1,
      kind: 'answer' as const,
      variable: e.key,
      oldValue: e.oldValue,
      newValue: e.newValue,
      at: new Date().toISOString(),
      source: e.source,
      reason: e.reason ?? null,
    }));

  it('words e-mails with checked placeholders, Spanish by default', async () => {
    const list = await get(pm, `/projects/${project}/email-templates`);
    expect(list.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'invitation', language: 'es', custom: false }),
      ]),
    );
    const bad = await put(pm, `/projects/${project}/email-templates`, {
      kind: 'invitation',
      language: 'es',
      subject: 'Hola',
      body: 'Hola {{foo}} {{link}}',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.problems).toEqual(['foo', 'missing:unsubscribe']);
    const ok = await put(pm, `/projects/${project}/email-templates`, {
      kind: 'invitation',
      language: 'es',
      subject: 'Encuesta para {{case.first_name}}',
      body: 'Hola {{case.first_name}}: {{link}}\nBaja: {{unsubscribe}}',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const again = await get(pm, `/projects/${project}/email-templates`);
    expect(
      again.body.find(
        (x: { kind: string; language: string }) => x.kind === 'invitation' && x.language === 'es',
      ),
    ).toMatchObject({ custom: true, subject: 'Encuesta para {{case.first_name}}' });
  });

  it('the default e-mail says who runs the survey and greets without a first name; a gap is said before sending', async () => {
    // A project of its own, its sample with "nombre" where the wording expects "first_name".
    const own = await createProject(t.owner, tenant.id);
    const ownQ = await createQuestionnaire(t.owner, tenant.id, own, { definition, publish: true });
    const manager = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: own }]),
      tenant.slug,
    );
    for (const [i, sample] of [
      { nombre: 'Rosa' },
      { nombre: 'Luis' },
      { first_name: 'Ana' },
    ].entries()) {
      const id = randomUUID();
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status)
                VALUES (${id}, ${tenant.id}, ${own}, ${`G${i}`}, ${JSON.stringify(sample)}, 'fresh')`.execute(
        t.owner,
      );
      await sql`INSERT INTO contacts (id, tenant_id, case_id, type, value, consent)
                VALUES (${randomUUID()}, ${tenant.id}, ${id}, 'email', ${`greet${i}@example.org`}, '{}')`.execute(
        t.owner,
      );
    }
    expect(
      (await patch(manager, `/projects/${own}`, { settings: { cawi: { lawfulBasis: 'consent' } } }))
        .status,
    ).toBe(200);
    const wave = await post(manager, `/projects/${own}/waves`, {
      name: 'Saludo',
      questionnaireId: ownQ,
      reminderDays: [],
    });
    // The default wording falls back to "participante": nothing is missing.
    const preview = await get(manager, `/projects/${own}/waves/${wave.body.id}/preview`);
    expect(preview.body.emptyFields).toEqual([]);
    // Wording of its own that uses a field two cases lack: the preview says which and how many.
    expect(
      (
        await put(manager, `/projects/${own}/email-templates`, {
          kind: 'invitation',
          language: 'es',
          subject: 'Encuesta',
          body: 'Hola {{case.first_name}}, {{case.nombre|vecino}}: {{link}}\nBaja: {{unsubscribe}}',
        })
      ).status,
    ).toBe(200);
    const gap = await get(manager, `/projects/${own}/waves/${wave.body.id}/preview`);
    expect(gap.body.emptyFields).toEqual([{ field: 'first_name', cases: 2 }]);
    // A fallback is only for a sample field.
    const bad = await put(manager, `/projects/${own}/email-templates`, {
      kind: 'invitation',
      language: 'es',
      subject: 'Encuesta',
      body: '{{link|x}} {{unsubscribe}}',
    });
    expect(bad.body.problems).toEqual(['link|x', 'missing:link']);
    // Back to the default wording, and sent: from the organisation, naming it and the project.
    await sql`DELETE FROM email_templates WHERE project_id = ${own}`.execute(t.owner);
    expect((await post(manager, `/projects/${own}/waves/${wave.body.id}/send`)).status).toBe(200);
    await drain();
    const [names] = await rows(
      sql`SELECT p.name AS project, t.name AS org FROM projects p JOIN tenants t ON t.id = p.tenant_id WHERE p.id = ${own}`,
    );
    const rosa = mailsTo('greet0@example.org')[0]!;
    expect(rosa.fromName).toBe(names!.org);
    expect(rosa.text).toMatch(/^Estimado\(a\) participante:/);
    expect(rosa.text).toContain(
      `${names!.org as string} le invita a participar en la encuesta «${names!.project as string}».`,
    );
    expect(mailsTo('greet2@example.org')[0]!.text).toMatch(/^Estimado\(a\) Ana:/);
  });

  it('sends a wave with reminders, resumes the respondent elsewhere, and tracks the funnel', async () => {
    const N = 40;
    const ids = await addCases(N, 'W');
    await addCases(1, 'OPT', { consent: { email: false } });
    await addCases(1, 'SUP');
    await sql`INSERT INTO suppressions (id, tenant_id, email, reason) VALUES (${randomUUID()}, ${tenant.id}, 'sup0@example.org', 'unsubscribe')`.execute(
      t.owner,
    );
    const wave = await post(pm, `/projects/${project}/waves`, {
      name: 'Primera ola',
      questionnaireId: qid,
      reminderDays: [3, 7],
      filter: 'case.region >= 0',
    });
    expect(wave.status, JSON.stringify(wave.body)).toBe(201);
    // Nothing goes out until the lawful basis is declared (W4).
    const blocked = await post(pm, `/projects/${project}/waves/${wave.body.id}/send`);
    expect(blocked.body.code).toBe('NO_LAWFUL_BASIS');
    const settings = await patch(pm, `/projects/${project}`, {
      // Opens are measured only when asked (off by default): this project asks.
      settings: {
        cawi: { lawfulBasis: 'consent', senderName: 'Encuesta de hogares', trackOpens: true },
      },
    });
    expect(settings.status, JSON.stringify(settings.body)).toBe(200);
    // Before sending, the preview says whom it reaches and whom it leaves out, the same counts
    // as the send, and queues nothing.
    const preview = await get(pm, `/projects/${project}/waves/${wave.body.id}/preview`);
    expect(preview.body, JSON.stringify(preview.body)).toEqual({
      channel: 'email',
      recipients: N,
      skipped: { noEmail: 0, suppressed: 1, optedOut: 1 },
      reminders: 2,
      emptyFields: [],
    });
    const sent = await post(pm, `/projects/${project}/waves/${wave.body.id}/send`);
    expect(sent.body, JSON.stringify(sent.body)).toEqual({
      queued: N,
      skipped: { noEmail: 0, suppressed: 1, optedOut: 1 },
    });
    expect((await post(pm, `/projects/${project}/waves/${wave.body.id}/send`)).status).toBe(409);

    t.mailer.sent.length = 0;
    expect(await drain()).toBe(N);
    expect(t.mailer.sent).toHaveLength(N);
    const first = mailsTo('w0@example.org')[0]!;
    expect(first.subject).toBe('Encuesta para Ana0');
    expect(first.fromName).toBe('Encuesta de hogares');
    expect(first.headers!['List-Unsubscribe']).toMatch(/^<http:\/\/survey\.test\/u\//);
    expect(first.html).toContain('/t/o/');
    expect(await drain()).toBe(0);

    // Open, click and start: the funnel moves.
    const token = tokenOf(first.text);
    // The open pixel and the unsubscribe link (fetched and logged by mail proxies and scanners)
    // do not carry the survey token, and what they carry opens no survey.
    const pixel = /\/t\/o\/([A-Za-z0-9_-]+)\.gif/.exec(first.html!)![1]!;
    expect(pixel).not.toContain(token);
    expect(first.html!.match(new RegExp(token, 'g'))).toHaveLength(2); // the survey link only
    // The whole unsubscribe token, even when it ends in - or _ (where \b would not match).
    expect(first.text).toMatch(/\/u\/[0-9a-f]{32}[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])/);
    expect(first.headers!['List-Unsubscribe']).not.toContain(token);
    expect((await api().get(`/api/v1/public/s/${pixel}?device=browser-phone-1`)).status).toBe(404);
    await api().get(`/api/v1/t/o/${pixel}.gif`).expect(200).expect('content-type', 'image/gif');
    const [seen] = await rows(
      sql`SELECT opened_at FROM invitations WHERE id = ${first.headers!['X-WanSurvey-Invitation']}`,
    );
    expect(seen!.opened_at).not.toBeNull();
    // E-mails sent before this change carry the token there: they keep working.
    await api().get(`/api/v1/t/o/${token}.gif`).expect(200).expect('content-type', 'image/gif');
    const click = await api().get(`/api/v1/t/c/${token}`).expect(302);
    expect(click.headers.location).toBe(`http://survey.test/s/${token}`);
    const opened = await api().get(`/api/v1/public/s/${token}?device=browser-phone-1`);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body.interview).toMatchObject({ mode: 'CAWI', language: 'es' });
    expect(opened.body.context.case.first_name).toBe('Ana0');

    // Answer one question, then resume on another device: the answer is there.
    const p = opened.body as {
      interview: { id: string; startedAt: string };
      compiled: CompiledQuestionnaire;
      context: { case: Record<string, unknown> };
    };
    const opts = {
      mode: 'CAWI' as const,
      language: 'es',
      seed: p.interview.id,
      now: () => new Date(p.interview.startedAt),
      context: { case: p.context.case },
    };
    const s = createInterview(p.compiled, opts);
    s.setAnswer('AGE', 41, 'respondent');
    s.next();
    const synced = await api()
      .post(`/api/v1/public/s/${token}/sync`)
      .send({ deviceId: 'browser-phone-1', ops: ops(s), state: s.state() });
    expect(synced.body.acks).toEqual({ [p.interview.id]: 1 });
    const resumed = await api().get(`/api/v1/public/s/${token}?device=browser-laptop-1`);
    expect(resumed.status).toBe(200);
    expect(resumed.body.interview.state.answers.AGE).toBe(41);
    expect(resumed.body.lastSeq).toBe(0);
    const s2 = createInterview(p.compiled, { ...opts, state: resumed.body.interview.state });
    expect(s2.currentKey()).toBe('NAME');
    s2.setAnswer('NAME', 'Ana', 'respondent');
    s2.next();
    const ops2 = ops(s2);
    const synced2 = await api()
      .post(`/api/v1/public/s/${token}/sync`)
      .send({ deviceId: 'browser-laptop-1', ops: ops2, state: s2.state() });
    expect(synced2.status, JSON.stringify(synced2.body)).toBe(200);
    const done = await api()
      .post(`/api/v1/public/s/${token}/submit`)
      .send({ deviceId: 'browser-laptop-1', seq: ops2.length, path: s2.pathKeys() });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    const [c0] = await rows(sql`SELECT status, disposition FROM cases WHERE id = ${ids[0]!}`);
    expect(c0).toMatchObject({ status: 'finalised', disposition: 'COMPLETE' });
    // The link now shows the survey as finished.
    const after = await api().get(`/api/v1/public/s/${token}?device=browser-laptop-1`);
    expect(after.body.interview.status).toBe('submitted');

    // Reminders after 3 days, not to the one who finished.
    await sql`UPDATE invitations SET sent_at = DATEADD(day, -4, SYSDATETIMEOFFSET()) WHERE wave_id = ${wave.body.id}`.execute(
      t.owner,
    );
    t.mailer.sent.length = 0;
    expect(await drain()).toBe(N - 1);
    expect(mailsTo('w0@example.org')).toHaveLength(0);
    expect(mailsTo('w1@example.org')[0]!.subject).toBe('Recordatorio: su opinión es importante');
    expect(await drain()).toBe(0);

    const waves = await get(pm, `/projects/${project}/waves`);
    const funnel = waves.body.find((w: { id: string }) => w.id === wave.body.id).funnel;
    expect(funnel).toMatchObject({
      total: N,
      sent: N,
      opened: 1,
      clicked: 1,
      started: 1,
      completed: 1,
      reminders: N - 1,
    });
  });

  it('bounces suppress the address and can move the case to telephone; unsubscribing too', async () => {
    const [a, b] = await addCases(2, 'B');
    const wave = await post(pm, `/projects/${project}/waves`, {
      name: 'Rebotes',
      questionnaireId: qid,
      filter: 'case.first_name == "Ana0" or case.first_name == "Ana1"',
      bouncesToCati: true,
    });
    // Only the two new cases are in this wave's rule among the not-yet-invited ones.
    expect((await post(pm, `/projects/${project}/waves/${wave.body.id}/send`)).status).toBe(200);
    t.mailer.sent.length = 0;
    await drain();
    const bMail = mailsTo('b0@example.org')[0]!;
    const invitationId = bMail.headers!['X-WanSurvey-Invitation']!;
    // Without the secret: refused.
    await api()
      .post('/api/v1/webhooks/mail')
      .send({ events: [{ invitationId, type: 'bounce', bounceType: 'hard' }] })
      .expect(401);
    const r = await api()
      .post('/api/v1/webhooks/mail')
      .set('x-webhook-secret', SECRET)
      .send({
        events: [
          { invitationId, type: 'bounce', bounceType: 'hard', reason: '550 no such user' },
          {
            invitationId: mailsTo('b1@example.org')[0]!.headers!['X-WanSurvey-Invitation'],
            type: 'delivered',
          },
        ],
      });
    expect(r.body, JSON.stringify(r.body)).toEqual({ applied: 2 });
    // Kept sealed (M11), found by its keyed hash.
    const [sup] = await rows(
      sql`SELECT reason, email FROM suppressions WHERE email_hash = ${contactSeal.hash('b0@example.org')}`,
    );
    expect(sup!.reason).toBe('hard_bounce');
    expect(isSealed(sup!.email as string)).toBe(true);
    const [inv] = await rows(
      sql`SELECT email FROM invitations WHERE email_hash = ${contactSeal.hash('b0@example.org')}`,
    );
    expect(isSealed(inv!.email as string)).toBe(true);
    const [ca] = await rows(
      sql`SELECT disposition, mode_preference, next_contact_at FROM cases WHERE id = ${a!}`,
    );
    expect(ca).toMatchObject({ disposition: 'EMAIL_BOUNCED', mode_preference: 'CATI' });
    expect(ca!.next_contact_at).not.toBeNull();
    const waves = await get(pm, `/projects/${project}/waves`);
    const funnel = waves.body.find((w: { id: string }) => w.id === wave.body.id).funnel;
    expect(funnel).toMatchObject({ bounced: 1, delivered: 1 });

    // The provider delivers the bounce again once the case has moved on (called, an appointment
    // tomorrow): nothing is applied twice (I8).
    const [{ bouncedAt }] = (await rows(
      sql`SELECT bounced_at AS bouncedAt FROM invitations WHERE id = ${invitationId}`,
    )) as [{ bouncedAt: Date }];
    await sql`UPDATE cases SET disposition = 'APPOINTMENT', next_contact_at = DATEADD(day, 1, SYSDATETIMEOFFSET())
      WHERE id = ${a!}`.execute(t.owner);
    const again = await api()
      .post('/api/v1/webhooks/mail')
      .set('x-webhook-secret', SECRET)
      .send({ events: [{ invitationId, type: 'bounce', bounceType: 'hard' }] });
    expect(again.body).toEqual({ applied: 0 });
    const [ca2] = await rows(sql`SELECT disposition, next_contact_at FROM cases WHERE id = ${a!}`);
    expect(ca2!.disposition).toBe('APPOINTMENT');
    expect((ca2!.next_contact_at as Date).getTime()).toBeGreaterThan(Date.now());
    const [inv2] = await rows(sql`SELECT bounced_at FROM invitations WHERE id = ${invitationId}`);
    expect(inv2!.bounced_at).toEqual(bouncedAt);
    const bouncedEvents = await rows(
      sql`SELECT id FROM case_events WHERE case_id = ${a!} AND type = 'email_bounced'`,
    );
    expect(bouncedEvents).toHaveLength(1);

    // Unsubscribe through the link in the e-mail.
    const unsub = mailsTo('b1@example.org')[0]!.text.match(/\/u\/([A-Za-z0-9_-]+)/)![1]!;
    const info = await api().get(`/api/v1/public/u/${unsub}`);
    expect(info.body).toEqual({ email: 'b1•••@example.org', unsubscribed: false });
    // Its identifier is checked (a made-up one finds nothing), opens no survey, and is not the
    // pixel's (each has its own key).
    const forged = unsub.slice(0, -1) + (unsub.endsWith('A') ? 'B' : 'A');
    expect((await api().get(`/api/v1/public/u/${forged}`)).status).toBe(404);
    expect((await api().get(`/api/v1/public/s/${unsub}?device=browser-x-1`)).status).toBe(404);
    const pixelOfB1 = /\/t\/o\/([A-Za-z0-9_-]+)\.gif/.exec(
      mailsTo('b1@example.org')[0]!.html!,
    )![1]!;
    expect((await api().get(`/api/v1/public/u/${pixelOfB1}`)).status).toBe(404);
    // An older e-mail's unsubscribe link (the survey token) still works.
    const older = tokenOf(mailsTo('b1@example.org')[0]!.text);
    expect((await api().get(`/api/v1/public/u/${older}`)).body).toEqual({
      email: 'b1•••@example.org',
      unsubscribed: false,
    });
    expect((await api().post(`/api/v1/public/u/${unsub}`)).status).toBe(200);
    // Unsubscribing again answers the same and records no second event (I14).
    expect((await api().post(`/api/v1/public/u/${unsub}`)).status).toBe(200);
    const unsubEvents = await rows(
      sql`SELECT id FROM case_events WHERE case_id = ${b!} AND type = 'unsubscribed'`,
    );
    expect(unsubEvents).toHaveLength(1);
    const [s2] = await rows(
      sql`SELECT reason FROM suppressions WHERE email_hash = ${contactSeal.hash('B1@example.org')}`,
    );
    expect(s2!.reason).toBe('unsubscribe');
    const sups = await get(pm, `/projects/${project}/suppressions`);
    expect(sups.body.map((x: { email: string }) => x.email)).toEqual(
      expect.arrayContaining(['b0@example.org', 'b1@example.org']),
    );
  });

  it('an open link starts anonymous interviews; unknown tokens are not found', async () => {
    const link = await put(pm, `/projects/${project}/open-link`, {
      active: true,
      questionnaireId: qid,
    });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    expect(link.body.link.url).toMatch(/^http:\/\/survey\.test\/o\//);
    const slug = link.body.link.slug as string;
    const start = await api().post(`/api/v1/public/o/${slug}/start`);
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const s = await api().get(`/api/v1/public/s/${start.body.token}?device=anon-browser-1`);
    expect(s.status).toBe(200);
    expect(s.body.context.case).toEqual({});
    await put(pm, `/projects/${project}/open-link`, { active: false });
    expect((await api().post(`/api/v1/public/o/${slug}/start`)).status).toBe(404);
    expect(
      (await api().get('/api/v1/public/s/not-a-real-token-at-all?device=anon-browser-1')).status,
    ).toBe(404);
  });

  it('a short link carries answers written as plain values, nothing visible in the address', async () => {
    const withParam = {
      ...definition,
      id: 'WEBP',
      sections: [
        {
          id: 'S',
          title: { es: 'S' },
          items: [
            {
              kind: 'question',
              id: 'NOMBRE',
              name: 'NOMBRE',
              type: 'text',
              urlParam: 'nombre',
              text: { es: '¿Y su nombre?' },
            },
            { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: { es: '¿Edad?' } },
          ],
        },
      ],
    };
    const q2 = await createQuestionnaire(t.owner, tenant.id, project, {
      definition: withParam,
      publish: true,
    });
    await put(pm, `/projects/${project}/open-link`, { active: true, questionnaireId: q2 });
    const bad = await post(pm, `/projects/${project}/open-link/prefilled`, {
      answers: { otro: 'x' },
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('nombre');
    const made = await post(pm, `/projects/${project}/open-link/prefilled`, {
      answers: { nombre: 'María José & Ñ' },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    expect(made.body.url).toMatch(/^http:\/\/survey\.test\/s\/[A-Za-z0-9_-]+$/);
    const token = (made.body.url as string).split('/s/')[1];
    const s = await api().get(`/api/v1/public/s/${token}?device=short-browser-1`);
    expect(s.status).toBe(200);
    expect(s.body.context.params).toEqual({ nombre: 'María José & Ñ' });
    // Another visit, even with another value in the address, keeps what the link had.
    const again = await api().get(`/api/v1/public/s/${token}?device=short-browser-2&nombre=Otro`);
    expect(again.body.context.params).toEqual({ nombre: 'María José & Ñ' });
    await put(pm, `/projects/${project}/open-link`, { active: false });
    expect(
      (await post(pm, `/projects/${project}/open-link/prefilled`, { answers: { nombre: 'x' } }))
        .status,
    ).toBe(409);
  });

  it('a new project starts with a retention period', async () => {
    const admin = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'admin' }]),
      tenant.slug,
    );
    const created = await post(admin, '/projects', {
      name: 'Retention default',
      code: `RET-${Date.now().toString(36)}`,
      modesEnabled: ['CAWI'],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.settings.retention.anonymiseAfterDays).toBe(365);
  });

  it('a links-only wave makes a personal link per case, e-mail or not, and sends nothing', async () => {
    const ids = await addCases(3, 'LNK');
    // One case without any e-mail still gets its link.
    await sql`DELETE FROM contacts WHERE case_id = ${ids[2]!}`.execute(t.owner);
    const w = await post(pm, `/projects/${project}/waves`, {
      name: 'Enlaces',
      questionnaireId: qid,
      channel: 'links',
    });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    const sentBefore = t.mailer.sent.length;
    const made = await post(pm, `/projects/${project}/waves/${w.body.id}/send`);
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ queued: 0 });
    expect(made.body.links).toBeGreaterThanOrEqual(3);
    await drain();
    expect(t.mailer.sent.length).toBe(sentBefore);
    const links = await get(pm, `/projects/${project}/waves/${w.body.id}/links`);
    expect(links.status).toBe(200);
    const mine = (links.body as { externalId: string; url: string; status: string }[]).filter((l) =>
      l.externalId.startsWith('LNK'),
    );
    expect(mine).toHaveLength(3);
    expect(mine[0]!.url).toMatch(/^http:\/\/survey\.test\/s\/[A-Za-z0-9_-]+$/);
    // The links open people's surveys: showing and downloading them is logged.
    await get(pm, `/projects/${project}/waves/${w.body.id}/links?for=download`);
    const logged = await rows(
      sql`SELECT action, details FROM audit_log WHERE target_id = ${w.body.id} AND action LIKE 'cawi.links_%' ORDER BY at, id`,
    );
    expect(logged.map((r) => r.action)).toEqual(['cawi.links_viewed', 'cawi.links_downloaded']);
    expect(JSON.parse(logged[1]!.details as string)).toMatchObject({ projectId: project });
    // The link opens the survey for its own case.
    const token = mine[2]!.url.split('/s/')[1]!;
    const s = await api().get(`/api/v1/public/s/${token}?device=link-browser-1`);
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.context.case).toMatchObject({ first_name: 'Ana2' });
    const again = await get(pm, `/projects/${project}/waves/${w.body.id}/links`);
    expect(
      (again.body as { externalId: string; status: string }[]).find(
        (l) => l.externalId === mine[2]!.externalId,
      )!.status,
    ).toBe('started');
  });

  it("a wave's links are read a page at a time, after the last one read (L18)", async () => {
    await addCases(3, 'PGL');
    const w = await post(pm, `/projects/${project}/waves`, {
      name: 'Enlaces por páginas',
      questionnaireId: qid,
      channel: 'links',
    });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    await post(pm, `/projects/${project}/waves/${w.body.id}/send`);
    type L = { id: string; externalId: string };
    const base = `/projects/${project}/waves/${w.body.id}/links`;
    const whole = (await get(pm, `${base}?limit=1000`)).body as L[];
    expect(whole.length).toBeGreaterThanOrEqual(3);
    // Two at a time, each page after the last link of the one before: the same links, in order.
    const paged: L[] = [];
    for (let after: L | null = null; ;) {
      const q: string = after
        ? `&afterExternalId=${encodeURIComponent(after.externalId)}&afterId=${after.id}`
        : '';
      const page = await get(pm, `${base}?limit=2${q}`);
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      const got = page.body as L[];
      paged.push(...got);
      if (got.length < 2) break;
      after = got[got.length - 1]!;
    }
    expect(paged.map((l) => l.id)).toEqual(whole.map((l) => l.id));
    // Too many at once, or half a cursor, is refused.
    expect((await get(pm, `${base}?limit=1001`)).status).toBe(400);
    expect((await get(pm, `${base}?afterExternalId=PGL1`)).status).toBe(400);
  });

  it('personal links expire with their outreach or one by one, and can be revoked', async () => {
    await addCases(3, 'EXP');
    // Without an end date, an outreach's links expire LINK_DEFAULT_DAYS after it (not never).
    const plain = await post(pm, `/projects/${project}/waves`, {
      name: 'Sin fecha',
      questionnaireId: qid,
      channel: 'links',
    });
    expect(plain.status).toBe(201);
    const days = (new Date(plain.body.linksExpireAt).getTime() - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(LINK_DEFAULT_DAYS - 1);
    expect(days).toBeLessThanOrEqual(LINK_DEFAULT_DAYS);
    // An end date already past is refused: the links would open nothing.
    const late = await post(pm, `/projects/${project}/waves`, {
      name: 'Tarde',
      questionnaireId: qid,
      channel: 'links',
      linksExpireAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    expect(late.status).toBe(400);
    expect(late.body).toMatchObject({ code: 'LINKS_EXPIRY_PAST' });
    const until = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const w = await post(pm, `/projects/${project}/waves`, {
      name: 'Con vencimiento',
      questionnaireId: qid,
      channel: 'links',
      linksExpireAt: until,
    });
    expect(w.status, JSON.stringify(w.body)).toBe(201);
    expect(new Date(w.body.linksExpireAt).toISOString()).toBe(until);
    expect((await post(pm, `/projects/${project}/waves/${w.body.id}/send`)).status).toBe(200);
    type Link = { id: string; externalId: string; url: string; status: string; expiresAt: string };
    const list = async () =>
      ((await get(pm, `/projects/${project}/waves/${w.body.id}/links`)).body as Link[]).filter(
        (l) => l.externalId.startsWith('EXP'),
      );
    const [a, b, c] = await list();
    // Each link takes the outreach's end date.
    expect(new Date(a!.expiresAt).toISOString()).toBe(until);
    const open = (l: Link, device: string) =>
      api().get(`/api/v1/public/s/${l.url.split('/s/')[1]!}?device=${device}`);

    // One link gets an earlier date, already past: it no longer opens the survey.
    const past = new Date(Date.now() - 60_000).toISOString();
    const set = await patch(pm, `/projects/${project}/waves/${w.body.id}/links/${a!.id}`, {
      expiresAt: past,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const expired = await open(a!, 'exp-browser-1');
    expect(expired.status).toBe(410);
    expect(expired.body).toMatchObject({ code: 'LINK_EXPIRED' });

    // Another is started, then revoked: neither opening nor sending answers works afterwards.
    expect((await open(b!, 'exp-browser-2')).status).toBe(200);
    const revoked = await post(pm, `/projects/${project}/waves/${w.body.id}/links/${b!.id}/revoke`);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    const gone = await open(b!, 'exp-browser-2');
    expect(gone.status).toBe(410);
    expect(gone.body).toMatchObject({ code: 'LINK_REVOKED' });

    // The third, untouched, still opens.
    expect((await open(c!, 'exp-browser-3')).status).toBe(200);
    const after = await list();
    expect(after.map((l) => l.status)).toEqual(['expired', 'revoked', 'started']);
    // A link of another outreach is not found through this one.
    expect(
      (await post(pm, `/projects/${project}/waves/${randomUUID()}/links/${c!.id}/revoke`)).status,
    ).toBe(404);
    const logged = await rows(
      sql`SELECT action FROM audit_log WHERE target_id IN (${a!.id}, ${b!.id}) ORDER BY at, id`,
    );
    expect(logged.map((r) => r.action)).toEqual(['cawi.link_expiry_set', 'cawi.link_revoked']);
  });

  describe('dispatchers that overlap (I2)', () => {
    /** Cases of a lot of their own, with an e-mail each, and a wave sent to them. */
    async function lot(name: string, n: number) {
      for (let i = 0; i < n; i++) {
        const id = randomUUID();
        await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status)
                  VALUES (${id}, ${tenant.id}, ${project}, ${`${name}-${i}`},
                    ${JSON.stringify({ first_name: `${name}${i}`, lot: name })}, 'fresh')`.execute(
          t.owner,
        );
        await sql`INSERT INTO contacts (id, tenant_id, case_id, type, value, consent)
                  VALUES (${randomUUID()}, ${tenant.id}, ${id}, 'email',
                    ${`${name.toLowerCase()}${i}@example.org`}, '{}')`.execute(t.owner);
      }
      const w = await post(pm, `/projects/${project}/waves`, {
        name: `Lote ${name}`,
        questionnaireId: qid,
        filter: `case.lot == "${name}"`,
      });
      expect(w.status, JSON.stringify(w.body)).toBe(201);
      const s = await post(pm, `/projects/${project}/waves/${w.body.id}/send`);
      expect(s.body.queued, JSON.stringify(s.body)).toBe(n);
      return w.body.id as string;
    }
    const invitations = (wave: string) =>
      rows(
        sql`SELECT id, status, sent_at, send_attempts, last_error, lease_until, lease_owner, send_started_at
            FROM invitations WHERE wave_id = ${wave}`,
      );
    /** A mail server that keeps every message (no dedupe) and can be made slow or failing. */
    function stubMailer(hold: (to: string) => Promise<void> | null = () => null) {
      const sent: string[] = [];
      const original = t.mailer.send;
      t.mailer.send = async (m) => {
        sent.push(m.to);
        const wait = hold(m.to);
        if (wait) await wait;
      };
      return { sent, restore: () => (t.mailer.send = original) };
    }
    const until = async (done: () => boolean) => {
      for (let i = 0; i < 500 && !done(); i++) await new Promise((ok) => setTimeout(ok, 10));
    };
    const count = (xs: string[]) =>
      xs.reduce<Record<string, number>>((acc, x) => ({ ...acc, [x]: (acc[x] ?? 0) + 1 }), {});

    it('two dispatchers racing on the same invitations send each once', async () => {
      const wave = await lot('RACE', 6);
      const mail = stubMailer(() => new Promise((ok) => setTimeout(ok, 20)));
      try {
        const cawi = t.app.get(CawiDispatch);
        await Promise.all([cawi.dispatch(tenant.id), cawi.dispatch(tenant.id)]);
        const mine = mail.sent.filter((to) => to.startsWith('race'));
        expect(mine).toHaveLength(6);
        expect(Object.values(count(mine))).toEqual([1, 1, 1, 1, 1, 1]);
      } finally {
        mail.restore();
      }
      for (const r of await invitations(wave))
        expect(r).toMatchObject({ status: 'sent', lease_owner: null, send_started_at: null });
    });

    it('a lease that ran out mid-batch is not sent by its old owner, nor recorded by it', async () => {
      const wave = await lot('SLOW', 4);
      let open!: () => void;
      const gate = new Promise<void>((ok) => (open = ok));
      let first: string | null = null;
      const mail = stubMailer((to) => {
        if (!to.startsWith('slow') || first) return null;
        first = to;
        return gate;
      });
      try {
        const cawi = t.app.get(CawiDispatch);
        const now = new Date();
        // A takes the batch, and its first send hangs.
        const a = cawi.dispatch(tenant.id, now);
        await until(() => first !== null);
        // Eleven minutes later (A's leases have run out) B takes them all and sends them.
        await cawi.dispatch(tenant.id, new Date(now.getTime() + 11 * 60_000));
        expect(mail.sent.filter((to) => to.startsWith('slow'))).toHaveLength(5);
        // A's send comes back: it records nothing, and sends none of the others.
        open();
        await a;
        const mine = count(mail.sent.filter((to) => to.startsWith('slow')));
        expect(Object.keys(mine)).toHaveLength(4);
        // Only the message in flight when the lease ran out went twice.
        expect(mine[first!]).toBe(2);
        expect(Object.values(mine).filter((n) => n === 1)).toHaveLength(3);
      } finally {
        mail.restore();
      }
      for (const r of await invitations(wave))
        expect(r).toMatchObject({ status: 'sent', lease_owner: null, send_attempts: 0 });
    });

    it('a bounce that arrives during the send is not overwritten by the late "sent"', async () => {
      const wave = await lot('BNC', 1);
      const [inv] = await invitations(wave);
      let open!: () => void;
      const gate = new Promise<void>((ok) => (open = ok));
      let held = false;
      const mail = stubMailer((to) => {
        if (!to.startsWith('bnc')) return null;
        held = true;
        return gate;
      });
      try {
        const sending = t.app.get(CawiDispatch).dispatch(tenant.id);
        await until(() => held);
        const r = await api()
          .post('/api/v1/webhooks/mail')
          .set('x-webhook-secret', SECRET)
          .send({
            events: [
              {
                invitationId: (inv!.id as string).toLowerCase(),
                type: 'bounce',
                bounceType: 'hard',
              },
            ],
          });
        expect(r.body).toEqual({ applied: 1 });
        open();
        await sending;
      } finally {
        mail.restore();
      }
      const [after] = await invitations(wave);
      expect(after).toMatchObject({ status: 'bounced', sent_at: null, lease_owner: null });
    });

    it('a failed send is counted in the database and its lease let go', async () => {
      const wave = await lot('FAILS', 1);
      const original = t.mailer.send;
      t.mailer.send = async (m) => {
        if (m.to.startsWith('fails')) throw new Error('421 try later');
        return original.call(t.mailer, m);
      };
      try {
        await t.app.get(CawiDispatch).dispatch(tenant.id);
        await t.app.get(CawiDispatch).dispatch(tenant.id);
      } finally {
        t.mailer.send = original;
      }
      const [r] = await invitations(wave);
      expect(r).toMatchObject({
        status: 'queued',
        send_attempts: 2,
        last_error: '421 try later',
        lease_until: null,
        lease_owner: null,
        send_started_at: null,
      });
      // Put aside: a dispatcher of another test file (same database) would send it.
      await sql`UPDATE invitations SET status = 'failed' WHERE wave_id = ${wave}`.execute(t.owner);
    });
  });
});
