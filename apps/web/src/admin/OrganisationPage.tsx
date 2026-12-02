import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FORMAT_LOCALES } from '@wansurvey/schema';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type AuthMethods, type Me } from '../api.js';
import { usePasswordLogin } from '../auth-methods.js';
import { CheckField, Hint, inputCls } from '../designer/fields.js';
import { useMe } from '../routes/AppLayout.js';
import { InfoTip } from '../cases/samplingControls.js';
import { Button, Card, ErrorText, Field, PageHeader } from '../routes/ui.js';
import { useFacts } from '../routes/InfoPages.js';
import { Link } from '@tanstack/react-router';
import { locale, setFormatLocale } from '../format.js';
import { OrgAppearance } from './OrgAppearance.js';
import { localiseError } from '../i18n-messages.js';

interface Tenant {
  id: string;
  name: string;
  settings: { defaultLanguage?: string; defaultTimezone?: string };
  branding?: unknown;
  /** How dates and numbers are written (BCP 47); null follows the language. */
  formatLocale?: string | null;
  /** The organisation's logo: its description and when it changed. */
  logo?: { alt: string; updatedAt: string } | null;
}

interface Sso {
  configured: boolean;
  /** The directory and secret are the deployment's (ENTRA_*): shown, not edited. */
  managedByDeployment?: boolean;
  entraTenantId: string | null;
  clientId: string | null;
  hasClientSecret: boolean;
  enabled: boolean;
  enforceSso: boolean;
  autoProvision?: boolean;
  /** False when the deployment (ENTRA_AUTO_PROVISION=false) forbids creating accounts. */
  autoProvisionAllowed?: boolean;
  allowedDomains: string[];
  redirectUri: string;
}

/** Languages offered for new projects; a project can add any other. */
const LANGUAGES = ['es', 'en', 'pt', 'fr', 'qu', 'ay'];

const zones = (): string[] => {
  const intl = Intl as unknown as { supportedValuesOf?: (k: string) => string[] };
  return intl.supportedValuesOf?.('timeZone') ?? ['UTC'];
};

/** A card's heading, with what it is about behind an (i) beside it. */
function CardTitle({ id, title, info }: { id: string; title: string; info?: string }) {
  return (
    <div className="flex items-center gap-1">
      <h2 className="text-lg font-semibold">{title}</h2>
      {info ? <InfoTip id={id} term={title} text={info} /> : null}
    </div>
  );
}

/** The cards of the page, packed in columns so a short card leaves no hole under it. */
const CARDS = 'gap-5 xl:columns-2 [&>*]:mb-5 [&>*]:break-inside-avoid';

/** A confirmation, by key so it follows a change of language. */
function Saved({ text }: { text: string | null }) {
  const { t } = useTranslation();
  // Always in the page, so screen readers announce the text when it appears.
  return (
    <p role="status" className="text-sm text-emerald-ink-800 empty:hidden">
      {text ? t(text) : null}
    </p>
  );
}

