import {
  own,
  questionOptions,
  type CompiledNode,
  type CompiledQuestionnaire,
} from '@wansurvey/logic';
import type { Question, Roster, Section, StaticText } from '@wansurvey/schema';
import { SKIP_END, SKIP_END_ROW } from '@wansurvey/schema/constants';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { describeCondition, type DescribeContext } from './describe.js';
import { RENDERER_NS } from './i18n.js';
import { pick } from './text.js';

export interface PaperFormProps {
  compiled: CompiledQuestionnaire;
  lang: string;
  /** The organisation's regional format (BCP 47), for the decimal mark; the language's if left out. */
  formatLocale?: string | null;
  /** The form's id when printed for a case: it marks where each form starts and ends. */
  formId?: string;
  /** The case the form is printed for, to fill its data into the texts. */
  context?: PaperContext;
}

/** What the printed form may know: the case's sample data and the respondent's name. */
export interface PaperContext {
  case?: Record<string, unknown>;
  respondent?: Record<string, unknown>;
}

/**
 * Pipes on paper: case data and the respondent's name are filled in when the form is printed
 * for a case; answers are not known yet, so they become a line to read the answer from
 * (or the `default` text when there is one). Conditional text shows both forms.
 */
export function paperText(src: string, ctx: PaperContext = {}): string {
  return src
    .replace(/\{\{#if [^}]*\}\}([\s\S]*?)\{\{else\}\}([\s\S]*?)\{\{\/if\}\}/g, '[$1 / $2]')
    .replace(/\{\{#if [^}]*\}\}([\s\S]*?)\{\{\/if\}\}/g, '[$1]')
    .replace(/\{\{([^{}|]+)(\|[^{}]*)?\}\}/g, (_m, raw: string, filters?: string) => {
      const [scope, ...path] = raw.trim().split('.');
      const from =
        scope === 'case' ? ctx.case : scope === 'respondent' ? ctx.respondent : undefined;
      const [field, ...deeper] = path;
      const v = from && field !== undefined && !deeper.length ? from[field] : undefined;
      if (v !== undefined && v !== null && v !== '' && v !== '•••') return String(v);
      const fallback = /\|\s*default\s*:\s*(?:"([^"]*)"|'([^']*)')/.exec(filters ?? '');
      return fallback ? (fallback[1] ?? fallback[2] ?? '') : '________';
    });
}

/**
 * The questionnaire as a printable paper form (PAPI): numbered questions, codes beside
 * options, routing printed as instructions, rosters repeated.
 */
export function PaperForm({ compiled, lang, formatLocale, context = {}, formId }: PaperFormProps) {
  // Every text on the form, in its language and with its pipes made printable.
  const tx = (text: Parameters<typeof pick>[0], l: string) => {
    const v = pick(text, l, compiled.questionnaire.defaultLanguage);
    return v === undefined ? v : paperText(v, context);
  };
  const { t } = useTranslation(RENDERER_NS);
  const q = compiled.questionnaire;

  // Paper numbers in document order, for questions visible in PAPI.
  const numbers = new Map<string, string>();
  let n = 0;
  for (const node of compiled.nodes) {
    if (node.kind !== 'question') continue;
    if ((node.def as Question).variants?.PAPI?.visibleInMode === false) continue;
    numbers.set(node.id, `Q${++n}`);
  }
  const numberOfVar = (name: string) => {
    const info = own(compiled.vars, name);
    const node = info && compiled.nodes[info.node];
    return node ? (numbers.get(node.id) ?? name) : name;
  };

  const ctx: DescribeContext = {
    ref: numberOfVar,
    label: (name, code) => {
      const info = own(compiled.vars, name);
      const node = info?.kind === 'question' ? compiled.nodes[info.node] : undefined;
      if (!node) return null;
      const def = node.def as Question;
      const o = questionOptions(def, q).find((x) => String(x.code) === String(code));
      return o ? (tx(o.label, lang) ?? null) : null;
    },
    t: (key, vars) => t(key, vars),
  };

  const targetText = (target: number | string | null): string => {
    if (target === SKIP_END) return t('paper.toEnd');
    if (target === SKIP_END_ROW) return t('paper.endOfRow');
    const node = typeof target === 'number' ? compiled.nodes[target] : undefined;
    if (!node) return '?';
    if (node.kind === 'question') return numbers.get(node.id) ?? node.id;
    if (node.kind === 'section') return tx((node.def as Section).title, lang) ?? node.id;
    // Block/roster: its first question.
    for (const x of compiled.nodes.slice(node.index, node.end + 1)) {
      const number = numbers.get(x.id);
      if (number) return number;
    }
    return node.id;
  };

  const specialCodes = Object.entries(q.settings.specialCodes).filter(
    ([kind, cfg]) => kind !== 'NA' && cfg.offeredIn.includes('PAPI'),
  );

  const routing = (node: CompiledNode) => (
    <>
      {node.skips.map((s, i) =>
        s.expr.ast ? (
          <p key={`s${i}`} className="paper-route font-semibold">
            {/* "pase al final", not "pase a el final". */}
            {s.target === SKIP_END
              ? t('paper.ifGoToEnd', { condition: describeCondition(s.expr.ast, ctx) })
              : t('paper.ifGoTo', {
                  condition: describeCondition(s.expr.ast, ctx),
                  target: targetText(s.target),
                })}
          </p>
        ) : null,
      )}
      {node.endIf.map((e, i) =>
        e.expr.ast ? (
          <p key={`e${i}`} className="paper-route font-semibold">
            {t('paper.ifEnd', {
              condition: describeCondition(e.expr.ast, ctx),
              // The outcome's name, not its internal code (REFUSAL).
              disposition: t(`disposition.${e.disposition}`, { defaultValue: e.disposition }),
            })}
          </p>
        ) : null,
      )}
    </>
  );

  const askIf = (node: CompiledNode) =>
    node.showIf?.ast ? (
      <p className="paper-askif italic">
        {t('paper.askIf', { condition: describeCondition(node.showIf.ast, ctx) })}
      </p>
    ) : null;

  // Character boxes (one character each, for ICR) and circles to fill (OMR).
  const boxes = (count: number, label: string, caption?: string) => (
    <span className="inline-flex flex-col items-center gap-0.5">
      <span className="paper-boxes inline-flex flex-wrap" role="img" aria-label={label}>
        {Array.from({ length: count }, (_, i) => (
          <span
            key={i}
            className="-ml-px inline-block h-8 w-7 border border-slate-900 first:ml-0"
          />
        ))}
      </span>
      {caption ? <span className="text-[10px] uppercase tracking-wide">{caption}</span> : null}
    </span>
  );
  const bubble = (label: string) => (
    <span
      role="img"
      aria-label={label}
      className="paper-bubble inline-block size-4 shrink-0 rounded-full border-[1.5px] border-slate-900"
    />
  );
  const dateBoxes = (approx: boolean) => (
    <span className="inline-flex flex-wrap items-start gap-2">
      {boxes(2, t('paper.day'), t('paper.day'))}
      <span className="pt-1.5">/</span>
      {boxes(2, t('paper.month'), t('paper.month'))}
      <span className="pt-1.5">/</span>
      {boxes(4, t('paper.year'), t('paper.year'))}
      {approx ? <span className="pt-1.5 text-xs italic">({t('paper.approx')})</span> : null}
    </span>
  );
  const timeBoxes = () => (
    <span className="inline-flex items-start gap-2">
      {boxes(2, t('paper.hours'), t('paper.hours'))}
      <span className="pt-1.5">:</span>
      {boxes(2, t('paper.minutes'), t('paper.minutes'))}
    </span>
  );

  // Grids go to an annex on a separate sheet (table 1, 2…), so the form and the table can be
  // held at once; the form says which table.
  const annex = compiled.nodes.filter(
    (x) =>
      x.kind === 'question' &&
      (x.def as Question).type === 'grid' &&
      (x.def as Question).variants?.PAPI?.visibleInMode !== false,
  );
  const tableOf = new Map(annex.map((x, i) => [x.id, i + 1]));

  const answerArea = (def: Question): ReactNode => {
    const options = questionOptions(def, q);
    const layout = def.variants?.PAPI?.printLayout;
    const optionList = (hint: string) => (
      <>
        <p className="text-sm italic">{hint}</p>
        <ul
          className="paper-options ml-4 grid gap-x-6 gap-y-1"
          style={{ gridTemplateColumns: `repeat(${layout?.columns ?? 1}, minmax(0, 1fr))` }}
        >
          {options.map((o) => (
            <li key={String(o.code)} className="flex items-center gap-3">
              {bubble(`${o.code} ${tx(o.label, lang) ?? ''}`)}
              <span className="w-8 text-right font-mono font-semibold">{o.code}</span>
              <span>{tx(o.label, lang)}</span>
              {o.otherSpecify ? (
                <span className="flex-1 border-b border-dotted border-slate-800" />
              ) : null}
            </li>
          ))}
        </ul>
      </>
    );
    // Boxes: as set for paper, else enough for the maximum; decimals likewise (0: none).
    const numberBoxes = () => {
      const digits =
        layout?.boxes ?? Math.max(2, String(Math.trunc(Math.abs(def.max ?? 9999))).length);
      const decimals = layout?.decimals ?? def.decimals ?? 0;
      return (
        <p className="flex items-center gap-2">
          {boxes(digits, t('paper.writeNumber'))}
          {decimals ? (
            <>
              <span className="text-xl font-bold">
                {(1.5).toLocaleString(formatLocale ?? lang).charAt(1)}
              </span>
              {boxes(decimals, t('paper.writeNumber'))}
            </>
          ) : null}
          {def.unit ? <span>{tx(def.unit, lang)}</span> : null}
        </p>
      );
    };
    switch (def.type) {
      case 'single':
      case 'yesno':
        return optionList(t('paper.selectOne'));
      case 'multi':
        return optionList(t('paper.selectAll'));
      case 'numeric':
        return numberBoxes();
      case 'text':
        // Formatted texts (phone, e-mail) and texts with a set number of boxes get one box per
        // character; open answers keep lines (they are read by people, not machines).
        if (def.format === 'phone' || def.format === 'email' || layout?.boxes)
          return (
            <p className="flex flex-wrap items-center gap-2">
              {def.format ? <span className="text-sm">{t(`paper.${def.format}`)}:</span> : null}
              {boxes(layout?.boxes ?? (def.format === 'phone' ? 10 : 30), t('paper.writeIn'))}
            </p>
          );
        return (
          <div aria-label={t('paper.writeIn')} role="img" className="flex flex-col gap-5 pt-3">
            {Array.from({ length: (def.maxLength ?? 0) > 120 ? 3 : 1 }, (_, i) => (
              <span key={i} className="block border-b border-slate-800" />
            ))}
          </div>
        );
      case 'date':
        return dateBoxes(def.approximateDate === true);
      case 'datetime':
        return (
          <span className="inline-flex flex-wrap items-start gap-6">
            {dateBoxes(false)}
            {timeBoxes()}
          </span>
        );
      case 'time':
        return timeBoxes();
      case 'scale': {
        // A scale without its points (the schema allows it) takes a number, as the engine checks it.
        const s = def.scale;
        if (!s) return numberBoxes();
        const points: number[] = [];
        for (
          let v = s.min;
          v <= s.max;
          v += s.step ?? (s.style === 'slider' ? Math.max(1, (s.max - s.min) / 10) : 1)
        ) {
          points.push(Math.round(v));
        }
        // Equal columns over the full width, so the ends sit under their labels.
        return (
          <div>
            <div
              className="grid font-mono font-semibold"
              style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
            >
              {points.map((v) => (
                <span key={v} className="flex flex-col items-center gap-1">
                  <span>{v}</span>
                  {bubble(String(v))}
                </span>
              ))}
            </div>
            <p className="flex justify-between text-sm">
              <span>{tx(s.minLabel, lang)}</span>
              <span className="text-right">{tx(s.maxLabel, lang)}</span>
            </p>
          </div>
        );
      }
      case 'grid':
        return (
          <p className="font-semibold" data-annex-ref={tableOf.get(def.id)}>
            ☞ {t('paper.seeAnnex', { n: tableOf.get(def.id) })}
          </p>
        );
      case 'ranking':
        return (
          <>
            <p className="text-sm italic">{t('paper.rankHint')}</p>
            <ul className="ml-4">
              {options.map((o) => (
                <li key={String(o.code)} className="flex items-center gap-3">
                  {boxes(1, t('paper.writeNumber'))}
                  <span>{tx(o.label, lang)}</span>
                </li>
              ))}
            </ul>
          </>
        );
    }
  };

  const renderNode = (index: number): ReactNode => {
    const node = compiled.nodes[index];
    if (!node) return null;
    switch (node.kind) {
      case 'section': {
        const def = node.def as Section;
        return (
          <section key={node.id} className="paper-section flex flex-col gap-5">
            <h2 className="border-b-2 border-slate-800 pb-1 text-xl font-bold">
              {tx(def.title, lang)}
            </h2>
            {askIf(node)}
            {node.children.map(renderNode)}
          </section>
        );
      }
      case 'block':
        return (
          <div key={node.id} className="flex flex-col gap-5">
            {askIf(node)}
            {node.children.map(renderNode)}
          </div>
        );
      case 'roster': {
        const def = node.def as Roster;
        const rows = def.count.type === 'fixed' ? def.count.n : Math.min(def.count.max ?? 10, 10);
        const childQs = compiled.nodes
          .slice(node.index + 1, node.end + 1)
          .filter(
            (x) => x.kind === 'question' && x.rosterChain.at(-1) === def.name && numbers.has(x.id),
          );
        return (
          <div
            key={node.id}
            className="paper-roster flex flex-col gap-4 rounded border-2 border-slate-800 p-3"
          >
            <h3 className="font-bold">{tx(def.title, lang) ?? def.name}</h3>
            {askIf(node)}
            <p className="text-sm italic">{t('paper.rosterRows', { n: String(rows) })}</p>
            {node.children.map(renderNode)}
            <table className="border-collapse text-sm">
              <thead>
                <tr>
                  <th scope="col" className="border border-slate-800 px-2 py-1">
                    #
                  </th>
                  {childQs.map((c) => (
                    <th key={c.id} scope="col" className="border border-slate-800 px-2 py-1">
                      {numbers.get(c.id)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: rows }, (_, r) => (
                  <tr key={r}>
                    <th scope="row" className="border border-slate-800 px-2 py-1">
                      {r + 1}
                    </th>
                    {childQs.map((c) => (
                      <td key={c.id} className="h-8 min-w-16 border border-slate-800" />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
      case 'question': {
        const def = node.def as Question;
        if (def.variants?.PAPI?.visibleInMode === false) return null;
        const variant = def.variants?.PAPI;
        const text = tx(variant?.text ?? def.text, lang) ?? '';
        const instruction = tx(variant?.interviewerInstruction, lang);
        return (
          <div
            key={node.id}
            className="paper-question flex gap-3 break-inside-avoid"
            data-paper-q={numbers.get(node.id)}
          >
            {/* An anchor for scanners: a solid mark at each question, with its number and the
                variable it fills, so every answer is read into the right place. */}
            <span className="flex w-16 shrink-0 flex-col items-start gap-0.5">
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="paper-anchor inline-block h-3.5 w-2 bg-slate-950" />
                <span className="font-bold">{numbers.get(node.id)}</span>
              </span>
              <span className="paper-var font-mono text-[9px] tracking-tight text-slate-700">
                {def.name}
              </span>
            </span>
            <div className="flex flex-1 flex-col gap-2">
              {askIf(node)}
              <p className="font-medium">{paperText(text, context)}</p>
              {instruction ? (
                <p className="text-sm font-semibold uppercase">{instruction}</p>
              ) : null}
              {answerArea(def)}
              {(() => {
                const offered = specialCodes.filter(
                  ([kind]) =>
                    !(kind === 'DK' && def.allowDK === false) &&
                    !(kind === 'RF' && def.allowRefused === false),
                );
                // Special answers are filled like any answer: a circle, in the same column.
                return offered.length ? (
                  <ul className="paper-special ml-4 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                    {offered.map(([kind, cfg]) => (
                      <li key={kind} className="flex items-center gap-3" data-special={kind}>
                        {bubble(`${cfg.code} ${tx(cfg.label, lang) ?? ''}`)}
                        <span className="w-8 text-right font-mono font-semibold">{cfg.code}</span>
                        <span>{tx(cfg.label, lang)}</span>
                      </li>
                    ))}
                  </ul>
                ) : null;
              })()}
              {routing(node)}
            </div>
          </div>
        );
      }
      case 'static': {
        const def = node.def as StaticText;
        const text = tx(def.variants?.PAPI?.text ?? def.text, lang) ?? '';
        return (
          <p key={node.id} className="paper-static italic">
            {paperText(text, context)}
          </p>
        );
      }
      case 'pagebreak':
        return <hr key={node.id} className="paper-pagebreak break-after-page border-dashed" />;
      default:
        return null;
    }
  };

  const gridTable = (node: CompiledNode) => {
    const def = node.def as Question;
    const options = questionOptions(def, q);
    return (
      <section
        key={node.id}
        className="paper-annex-table flex break-inside-avoid flex-col gap-2"
        data-annex={tableOf.get(node.id)}
      >
        <h3 className="font-bold">
          {t('paper.tableN', { n: tableOf.get(node.id) })} · {numbers.get(node.id)} ·{' '}
          {tx(def.variants?.PAPI?.text ?? def.text, lang) ?? ''}
        </h3>
        <table className="paper-grid w-full border-collapse text-sm">
          <thead>
            <tr>
              <td />
              {options.map((o) => (
                <th key={String(o.code)} scope="col" className="border border-slate-800 px-2 py-1">
                  {tx(o.label, lang)} <span className="font-mono">({o.code})</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(def.rows ?? []).map((r) => (
              <tr key={String(r.code)}>
                <th scope="row" className="border border-slate-800 px-2 py-1 text-left">
                  {tx(r.label, lang)}
                </th>
                {options.map((o) => (
                  <td key={String(o.code)} className="border border-slate-800 px-2 py-1.5">
                    <span className="flex justify-center">
                      {bubble(`${tx(r.label, lang) ?? ''}: ${o.code}`)}
                    </span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    );
  };

  // Registration marks in the corners, for scanners to square up each page.
  const marks = (
    <span aria-hidden className="paper-marks">
      {['left-0 top-0', 'right-0 top-0', 'bottom-0 left-0', 'bottom-0 right-0'].map((pos) => (
        <span key={pos} className={`absolute ${pos} size-3 bg-slate-950 print:fixed`} />
      ))}
    </span>
  );

  return (
    <article className="paper relative mx-auto flex max-w-3xl flex-col gap-6 bg-white p-8 font-serif text-slate-900 print:p-0">
      {marks}
      {/* Start and end bands: a scanner fed a stack of forms splits it here. */}
      <p
        className="paper-band flex items-center justify-between bg-slate-950 px-3 py-1 font-mono text-xs font-bold tracking-widest text-white print:[-webkit-print-color-adjust:exact]"
        data-band="start"
      >
        <span>{t('paper.formStart')}</span>
        <span>{[formId, q.id].filter(Boolean).join(' · ')}</span>
      </p>
      <header>
        <h1 className="text-2xl font-bold">{tx(q.title, lang)}</h1>
        <p className="text-sm italic">{t('paper.interviewerCopy')}</p>
        <p className="mt-1 text-sm" data-testid="paper-fill-hint">
          {t('paper.fillHint')}
        </p>
      </header>
      {compiled.nodes.filter((x) => x.parent === null).map((x) => renderNode(x.index))}
      {annex.length ? (
        <section
          className="paper-annex flex break-before-page flex-col gap-6 border-t-4 border-double border-slate-800 pt-6"
          data-testid="paper-annex"
        >
          <h2 className="text-xl font-bold">{t('paper.annex')}</h2>
          <p className="text-sm italic">{t('paper.annexHint')}</p>
          {annex.map(gridTable)}
        </section>
      ) : null}
      <p
        className="paper-band flex items-center justify-between bg-slate-950 px-3 py-1 font-mono text-xs font-bold tracking-widest text-white print:[-webkit-print-color-adjust:exact]"
        data-band="end"
      >
        <span>{t('paper.formEnd')}</span>
        <span>{[formId, q.id].filter(Boolean).join(' · ')}</span>
      </p>
    </article>
  );
}
