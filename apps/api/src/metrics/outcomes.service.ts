import { Injectable } from '@nestjs/common';
import { safeCell } from '@wansurvey/exporters';
import { DISPOSITIONS, type Disposition } from '@wansurvey/schema';
import { CasesService } from '../cases/cases.service.js';
import { finalDispositions } from '../cases/final-disposition.js';
import type { MetricsTx, OutcomeCase } from './metrics-repo.js';
import {
  addDisposition,
  allAaporRates,
  eligibilityRate,
  emptyCounts,
  type AaporCounts,
} from './metrics.js';

/** A case with its final disposition, as the rates and the disposition table count it. */
export interface CaseOutcome extends OutcomeCase {
  /** Closed: its disposition is final. Open: the one its history gives if it closed now. */
  final: boolean;
  aapor: string | null;
  group: string | null;
}

const known = (d: string | null): d is Disposition => !!d && Object.hasOwn(DISPOSITIONS, d);

/**
 * The AAPOR outcome rates of a project (RR1–RR6, COOP1–4, REF1–3, CON1–3) and its table of
 * final dispositions, one row per case (withdrawn cases are out of the sample). A closed case
 * counts with the disposition it closed with; one still open with the one `finalDisposition`
 * gives its history now (NOT_STARTED, 3.10, when nothing was tried), marked provisional, so the
 * figures during fieldwork are the ones the project would report if it closed today.
 */
@Injectable()
export class OutcomesService {
  constructor(private readonly cases: CasesService) {}

  async dispositions(t: MetricsTx, projectId: string): Promise<CaseOutcome[]> {
    const rows = await t.outcomeCases(projectId);
    const open = rows.filter((r) => r.status !== 'finalised').map((r) => r.id);
    const provisional = await finalDispositions(t.connection().tx, open, 'NOT_STARTED');
    return rows.map((r) => {
      const final = r.status === 'finalised';
      const disposition = final ? r.disposition : (provisional.get(r.id) ?? 'NOT_STARTED');
      const def = known(disposition) ? DISPOSITIONS[disposition] : null;
      return { ...r, final, disposition, aapor: def?.aapor ?? null, group: def?.group ?? null };
    });
  }

  async report(t: MetricsTx, projectId: string) {
    const settings = (await this.cases.settings(t, projectId)).outcomes;
    const cases = await this.dispositions(t, projectId);
    const counts = (list: CaseOutcome[]) => {
      const c = emptyCounts();
      for (const x of list) addDisposition(c, x.aapor);
      return c;
    };
    const overall = counts(cases);
    // One e for the whole project and its outreaches: a wave's few resolved cases would give a
    // noisy figure of its own.
    const { e, method } = eligibilityRate(overall, settings.eligibilityRate);
    const block = (list: CaseOutcome[], c: AaporCounts = counts(list)) => ({
      cases: list.length,
      open: list.filter((x) => !x.final).length,
      counts: c,
      rates: allAaporRates(c, e),
    });
    const byDisposition = new Map<string, { final: number; provisional: number }>();
    for (const x of cases) {
      const key = x.disposition ?? '';
      const n = byDisposition.get(key) ?? { final: 0, provisional: 0 };
      if (x.final) n.final++;
      else n.provisional++;
      byDisposition.set(key, n);
    }
    const waves = new Map<string, { name: string; list: CaseOutcome[] }>();
    for (const x of cases) {
      if (!x.waveId) continue;
      const w = waves.get(x.waveId) ?? { name: x.waveName ?? '', list: [] };
      w.list.push(x);
      waves.set(x.waveId, w);
    }
    return {
      projectId,
      thresholds: { completeShare: settings.completeShare, partialShare: settings.partialShare },
      eligibility: { e, method },
      ...block(cases, overall),
      dispositions: [...byDisposition]
        .map(([d, n]) => ({
          disposition: d || null,
          aapor: known(d) ? DISPOSITIONS[d].aapor : null,
          group: known(d) ? DISPOSITIONS[d].group : null,
          ...n,
        }))
        .sort((a, b) => (a.aapor ?? '9').localeCompare(b.aapor ?? '9', 'en', { numeric: true })),
      waves: [...waves].map(([id, w]) => ({ id, name: w.name, ...block(w.list) })),
    };
  }

  /** The table of final dispositions as CSV, one row per case. */
  async csv(t: MetricsTx, projectId: string) {
    const q = (v: string | number | null) =>
      v === null ? '' : typeof v === 'number' ? String(v) : `"${safeCell(v).replace(/"/g, '""')}"`;
    const lines = [
      'case_id,external_id,questionnaire_id,status,final,disposition,aapor,aapor_group,closure,attempts,wave,updated_at',
    ];
    for (const c of await this.dispositions(t, projectId))
      lines.push(
        [
          q(c.id),
          q(c.externalId),
          q(c.questionnaireId),
          q(c.status),
          c.final ? 1 : 0,
          q(c.disposition),
          q(c.aapor),
          q(c.group),
          q(c.closure),
          c.attempts,
          q(c.waveName),
          q(c.updatedAt.toISOString()),
        ].join(','),
      );
    return lines.join('\n') + '\n';
  }
}