/** The organisation: its name, defaults of new projects, and Microsoft sign-in. */
export function OrganisationPage() {
  const { t } = useTranslation();
  const me = useMe();
  const tenant = useQuery({
    queryKey: ['tenant', me.data?.tenantId],
    queryFn: () => api<Tenant>('/tenant'),
    enabled: !!me.data,
  });
  const sso = useQuery({
    queryKey: ['tenant-sso', me.data?.tenantId],
    queryFn: () => api<Sso>('/tenant/sso'),
    enabled: !!me.data,
  });
  // One organisation (SINGLE_TENANT): the installation is this organisation, so its settings are
  // the organisation's own and there is no "whole installation" block.
  const singleTenant = !!me.data?.singleTenant;
  const passwords = usePasswordLogin();
  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t('admin.organisation')}
        aside={
          <InfoTip
            id="org-intro"
            term={t('admin.organisation')}
            text={t('admin.org.intro')}
            align="start"
          />
        }
      />
      <div className={CARDS}>
        {tenant.data ? <General tenant={tenant.data} /> : <div aria-busy="true" />}
        {tenant.data ? <RegionalFormat tenant={tenant.data} /> : null}
        {tenant.data ? <OrgAppearance tenant={tenant.data} singleTenant={singleTenant} /> : null}
        <DataProtection />
        {sso.data ? <SsoEditor sso={sso.data} /> : <div aria-busy="true" />}
        {/* The app's two-step verification belongs to password sign-in. */}
        {passwords ? <TwoFactorPolicy /> : null}
        {singleTenant ? <BiFrequency /> : null}
      </div>
      {/* Settings of the whole installation, apart from this organisation's own. */}
      {singleTenant ? null : (
        <section
          aria-labelledby="org-installation"
          className="flex flex-col gap-3 border-t border-slate-200 pt-4"
        >
          <div className="flex items-center gap-1">
            <h2 id="org-installation" className="text-xl font-semibold">
              {t('admin.org.installation.title')}
            </h2>
            <InfoTip
              id="org-installation-info"
              term={t('admin.org.installation.title')}
              text={t('admin.org.installation.intro')}
            />
          </div>
          <div className={CARDS}>
            <BiFrequency />
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * Who answers for the personal data and where it is kept, as the privacy policy says it. Both
 * names come from the installation's settings (ORG_NAME, PRIVACY_CONTACT): read here, not edited.
 */
function DataProtection() {
  const { t } = useTranslation();
  const facts = useFacts();
  const f = facts.data;
  return (
    <Card className="flex flex-col gap-3 p-5!">
      <CardTitle
        id="org-dp"
        title={t('admin.org.dp.title')}
        info={`${t('admin.org.dp.where')} ${t('admin.org.dp.how')} ${t('admin.org.dp.policy')}.`}
      />
      <dl className="flex flex-col text-sm">
        <dt className="font-medium text-slate-700">{t('admin.org.dp.controller')}</dt>
        <dd className="mb-2">{f?.organisation ?? t('admin.org.dp.notSet')}</dd>
        <dt className="font-medium text-slate-700">{t('admin.org.dp.contact')}</dt>
        <dd>{f?.privacyContact ?? t('admin.org.dp.notSet')}</dd>
      </dl>
      <p className="text-sm">
        <Link to="/privacy" className="touch-link font-medium text-indigo-ink-700 hover:underline">
          {t('admin.org.dp.policy')}
        </Link>
      </p>
    </Card>
  );
}

function General({ tenant }: { tenant: Tenant }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [name, setName] = useState(tenant.name);
  const [language, setLanguage] = useState(tenant.settings.defaultLanguage ?? 'es');
  const [zone, setZone] = useState(
    tenant.settings.defaultTimezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'),
  );
  const [saved, setSaved] = useState<string | null>(null);
  const languageName = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
    return (code: string) => names.of(code) ?? code;
  }, [i18n.language]);
  const zoneList = useMemo(() => {
    const all = zones();
    return all.includes(zone) ? all : [zone, ...all];
  }, [zone]);
  const save = useMutation({
    mutationFn: () =>
      api('/tenant', {
        method: 'PATCH',
        body: {
          name: name.trim(),
          settings: { defaultLanguage: language, defaultTimezone: zone },
        },
      }),
    onSuccess: async () => {
      setSaved('admin.org.saved');
      await qc.invalidateQueries({ queryKey: ['tenant'] });
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  useEffect(() => setSaved(null), [name, language, zone]);
  return (
    <Card className="p-5!">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) save.mutate();
        }}
      >
        <h2 className="text-lg font-semibold">{t('admin.org.general')}</h2>
        <Field
          id="org-name"
          label={t('admin.org.name')}
          required
          maxLength={200}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="flex flex-col gap-2">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <label htmlFor="org-language" className="text-sm font-medium text-slate-700">
                {t('admin.org.defaultLanguage')}
              </label>
              <select
                id="org-language"
                className={`${inputCls} py-2`}
                value={language}
                onChange={(e) => setLanguage(e.target.value)}
              >
                {(LANGUAGES.includes(language) ? LANGUAGES : [language, ...LANGUAGES]).map((l) => (
                  <option key={l} value={l}>
                    {languageName(l)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="org-zone" className="text-sm font-medium text-slate-700">
                {t('admin.org.defaultTimezone')}
              </label>
              <select
                id="org-zone"
                className={`${inputCls} py-2`}
                value={zone}
                onChange={(e) => setZone(e.target.value)}
              >
                {zoneList.map((z) => (
                  <option key={z} value={z}>
                    {z.replace(/_/g, ' ')}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <Hint>{t('admin.org.defaultsHint')}</Hint>
        </div>
        {save.isError ? <ErrorText>{t('admin.org.error')}</ErrorText> : null}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            {t('admin.org.save')}
          </Button>
          <Saved text={saved} />
        </div>
      </form>
    </Card>
  );
}

/** A moment and a number to show what a regional format looks like. */
const SAMPLE_MOMENT = new Date(2026, 11, 31, 14, 5);
const SAMPLE_NUMBER = 1234567.89;

/**
 * How the organisation writes dates, times and numbers (a BCP 47 locale: separators, the order
 * of day and month, 24 or 12 hours), with a preview; the interface language stays each person's.
 */
function RegionalFormat({ tenant }: { tenant: Tenant }) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const [value, setValue] = useState(tenant.formatLocale ?? '');
  const [saved, setSaved] = useState<string | null>(null);
  const options = useMemo(() => {
    const names = new Intl.DisplayNames([i18n.language], { type: 'language' });
    const list: string[] = [...FORMAT_LOCALES];
    if (value && !list.includes(value)) list.unshift(value);
    return list.map((code) => ({
      code,
      label: t('admin.org.regional.option', { name: names.of(code) ?? code, code }),
    }));
  }, [i18n.language, t, value]);
  // The preview in the format chosen, or the interface language's when none is.
  const shown = value || i18n.resolvedLanguage || i18n.language;
  const save = useMutation({
    mutationFn: () => api('/tenant', { method: 'PATCH', body: { formatLocale: value || null } }),
    onSuccess: async () => {
      // At once, also in the session kept here, so no page renders the old format meanwhile.
      setFormatLocale(value || null);
      qc.setQueryData<Me>(['me'], (old) => (old ? { ...old, formatLocale: value || null } : old));
      setSaved('admin.org.regional.saved');
      await qc.invalidateQueries({ queryKey: ['tenant'] });
      await qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  useEffect(() => setSaved(null), [value]);
  return (
    <Card className="p-5!">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <CardTitle
          id="org-regional"
          title={t('admin.org.regional.title')}
          info={t('admin.org.regional.info')}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor="org-format-locale" className="text-sm font-medium text-slate-700">
            {t('admin.org.regional.label')}
          </label>
          <select
            id="org-format-locale"
            className={`${inputCls} py-2`}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          >
            <option value="">{t('admin.org.regional.auto')}</option>
            {options.map((o) => (
              <option key={o.code} value={o.code}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <dl
          aria-label={t('admin.org.regional.preview')}
          data-testid="format-preview"
          className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-md bg-slate-50 px-3 py-2 text-sm"
        >
          <dt className="text-slate-600">{t('admin.org.regional.date')}</dt>
          <dd className="tabular-nums">
            {SAMPLE_MOMENT.toLocaleDateString(shown, { dateStyle: 'short' })}
          </dd>
          <dt className="text-slate-600">{t('admin.org.regional.time')}</dt>
          <dd className="tabular-nums">
            {SAMPLE_MOMENT.toLocaleTimeString(shown, { timeStyle: 'short' })}
          </dd>
          <dt className="text-slate-600">{t('admin.org.regional.number')}</dt>
          <dd className="tabular-nums">
            {SAMPLE_NUMBER.toLocaleString(shown, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </dd>
        </dl>
        {save.isError ? <ErrorText>{t('admin.org.error')}</ErrorText> : null}
        <div className="flex items-center gap-3">
          <Button type="submit" disabled={save.isPending}>
            {t('admin.org.save')}
          </Button>
          <Saved text={saved} />
        </div>
      </form>
    </Card>
  );
}

function SsoEditor({ sso }: { sso: Sso }) {
  const { t } = useTranslation();
  // "Require it" means "no password sign-in here": nothing to choose when passwords are off.
  const passwords = usePasswordLogin();
  const qc = useQueryClient();
  const [directory, setDirectory] = useState(sso.entraTenantId ?? '');
  const [clientId, setClientId] = useState(sso.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [enabled, setEnabled] = useState(sso.enabled);
  const [enforce, setEnforce] = useState(sso.enforceSso);
  const [autoProvision, setAutoProvision] = useState(sso.autoProvision ?? true);
  const [domains, setDomains] = useState(sso.allowedDomains.join(', '));
  const [saved, setSaved] = useState<string | null>(null);
  // The directory, application and secret of the deployment are shown, not edited, and not sent.
  const managed = !!sso.managedByDeployment;
  const save = useMutation({
    mutationFn: () =>
      api('/tenant/sso', {
        method: 'PUT',
        body: {
          ...(managed
            ? {}
            : {
                entraTenantId: directory.trim(),
                clientId: clientId.trim(),
                ...(secret ? { clientSecret: secret } : {}),
              }),
          enabled: enabled || !passwords,
          enforceSso: enabled && enforce,
          autoProvision,
          allowedDomains: domains
            .split(/[,\s]+/)
            .map((d) => d.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: async () => {
      setSecret('');
      setSaved('admin.org.ssoSaved');
      await qc.invalidateQueries({ queryKey: ['tenant-sso'] });
    },
  });
  return (
    <Card className="p-5!">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(null);
          save.mutate();
        }}
      >
        <CardTitle
          id="org-sso"
          title={t('admin.org.sso')}
          info={t(managed ? 'admin.org.ssoManaged' : 'admin.org.ssoIntro')}
        />
        <div className="flex flex-col gap-1">
          <span className="text-sm font-medium text-slate-700">{t('admin.org.redirectUri')}</span>
          <code className="break-all rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-800">
            {sso.redirectUri}
          </code>
        </div>
        {managed ? (
          <dl className="flex flex-col gap-3">
            {(
              [
                [t('admin.org.entraTenantId'), sso.entraTenantId ?? ''],
                [t('admin.org.clientId'), sso.clientId ?? ''],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="flex flex-col gap-1">
                <dt className="text-sm font-medium text-slate-700">{label}</dt>
                <dd>
                  <code className="break-all rounded-md bg-slate-100 px-3 py-2 text-xs text-slate-800">
                    {value}
                  </code>
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                id="sso-directory"
                label={t('admin.org.entraTenantId')}
                value={directory}
                autoComplete="off"
                onChange={(e) => setDirectory(e.target.value)}
              />
              <Field
                id="sso-client"
                label={t('admin.org.clientId')}
                value={clientId}
                autoComplete="off"
                onChange={(e) => setClientId(e.target.value)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Field
                id="sso-secret"
                type="password"
                label={t('admin.org.clientSecret')}
                value={secret}
                autoComplete="new-password"
                aria-describedby={sso.hasClientSecret ? 'sso-secret-hint' : undefined}
                onChange={(e) => setSecret(e.target.value)}
              />
              {sso.hasClientSecret ? (
                <Hint id="sso-secret-hint">{t('admin.org.secretKept')}</Hint>
              ) : null}
            </div>
          </>
        )}
        <div className="flex flex-col gap-1">
          <Field
            id="sso-domains"
            label={t('admin.org.domains')}
            value={domains}
            aria-describedby="sso-domains-hint"
            onChange={(e) => setDomains(e.target.value)}
          />
          <Hint id="sso-domains-hint">{t('admin.org.domainsHint')}</Hint>
        </div>
        {/* Without local accounts Microsoft is the only way in: always on, not a choice (turned
            off, nobody could sign in again). */}
        {passwords ? (
          <CheckField label={t('admin.org.enabled')} checked={enabled} onChange={setEnabled} />
        ) : null}
        {passwords ? (
          <CheckField
            label={t('admin.org.enforce')}
            checked={enabled && enforce}
            onChange={setEnforce}
            disabled={!enabled}
          />
        ) : null}
        {sso.autoProvisionAllowed === false ? null : (
          <div className="flex items-center gap-1">
            <CheckField
              label={t('admin.org.autoProvision')}
              checked={(enabled || !passwords) && autoProvision}
              onChange={setAutoProvision}
              disabled={!(enabled || !passwords)}
            />
            <InfoTip
              id="sso-auto-provision"
              term={t('admin.org.autoProvision')}
              text={t('admin.org.autoProvisionInfo')}
              align="end"
            />
          </div>
        )}
        {save.isError ? (
          <ErrorText>{localiseError(t, save.error) || t('admin.org.error')}</ErrorText>
        ) : null}
        <div className="flex items-center gap-3">
          <Button
            type="submit"
            disabled={save.isPending || (!managed && (!directory.trim() || !clientId.trim()))}
          >
            {t('admin.org.saveSso')}
          </Button>
          <Saved text={saved} />
        </div>
      </form>
    </Card>
  );
}

/**
 * Two-step verification, for information: every account that signs in with a password must use
 * it (there is no per-role choice any more), and Microsoft sign-in brings its own MFA. Says how
 * many people still have to set it up, with a link to them in Users.
 */
function TwoFactorPolicy() {
  const { t } = useTranslation();
  const me = useMe();
  const canUsers = !!me.data?.permissions.includes('users.read');
  const methods = useQuery({
    queryKey: ['auth-methods'],
    queryFn: () => api<AuthMethods>('/auth/methods'),
  });
  const people = useQuery({
    queryKey: ['team', me.data?.tenantId],
    queryFn: () =>
      api<{ status: string; totpEnabled: boolean; twoStepRequired?: boolean }[]>('/users'),
    enabled: canUsers,
  });
  const pending = (people.data ?? []).filter(
    (m) => m.status === 'active' && m.twoStepRequired && !m.totpEnabled,
  ).length;
  return (
    <Card className="p-5!">
      <section className="flex flex-col gap-2 text-sm text-slate-700" data-testid="org-2fa">
        <CardTitle
          id="org-2fa-info"
          title={t('admin.org.security.title')}
          info={t('admin.org.security.intro')}
        />
        <p>{t('admin.org.security.password')}</p>
        <p>{t('admin.org.security.microsoft')}</p>
        {methods.data?.passwordTwoStep === 'admins' ? (
          <p className="text-amber-ink-800">{t('admin.org.security.relaxed')}</p>
        ) : null}
        {people.data ? (
          <Link
            to="/admin/users"
            search={{ twoStep: 'required' }}
            className="touch-link self-start text-indigo-ink-700 underline"
          >
            {t('admin.org.security.pending', { count: pending })}
          </Link>
        ) : null}
      </section>
    </Card>
  );
}

interface BiSetting {
  /** Whether this person may change it: with several organisations, only who runs the installation. */
  canChange: boolean;
  refreshMinutes: number | null;
  source: 'deployment' | 'setting';
  deploymentCron: string;
  lastRunAt: string | null;
}

/** Choices offered; `''` is the deployment's own schedule and `0` is never. */
const BI_CHOICES = ['', '15', '30', '60', '180', '360', '720', '1440', '10080', '0'] as const;

/** How often the analysis model (Power BI, SQL export) is refreshed; one setting for the installation. */
function BiFrequency() {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const me = useMe();
  const singleTenant = !!me.data?.singleTenant;
  const setting = useQuery({
    queryKey: ['app-settings-bi'],
    queryFn: () => api<BiSetting>('/app-settings/bi'),
    enabled: !!me.data,
  });
  const canManage = !!setting.data?.canChange;
  const current =
    setting.data?.source === 'setting' ? String(setting.data.refreshMinutes ?? 0) : '';
  const [value, setValue] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const shown = value ?? current;
  const save = useMutation({
    mutationFn: () =>
      api('/app-settings/bi', {
        method: 'POST',
        body: { refreshMinutes: shown === '' ? null : Number(shown) },
      }),
    onSuccess: async () => {
      setSaved('admin.org.bi.saved');
      setValue(null);
      await qc.invalidateQueries({ queryKey: ['app-settings-bi'] });
    },
  });
  const refresh = useMutation({
    mutationFn: () => api<{ ran: boolean }>('/app-settings/bi/refresh', { method: 'POST' }),
    onSuccess: (r) => setSaved(r.ran ? 'admin.org.bi.refreshed' : 'admin.org.bi.upToDate'),
  });
  const last = setting.data?.lastRunAt
    ? new Date(setting.data.lastRunAt).toLocaleString(locale(i18n.language))
    : null;
  return (
    <Card className="p-5!">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSaved(null);
          save.mutate();
        }}
      >
        <CardTitle
          id="org-bi"
          title={t('admin.org.bi.title')}
          info={t(singleTenant ? 'admin.org.bi.introSingle' : 'admin.org.bi.intro')}
        />
        <div className="flex flex-col gap-1">
          <label htmlFor="bi-frequency" className="text-sm font-medium text-slate-700">
            {t('admin.org.bi.frequency')}
          </label>
          <select
            id="bi-frequency"
            className={`${inputCls} py-2`}
            value={shown}
            disabled={!canManage}
            onChange={(e) => {
              setValue(e.target.value);
              setSaved(null);
            }}
          >
            {BI_CHOICES.map((c) => (
              <option key={c} value={c}>
                {t(`admin.org.bi.choice.${c === '' ? 'deployment' : c}`)}
              </option>
            ))}
          </select>
          <Hint>
            {shown === ''
              ? t('admin.org.bi.deploymentHint', { cron: setting.data?.deploymentCron ?? '' })
              : t('admin.org.bi.settingHint')}
          </Hint>
        </div>
        <p className="text-sm text-slate-600">
          {last ? t('admin.org.bi.last', { when: last }) : t('admin.org.bi.never')}
        </p>
        {save.isError || refresh.isError ? <ErrorText>{t('admin.org.error')}</ErrorText> : null}
        {setting.data && !canManage && me.data?.permissions.includes('tenant.manage') ? (
          <Hint>{t('admin.org.bi.operatorsOnly')}</Hint>
        ) : null}
        {canManage ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={value === null || save.isPending}>
              {t('admin.org.save')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={refresh.isPending}
              onClick={() => {
                setSaved(null);
                refresh.mutate();
              }}
            >
              {t('admin.org.bi.refreshNow')}
            </Button>
            <Saved text={saved} />
          </div>
        ) : null}
      </form>
    </Card>
  );
}
