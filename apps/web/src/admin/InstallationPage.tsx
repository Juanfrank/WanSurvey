import { useQuery } from '@tanstack/react-query';
import {
  INSTALLATION_GROUPS,
  INSTALLATION_KEYS,
  INSTALLATION_SETTINGS,
  InstallationValueSchemas,
  type InstallationKey,
} from '@wansurvey/schema';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { InfoTip } from '../cases/samplingControls.js';
import { localiseError } from '../i18n-messages.js';
import { useSaveMutation } from '../queries.js';
import { useMe } from '../routes/AppLayout.js';
import { Button, Card, ErrorText, PageHeader } from '../routes/ui.js';
import { FieldError, Hint, inputCls } from '../ui/fields.js';

/** One setting as the API gives it: the value saved here, the deployment's, and the one in force. */
export interface InstallationSettingView {
  value: string | number | null;
  default: string | number | null;
  effective: string | number | null;
  env: string;
  min: number | null;
  max: number | null;
}

export interface InstallationView {
  canChange: boolean;
  settings: Record<InstallationKey, InstallationSettingView>;
}

const QUERY_KEY = ['app-settings-installation'];

const asText = (v: string | number | null | undefined) =>
  v === null || v === undefined ? '' : String(v);

/** A value typed, checked as the server checks it; `undefined` when it is valid. */
export function settingError(
  key: InstallationKey,
  text: string,
  view: InstallationSettingView,
): 'number' | 'text' | undefined {
  const typed = text.trim();
  if (typed === '') return undefined;
  if (INSTALLATION_SETTINGS[key].kind === 'text')
    return InstallationValueSchemas[key].safeParse(typed).success ? undefined : 'text';
  const n = Number(typed);
  const ok =
    /^\d+(\.\d+)?$/.test(typed) &&
    InstallationValueSchemas[key].safeParse(n).success &&
    (view.max === null || n <= view.max);
  return ok ? undefined : 'number';
}

/**
 * The settings of the whole installation (Administración › Ajustes de la instalación): each over
 * the deployment's environment variable, which stays as its default (and, for the limits, as the
 * most that may be set). One save for all; read only for who may not change them.
 */
export function InstallationPage() {
  const { t } = useTranslation();
  const me = useMe();
  const view = useQuery({
    queryKey: QUERY_KEY,
    queryFn: () => api<InstallationView>('/app-settings/installation'),
    enabled: !!me.data,
  });
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('admin.installation')}
        aside={
          <InfoTip
            id="installation-intro"
            term={t('admin.installation')}
            text={t('admin.installationPage.intro')}
            align="start"
          />
        }
      />
      {view.data ? (
        <InstallationForm view={view.data} />
      ) : view.isError ? (
        <ErrorText>{localiseError(t, view.error)}</ErrorText>
      ) : (
        <div aria-busy="true" />
      )}
    </div>
  );
}

