import {
  DEFAULT_SPECIAL_CODES,
  DISPOSITIONS,
  MODES,
  SPECIAL_KINDS,
  type Disposition,
  type LocalizedText,
  type Quota,
} from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConditionBuilder } from './ConditionBuilder.js';
import {
  CheckField,
  Group,
  Hint,
  NumberField,
  SelectField,
  smallBtn,
  TextField,
} from '../ui/fields.js';
import { LocalizedField } from './localized.js';
import { OptionsEditor } from './OptionsEditor.js';
import { ScriptsEditor } from './Scripts.js';
import { TranslationsPanel } from './TranslationsPanel.js';
import type { Draft } from './tree.js';
import type { VarOption } from './vars.js';
import { dispositionLabel } from '../i18n-messages.js';
import { useConfirm } from '../ui/confirm.js';

const SET_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
const LANG_RE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** Adds empty translations for a new language everywhere a text has the default language. */
function addLanguage(draft: Draft, lang: string): Draft {
  const def = draft.defaultLanguage;
  const json = JSON.stringify(draft, (_k, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (
        typeof o[def] === 'string' &&
        !(lang in o) &&
        Object.values(o).every((x) => typeof x === 'string')
      ) {
        return { ...o, [lang]: '' };
      }
    }
    return v;
  });
  const next = JSON.parse(json) as Draft;
  next.languages = [...draft.languages, lang];
  return next;
}

function removeLanguage(draft: Draft, lang: string): Draft {
  const json = JSON.stringify(draft, (_k, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = v as Record<string, unknown>;
      if (lang in o && Object.values(o).every((x) => typeof x === 'string')) {
        const { [lang]: _drop, ...rest } = o;
        return rest;
      }
    }
    return v;
  });
  const next = JSON.parse(json) as Draft;
  next.languages = draft.languages.filter((l) => l !== lang);
  return next;
}

/** Questionnaire-wide settings: title, languages, special codes, answer sets, scripts, quotas. */
/** The settings by topic, each a sub-tab of the questionnaire's Settings. */
export const SETTINGS_PARTS = [
  'general',
  'modes',
  'languages',
  'specials',
  'answerSets',
  'scripts',
  'quotas',
] as const;
export type SettingsPart = (typeof SETTINGS_PARTS)[number];

