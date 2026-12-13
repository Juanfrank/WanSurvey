import i18next from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS, AUDIT_PRESETS } from '../src/admin/audit-actions.js';
import {
  actionLabel,
  describeDetails,
  entryLabel,
  type DescribeContext,
} from '../src/admin/audit-details.js';

const ANA = '0b6f3c1e-1111-4a2b-8c3d-000000000001';
const PROJECT = '0b6f3c1e-2222-4a2b-8c3d-000000000002';

let c: DescribeContext;

beforeAll(async () => {
  // The setup has loaded the catalogue; only the language changes.
  await i18next.changeLanguage('es');
  const names = new Map([
    [ANA, 'Ana Pérez'],
    [PROJECT, 'Hogares 2026'],
  ]);
  c = {
    t: (k, o) => i18next.t(k, o ?? {}),
    name: (id) => names.get(id),
    date: (d) => d.toISOString().slice(0, 10),
  };
});

describe('audit log in words', () => {
  it('names every action in English and Spanish', async () => {
    for (const lng of ['en', 'es']) {
      await i18next.changeLanguage(lng);
      const t = (k: string, o?: { defaultValue?: string }) => i18next.t(k, o ?? {});
      const missing = AUDIT_ACTIONS.filter((a) => actionLabel(t, a) === a);
      expect(missing, lng).toEqual([]);
    }
    await i18next.changeLanguage('es');
  });

  it('says a project status change as what it did, and its values in words', () => {
    expect(entryLabel(c.t, 'project.updated', { status: 'archived' })).toBe('Archivó un proyecto');
    expect(entryLabel(c.t, 'project.updated', { status: 'closed' })).toBe('Cerró un proyecto');
    expect(entryLabel(c.t, 'project.updated', { name: 'Otro' })).toBe('Cambió un proyecto');
    expect(describeDetails('project.updated', { status: 'archived' }, c)).toEqual([
      { label: 'Estado', value: 'archivado' },
    ]);
    expect(describeDetails('project.opened_unready', { missing: ['settings', 'test'] }, c)).toEqual(
      [{ label: 'Pasos pendientes', value: 'Ajustes, Prueba' }],
    );
    expect(
      describeDetails('case.disposition_set', { disposition: 'COMPLETE' }, c)[0]!.value,
    ).not.toBe('COMPLETE');
  });

  it('quick filters only name actions the log records', () => {
    const known = new Set<string>(AUDIT_ACTIONS);
    for (const actions of Object.values(AUDIT_PRESETS))
      for (const a of actions) expect(known.has(a), a).toBe(true);
  });

  it('shows a role change as permissions added and removed', () => {
    const rows = describeDetails(
      'tenant.roles_updated',
      { before: {}, after: { reviewer: ['tenant.read', 'dashboards.read'] } },
      c,
    );
    const reviewer = rows.find((r) => r.label === 'Revisor');
    expect(reviewer?.value).toContain('+ Ver el tablero y los resultados');
    expect(reviewer?.value).toMatch(/− /);
  });

  it('leaves who sent a web survey to the author column, out of the details', () => {
    const rows = describeDetails(
      'interview.submitted',
      { caseId: null, disposition: 'COMPLETE', by: 'respondent' },
      c,
    );
    expect(rows.map((r) => r.label)).not.toContain('by');
    expect(rows.length).toBe(2);
  });

  it('names what a role opened to an external client, and whose cases were moved', () => {
    const rows = describeDetails(
      'user.role_changed',
      { external: true, opens: ['interviews.read_all', 'audio.listen'], reason: 'Auditoría' },
      c,
    );
    expect(rows.find((r) => r.label === 'Da acceso a')?.value).toBe(
      'Ver todas las entrevistas, Escuchar las grabaciones de entrevistas',
    );
    expect(
      describeDetails('cases.assigned', { to: ANA, from: { [ANA]: 3 }, count: 3 }, c),
    ).toContainEqual({ label: 'De', value: 'Ana Pérez: 3' });
  });

  it('says when a role change changed nothing', () => {
    expect(
      describeDetails('tenant.roles_updated', { before: {}, after: {} }, c).map((r) => r.value),
    ).toEqual(['sin cambios']);
  });

  it('shows changed fields before and after, and names ids', () => {
    const rows = describeDetails(
      'team.updated',
      { before: { name: 'Norte', leaderId: null }, after: { name: 'Sur', leaderId: ANA } },
      c,
    );
    expect(rows).toEqual([
      { label: 'Nombre', value: 'Norte → Sur' },
      { label: 'Responsable', value: '— → Ana Pérez' },
    ]);
  });

  it('describes a correction and a review decision', () => {
    expect(
      describeDetails(
        'interview.corrected',
        {
          variable: 'A2_AGE',
          reason: 'Typo',
          cleared: 0,
          projectId: PROJECT,
          externalId: 'HH0004',
        },
        c,
      ),
    ).toEqual([
      { label: 'Pregunta', value: 'A2_AGE' },
      { label: 'Motivo', value: 'Typo' },
      { label: 'Respuestas borradas', value: '0' },
      { label: 'Proyecto', value: 'Hogares 2026' },
      { label: 'Código del caso', value: 'HH0004' },
    ]);
    // The value before and after, under its question; none for a personal question.
    expect(
      describeDetails(
        'interview.corrected',
        { variable: 'A2_AGE', before: 77, after: 67, reason: 'Typo' },
        c,
      ),
    ).toEqual([
      { label: 'Pregunta', value: 'A2_AGE' },
      { label: 'Respuesta', value: '77 → 67' },
      { label: 'Motivo', value: 'Typo' },
    ]);
    expect(
      describeDetails(
        'interview.corrected',
        { variable: 'NAME', valuesWithheld: 'personal', reason: 'Typo' },
        c,
      ),
    ).toEqual([
      { label: 'Pregunta', value: 'NAME' },
      { label: 'Valores', value: 'no se copian: la pregunta tiene datos personales' },
      { label: 'Motivo', value: 'Typo' },
    ]);
    expect(describeDetails('interview.approved', { from: 'submitted', to: 'approved' }, c)).toEqual(
      [{ label: 'Estado', value: 'enviada → aprobada' }],
    );
  });

  it('describes a share-out: how many cases, how and to whom', () => {
    const rows = describeDetails(
      'cases.assigned',
      { distributed: true, method: 'even', perPerson: { [ANA]: 12 }, count: 12 },
      c,
    );
    expect(rows).toContainEqual({ label: 'Método', value: 'en partes iguales' });
    expect(rows).toContainEqual({ label: 'Por persona', value: 'Ana Pérez: 12' });
    expect(rows).toContainEqual({ label: 'Casos', value: '12' });
    expect(rows).toContainEqual({ label: 'Reparto', value: 'Sí' });
  });
});