export function InstallationForm({ view }: { view: InstallationView }) {
  const { t } = useTranslation();
  const canChange = view.canChange;
  /** What was typed, by key; a key left out shows the value saved. */
  const [draft, setDraft] = useState<Partial<Record<InstallationKey, string>>>({});
  const [saved, setSaved] = useState(false);
  const shown = (k: InstallationKey) => draft[k] ?? asText(view.settings[k].value);
  const changed = INSTALLATION_KEYS.filter(
    (k) => draft[k] !== undefined && draft[k].trim() !== asText(view.settings[k].value),
  );
  const errors = Object.fromEntries(
    changed.flatMap((k) => {
      const e = settingError(k, shown(k), view.settings[k]);
      return e ? [[k, e]] : [];
    }),
  ) as Partial<Record<InstallationKey, 'number' | 'text'>>;

  // Leaving the page with changes not saved asks first.
  useEffect(() => {
    if (!changed.length) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [changed.length]);

  const save = useSaveMutation({
    mutationFn: () =>
      api<InstallationView>('/app-settings/installation', {
        method: 'POST',
        body: Object.fromEntries(
          changed.map((k) => {
            const typed = shown(k).trim();
            if (typed === '') return [k, null];
            return [k, INSTALLATION_SETTINGS[k].kind === 'text' ? typed : Number(typed)];
          }),
        ),
      }),
    onSuccess: async () => {
      setDraft({});
      setSaved(true);
    },
    // The About and Privacy pages show the organisation and the contact.
    invalidate: [QUERY_KEY, ['about']],
  });
  /** The keys the server refused, with its message. */
  const refused: Partial<Record<string, string>> =
    save.error instanceof ApiError && Array.isArray(save.error.body.issues)
      ? Object.fromEntries(
          (save.error.body.issues as { path: string; message: string }[]).map((i) => [
            i.path,
            i.message,
          ]),
        )
      : {};

  const set = (k: InstallationKey, v: string) => {
    setSaved(false);
    setDraft((d) => ({ ...d, [k]: v }));
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        setSaved(false);
        if (!Object.keys(errors).length) save.mutate();
      }}
    >
      {canChange ? null : <Hint>{t('admin.installationPage.readOnly')}</Hint>}
      <div className="gap-5 xl:columns-2 [&>*]:mb-5 [&>*]:break-inside-avoid">
        {INSTALLATION_GROUPS.map((g) => (
          <Card key={g} className="p-5!">
            <fieldset className="flex flex-col gap-4">
              <legend className="mb-2 text-lg font-semibold">
                {t(`admin.installationPage.groups.${g}`)}
              </legend>
              {INSTALLATION_KEYS.filter((k) => INSTALLATION_SETTINGS[k].group === g).map((k) => (
                <SettingField
                  key={k}
                  name={k}
                  setting={view.settings[k]}
                  value={shown(k)}
                  disabled={!canChange}
                  error={
                    errors[k]
                      ? errors[k] === 'number'
                        ? t('admin.installationPage.invalidNumber', {
                            min: view.settings[k].min ?? 0,
                            max: view.settings[k].max ?? '∞',
                          })
                        : t('admin.installationPage.invalidText')
                      : refused[k]
                  }
                  onChange={(v) => set(k, v)}
                />
              ))}
            </fieldset>
          </Card>
        ))}
      </div>
      {save.isError && !Object.keys(refused).length ? (
        <ErrorText>{localiseError(t, save.error)}</ErrorText>
      ) : null}
      {canChange ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="submit"
            disabled={!changed.length || !!Object.keys(errors).length || save.isPending}
          >
            {t('admin.org.save')}
          </Button>
          {changed.length ? (
            <span
              className="text-sm font-medium text-amber-ink-800"
              data-testid="installation-unsaved"
            >
              {t('admin.installationPage.unsaved', { count: changed.length })}
            </span>
          ) : null}
          <p role="status" className="text-sm text-emerald-ink-800 empty:hidden">
            {saved ? t('admin.installationPage.saved') : null}
          </p>
        </div>
      ) : null}
    </form>
  );
}

function SettingField({
  name,
  setting,
  value,
  disabled,
  error,
  onChange,
}: {
  name: InstallationKey;
  setting: InstallationSettingView;
  value: string;
  disabled: boolean;
  error?: string;
  onChange(v: string): void;
}) {
  const { t } = useTranslation();
  const id = `installation-${name}`;
  const spec = INSTALLATION_SETTINGS[name];
  const fallback = asText(setting.default) || t('admin.installationPage.notSetDefault');
  const range =
    spec.kind === 'text'
      ? null
      : setting.max === null
        ? t('admin.installationPage.rangeFrom', { min: setting.min ?? 0 })
        : t('admin.installationPage.range', { min: setting.min ?? 0, max: setting.max });
  const hint = [
    t(`admin.installationPage.fields.${name}.hint`),
    range,
    t('admin.installationPage.defaultIs', { value: fallback, env: setting.env }),
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">
        {t(`admin.installationPage.fields.${name}.label`)}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="text"
          inputMode={spec.kind === 'int' ? 'numeric' : spec.kind === 'number' ? 'decimal' : 'text'}
          className={inputCls}
          value={value}
          placeholder={asText(setting.default)}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-err` : ''}`}
          onChange={(e) => onChange(e.target.value)}
        />
        {!disabled && value !== '' ? (
          <Button type="button" variant="secondary" size="sm" onClick={() => onChange('')}>
            {t('admin.installationPage.reset')}
          </Button>
        ) : null}
      </div>
      <Hint id={`${id}-hint`}>{hint}</Hint>
      <FieldError id={`${id}-err`}>{error}</FieldError>
    </div>
  );
}