export function SettingsEditor({
  draft,
  variables,
  change,
  part,
}: {
  draft: Draft;
  variables: VarOption[];
  change(next: Draft, coalesce?: string): void;
  /** One topic only; all of them when left out. */
  part?: SettingsPart;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const show = (p: SettingsPart) => !part || part === p;
  const langs = draft.languages;
  const set = (patch: Partial<Draft>, coalesce?: string) =>
    change({ ...draft, ...patch }, coalesce ? `settings:${coalesce}` : undefined);
  const [newLang, setNewLang] = useState('');
  const [newSet, setNewSet] = useState('');
  // Why the typed language or set cannot be added: «Add» would do nothing without a word.
  const lang = newLang.trim();
  const langError = !lang
    ? null
    : !LANG_RE.test(lang)
      ? t('designer.settings.badLanguage')
      : langs.includes(lang)
        ? t('designer.settings.languageExists')
        : null;
  const setName = newSet.trim();
  const setError = !setName
    ? null
    : !SET_RE.test(setName)
      ? t('designer.settings.badSet')
      : setName in (draft.answerSets ?? {})
        ? t('designer.settings.setExists')
        : null;
  // An id that was typed and refused: the field keeps it, so it says it was not saved.
  const [badId, setBadId] = useState(false);
  const specials = draft.settings?.specialCodes ?? DEFAULT_SPECIAL_CODES;
  const settings = draft.settings ?? {
    specialCodes: DEFAULT_SPECIAL_CODES,
    cawiShowSpecialCodes: false,
  };
  // Older drafts may not spell out the modes: the schema's default then applies.
  const offeredIn = (k: 'DK' | 'RF'): readonly string[] =>
    specials[k].offeredIn ?? DEFAULT_SPECIAL_CODES[k].offeredIn;
  const empty = (): LocalizedText => Object.fromEntries(langs.map((l) => [l, '']));

  return (
    <div className="flex flex-col gap-8">
      {show('general') ? (
        <>
          <Group title={t('designer.settings.general')}>
            <LocalizedField
              label={t('designer.title')}
              value={draft.title}
              languages={langs}
              onChange={(title) => set({ title: title ?? {} }, 'title')}
            />
            <TextField
              label={t('designer.settings.id')}
              mono
              value={draft.id}
              hint={t('designer.settings.idHelp')}
              error={badId ? t('designer.settings.badId') : null}
              onCommit={(id) => {
                const ok = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(id);
                setBadId(!ok);
                if (ok) set({ id });
              }}
            />
          </Group>
        </>
      ) : null}

      {show('modes') ? (
        <>
          <Group title={t('designer.modes')}>
            <p className="text-sm text-slate-600">{t('designer.settings.modesHelp')}</p>
            <div className="flex flex-wrap gap-2" data-testid="q-modes">
              {MODES.map((m) => {
                const on = (draft.modes ?? MODES).includes(m);
                const only = on && (draft.modes ?? MODES).length === 1;
                return (
                  <label
                    key={m}
                    className="flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      disabled={only}
                      onChange={(e) =>
                        set({
                          modes: MODES.filter((x) =>
                            x === m ? e.target.checked : (draft.modes ?? MODES).includes(x),
                          ),
                        })
                      }
                    />
                    <span className="font-semibold">{m}</span>
                    <span className="text-slate-600">{t(`designer.modeNames.${m}`)}</span>
                  </label>
                );
              })}
            </div>
          </Group>
        </>
      ) : null}

      {show('languages') ? (
        <>
          <Group title={t('designer.settings.languages')}>
            <ul className="flex flex-wrap gap-2">
              {langs.map((l) => (
                <li
                  key={l}
                  className="flex items-center gap-1 rounded-md border border-slate-300 px-2 py-1 text-sm"
                >
                  <span className="font-mono">{l}</span>
                  {l === draft.defaultLanguage ? (
                    <span className="text-xs text-slate-600">
                      ({t('designer.settings.default')})
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="touch-link text-xs underline"
                      aria-label={t('designer.settings.removeLanguage', { lang: l })}
                      onClick={async () => {
                        if (
                          await confirm({
                            message: t('designer.settings.confirmRemoveLanguage', { lang: l }),
                            danger: true,
                          })
                        )
                          change(removeLanguage(draft, l));
                      }}
                    >
                      {t('common.remove')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (lang && !langError) {
                  change(addLanguage(draft, lang));
                  setNewLang('');
                }
              }}
            >
              <div className="w-32">
                <TextField
                  label={t('designer.settings.addLanguage')}
                  mono
                  value={newLang}
                  placeholder="pt-BR"
                  onChange={setNewLang}
                  error={langError}
                />
              </div>
              <button type="submit" className={smallBtn}>
                {t('designer.add')}
              </button>
            </form>
            <SelectField
              label={t('designer.settings.defaultLanguage')}
              value={draft.defaultLanguage}
              options={langs.map((l) => ({ value: l, label: l }))}
              onChange={(defaultLanguage) => set({ defaultLanguage })}
            />
          </Group>

          <TranslationsPanel draft={draft} change={change} />
        </>
      ) : null}

      {show('specials') ? (
        <>
          <Group title={t('designer.settings.specials')}>
            <Hint>{t('designer.settings.specialsHelp')}</Hint>
            {SPECIAL_KINDS.map((k) => (
              <div key={k} className="grid gap-2 sm:grid-cols-[6rem_1fr]">
                <NumberField
                  label={t(`designer.settings.special.${k}`)}
                  integer
                  value={typeof specials[k].code === 'number' ? specials[k].code : undefined}
                  onChange={(code) =>
                    set({
                      settings: {
                        ...settings,
                        specialCodes: { ...specials, [k]: { ...specials[k], code: code ?? 0 } },
                      },
                    })
                  }
                />
                <LocalizedField
                  label={t('designer.settings.specialLabel', { kind: k })}
                  value={specials[k].label}
                  languages={langs}
                  onChange={(label) =>
                    set(
                      {
                        settings: {
                          ...settings,
                          specialCodes: {
                            ...specials,
                            [k]: { ...specials[k], label: label ?? {} },
                          },
                        },
                      },
                      `special-${k}`,
                    )
                  }
                />
                {k !== 'NA' ? (
                  <fieldset
                    className="flex flex-wrap items-center gap-3 text-sm sm:col-start-2"
                    data-testid={`special-modes-${k}`}
                  >
                    <legend className="mb-1 text-sm font-medium text-slate-700">
                      {t('designer.settings.offeredIn', {
                        kind: t(`designer.settings.special.${k}`),
                      })}
                    </legend>
                    {(['CATI', 'CAPI', 'PAPI'] as const).map((m) => (
                      <CheckField
                        key={m}
                        label={m}
                        checked={offeredIn(k).includes(m)}
                        onChange={(on) =>
                          set({
                            settings: {
                              ...settings,
                              specialCodes: {
                                ...specials,
                                [k]: {
                                  ...specials[k],
                                  offeredIn: MODES.filter((x) =>
                                    x === m ? on : offeredIn(k).includes(x),
                                  ),
                                },
                              },
                            },
                          })
                        }
                      />
                    ))}
                  </fieldset>
                ) : null}
              </div>
            ))}
            <CheckField
              label={t('designer.settings.cawiSpecials')}
              checked={!!settings.cawiShowSpecialCodes}
              onChange={(on) => set({ settings: { ...settings, cawiShowSpecialCodes: on } })}
            />
          </Group>
        </>
      ) : null}

      {show('answerSets') ? (
        <>
          <Group title={t('designer.settings.answerSets')}>
            <Hint>{t('designer.settings.answerSetsHelp')}</Hint>
            {Object.entries(draft.answerSets ?? {}).map(([name, options]) => (
              <div key={name} className="rounded-md border border-slate-200 p-3">
                <OptionsEditor
                  label={name}
                  rows={options}
                  languages={langs}
                  onChange={(rows) =>
                    set({ answerSets: { ...draft.answerSets, [name]: rows } }, `set-${name}`)
                  }
                />
                <button
                  type="button"
                  className={`${smallBtn} mt-2`}
                  onClick={() => {
                    const { [name]: _drop, ...rest } = draft.answerSets ?? {};
                    set({ answerSets: rest });
                  }}
                >
                  {t('designer.settings.removeSet', { name })}
                </button>
              </div>
            ))}
            <form
              className="flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (setName && !setError) {
                  set({
                    answerSets: {
                      ...draft.answerSets,
                      [setName]: [
                        { code: 1, label: empty() },
                        { code: 2, label: empty() },
                      ],
                    },
                  });
                  setNewSet('');
                }
              }}
            >
              <div className="w-48">
                <TextField
                  label={t('designer.settings.newSet')}
                  mono
                  value={newSet}
                  onChange={setNewSet}
                  error={setError}
                />
              </div>
              <button type="submit" className={smallBtn}>
                {t('designer.add')}
              </button>
            </form>
          </Group>
        </>
      ) : null}

      {show('scripts') ? (
        <>
          <ScriptsEditor
            draft={draft}
            change={change}
            place="global"
            title={t('designer.settings.scripts')}
            hint={t('designer.settings.scriptsGlobalHelp')}
          />
        </>
      ) : null}

      {show('quotas') ? (
        <>
          <Group title={t('designer.settings.quotas')}>
            <Hint>{t('designer.settings.quotasHelp')}</Hint>
            {(draft.quotas ?? []).map((q, i) => {
              const update = (patch: Partial<Quota>, coalesce?: string) =>
                set(
                  {
                    quotas: (draft.quotas ?? []).map((x, j) => (j === i ? { ...x, ...patch } : x)),
                  },
                  coalesce ? `quota-${i}-${coalesce}` : undefined,
                );
              return (
                <div key={i} className="flex flex-col gap-3 rounded-md border border-slate-200 p-3">
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <TextField
                      label={t('designer.settings.quotaName', { n: i + 1 })}
                      value={q.name}
                      onChange={(name) => update({ name }, 'name')}
                    />
                    <NumberField
                      label={t('designer.settings.quotaMax', { n: i + 1 })}
                      integer
                      value={q.max}
                      onChange={(max) => update({ max: max ?? 0 })}
                    />
                    <NumberField
                      label={t('designer.settings.quotaTarget', { n: i + 1 })}
                      integer
                      value={q.target ?? undefined}
                      onChange={(target) => update({ target: target ?? null })}
                      error={
                        q.target != null && q.target > q.max
                          ? t('designer.settings.quotaTargetOverMax', { max: q.max })
                          : undefined
                      }
                    />
                    <SelectField
                      label={t('designer.settings.quotaDisposition', { n: i + 1 })}
                      value={q.disposition}
                      options={(Object.keys(DISPOSITIONS) as Disposition[]).map((d) => ({
                        value: d,
                        label: `${dispositionLabel(t, d)} (${d})`,
                      }))}
                      onChange={(disposition) => update({ disposition })}
                    />
                  </div>
                  <ConditionBuilder
                    label={t('designer.settings.quotaWhen', { n: i + 1 })}
                    value={q.when}
                    variables={variables}
                    onChange={(when) => update({ when: when ?? '' }, 'when')}
                  />
                  <div>
                    <button
                      type="button"
                      className={smallBtn}
                      onClick={() =>
                        set({ quotas: (draft.quotas ?? []).filter((_, j) => j !== i) })
                      }
                    >
                      {t('designer.settings.removeQuota', { n: i + 1 })}
                    </button>
                  </div>
                </div>
              );
            })}
            <div>
              <button
                type="button"
                className={smallBtn}
                onClick={() => {
                  const used = new Set((draft.quotas ?? []).map((q) => q.id));
                  let n = (draft.quotas ?? []).length + 1;
                  while (used.has(`quota${n}`)) n++;
                  const first = variables.find((v) => v.codes?.length);
                  const code = first?.codes?.[0];
                  set({
                    quotas: [
                      ...(draft.quotas ?? []),
                      {
                        id: `quota${n}`,
                        name: t('designer.settings.quotaDefault', { n }),
                        when:
                          first && code ? `${first.name} == ${JSON.stringify(code.code)}` : 'true',
                        max: 100,
                        disposition: 'QUOTA_FULL',
                      },
                    ],
                  });
                }}
              >
                {t('designer.settings.addQuota')}
              </button>
            </div>
          </Group>
        </>
      ) : null}
    </div>
  );
}
