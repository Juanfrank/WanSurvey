import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FoldedHelp, inputCls, smallBtn } from '../../ui/fields.js';
import { Button, Drawer } from '../../routes/ui.js';
import { ImportTab } from '../ImportTab.js';
import { Choice, InfoTip, Layer, Num, YesNo } from '../samplingControls.js';
import { useConfirm } from '../../ui/confirm.js';
import { type Plan, type Sampling } from './types.js';

export function SourceLayer({
  projectId,
  plan,
  d,
  locked,
  usesFrame,
  setSource,
  onClear,
}: {
  projectId: string;
  plan: Plan;
  d: Sampling;
  locked: boolean;
  usesFrame: boolean;
  setSource: (patch: Partial<Plan['source']>) => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [importing, setImporting] = useState(false);
  // Where the import puts its buttons: the drawer's footer, in view at every step (R5).
  const [importFooter, setImportFooter] = useState<HTMLDivElement | null>(null);
  // An upload being mapped or checked: closing the panel asks first, since it would be lost.
  const [importBusy, setImportBusy] = useState(false);
  const closeImport = async () => {
    if (
      importBusy &&
      !(await confirm({ message: t('cases.sampling.importDiscard'), danger: true }))
    )
      return;
    setImportBusy(false);
    setImporting(false);
  };
  const [sourceLabel, setSourceLabel] = useState('');
  return (
    <Layer
      title={t('cases.sampling.layer1')}
      help={t('cases.sampling.layer1Help')}
      testId="layer-1"
    >
      <Choice
        legend={t('cases.sampling.sourceKind')}
        tip="source"
        value={plan.source.kind}
        disabled={locked}
        options={(['frame', 'registry', 'field', 'combined'] as const).map((k) => ({
          value: k,
          label: t(`cases.sampling.sources.${k}`),
          hint: t(`cases.sampling.sourceHints.${k}`),
        }))}
        onChange={(kind) =>
          setSource({
            kind,
            ...(kind === 'field' ? { frameAvailable: false } : { frameAvailable: true }),
          })
        }
      />
      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex flex-col gap-1 text-sm">
          <span className="flex items-center">
            <label htmlFor="sp-unit" className="font-medium text-slate-700">
              {t('cases.sampling.unit')}
            </label>
            <InfoTip id="unit" term={t('cases.sampling.unit')} />
          </span>
          <input
            id="sp-unit"
            className={inputCls}
            value={plan.source.unit}
            placeholder={t('cases.sampling.unitPlaceholder')}
            disabled={locked}
            onChange={(e) => setSource({ unit: e.target.value })}
          />
        </div>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">{t('cases.sampling.description')}</span>
          <textarea
            className={inputCls}
            rows={2}
            value={plan.source.description}
            disabled={locked}
            onChange={(e) => setSource({ description: e.target.value })}
          />
        </label>
      </div>
      <div className="grid gap-4 rounded-lg bg-slate-50 p-3 md:grid-cols-2">
        <div className="flex flex-col gap-2">
          <YesNo
            label={t('cases.sampling.populationKnown')}
            tip="populationKnown"
            value={plan.source.populationKnown}
            disabled={locked}
            onChange={(populationKnown) => setSource({ populationKnown })}
          />
          {plan.source.populationKnown ? (
            <Num
              label={t('cases.sampling.populationSize')}
              tip="populationKnown"
              value={plan.source.populationSize}
              step="1"
              min={1}
              disabled={locked}
              onChange={(n) => setSource({ populationSize: n ? Math.round(n) : null })}
            />
          ) : null}
        </div>
        <YesNo
          label={t('cases.sampling.frameAvailable')}
          tip="frameAvailable"
          value={plan.source.frameAvailable}
          disabled={locked || plan.source.kind === 'field'}
          onChange={(frameAvailable) => setSource({ frameAvailable })}
        />
        <FoldedHelp className="md:col-span-2">{t('cases.sampling.decision1')}</FoldedHelp>
      </div>
      {usesFrame ? (
        <div className="flex flex-col gap-3" data-testid="frame">
          <h3 className="font-semibold">
            {t('cases.sampling.frame')} ·{' '}
            <span data-testid="frame-units">
              {t('cases.sampling.frameUnits', { count: d.frame.units })}
            </span>
          </h3>
          {d.frame.sources.length ? (
            <ul className="text-sm text-slate-700">
              {d.frame.sources.map((s) => (
                <li key={s.label}>
                  {s.label || t('cases.sampling.unnamedSource')}:{' '}
                  {t('cases.sampling.frameUnits', { count: s.units })}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" aria-haspopup="dialog" onClick={() => setImporting(true)}>
              {locked ? t('cases.sampling.addAfter') : t('cases.import.title')}
            </Button>
            {locked ? (
              <InfoTip
                id="add-after"
                term={t('cases.sampling.addAfter')}
                text={t('cases.sampling.addAfterHelp')}
                align="start"
              />
            ) : null}
            {d.frame.units && !locked ? (
              <button
                type="button"
                className={smallBtn}
                onClick={async () =>
                  (await confirm({ message: t('cases.sampling.confirmClear'), danger: true })) &&
                  onClear()
                }
              >
                {t('cases.sampling.clearFrame')}
              </button>
            ) : null}
          </div>
          {importing ? (
            <Drawer
              wide
              title={locked ? t('cases.sampling.addAfter') : t('cases.import.title')}
              onClose={closeImport}
              footer={<div ref={setImportFooter} className="flex flex-wrap justify-end gap-2" />}
            >
              <div className="flex flex-col gap-4">
                <label className="flex max-w-md flex-col gap-1 text-sm">
                  <span className="font-medium text-slate-700">
                    {t('cases.sampling.sourceLabel')}
                  </span>
                  <input
                    className={inputCls}
                    value={sourceLabel}
                    placeholder={t('cases.sampling.sourceLabelPlaceholder')}
                    onChange={(e) => setSourceLabel(e.target.value)}
                  />
                </label>
                <ImportTab
                  inPanel
                  footer={importFooter}
                  projectId={projectId}
                  target="frame"
                  sourceLabel={sourceLabel}
                  onBusy={setImportBusy}
                  onDone={() => {
                    setImportBusy(false);
                    setImporting(false);
                  }}
                />
              </div>
            </Drawer>
          ) : null}
        </div>
      ) : null}
    </Layer>
  );
}
