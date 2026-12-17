import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import {
  INSTALLATION_KEYS,
  INSTALLATION_SETTINGS,
  InstallationValueSchemas,
  type InstallationKey,
  type InstallationSettingsPatch,
  type InstallationValues,
} from '@wansurvey/schema';
import { CONFIG, type AppConfig } from '../config.js';
import { BUS, type Bus } from '../jobs/bus.js';
import { AppSettingsService } from './app-settings.service.js';

/** The `app_settings` row that holds the values saved in the app, as one JSON object. */
export const INSTALLATION_KEY = 'installation';
/** How often each process reads the saved values again. */
export const INSTALLATION_REFRESH_MS = 60_000;
/** The bus channel that tells every process a change was saved, so it reads it at once. */
const CHANGED = 'installation-settings.changed';

/** The values in force: the environment's, each replaced by the one saved in the app, if any. */
export interface EffectiveInstallation {
  orgName: string | null;
  privacyContact: string | null;
  appHolder: string | null;
  mailFrom: string;
  smsFrom: string | null;
  smsPricePerSegment: number;
  smsConfirmAbove: number;
  /** 0 (only from the environment): export files are kept. */
  exportRetentionDays: number;
  sessionIdleMinutes: number;
  sessionAbsoluteHours: number;
  reauthMaxAgeMinutes: number;
  /** 0 (only from the environment): accounts are never locked. */
  loginLockAfter: number;
  loginLockMinutes: number;
  offlineSigninDays: number;
  openLinkDailyStarts: number;
  importMaxRows: number;
  importMaxMb: number;
  geocodeMax: number;
  geocoderEmail: string | null;
  vapidSubject: string | null;
}

/** The environment's value of a setting (its default). */
export function installationDefault<K extends InstallationKey>(
  config: Partial<AppConfig>,
  key: K,
): EffectiveInstallation[K] {
  const v = (config as Record<string, unknown>)[INSTALLATION_SETTINGS[key].env];
  if (INSTALLATION_SETTINGS[key].kind === 'text')
    return (typeof v === 'string' && v.trim() !== '' ? v : null) as EffectiveInstallation[K];
  return (typeof v === 'number' ? v : 0) as EffectiveInstallation[K];
}

/** The bounds a saved value must keep: the setting's own, and the environment's as a ceiling. */
export function installationBounds(
  config: Partial<AppConfig>,
  key: InstallationKey,
): { min: number | null; max: number | null } {
  const spec = INSTALLATION_SETTINGS[key] as { min?: number; max?: number; ceiling?: boolean };
  if (spec.ceiling) {
    const env = installationDefault(config, key) as number;
    return { min: spec.min ?? null, max: Math.floor(env) };
  }
  return { min: spec.min ?? null, max: spec.max ?? null };
}

/**
 * Settings of the installation edited in the app (Administración › Ajustes de la instalación),
 * over the environment's values (config.ts): the environment gives the default, and for the
 * limits also the ceiling. Kept in `app_settings` (key `installation`, one JSON object), read at
 * the start and every minute after (at once when this process, or another through the bus,
 * saved a change), so `get()` answers without waiting. A refresh that fails keeps the last values
 * read; a saved value that is no longer valid is left out with a warning.
 */
@Injectable()
export class InstallationSettings implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('InstallationSettings');
  private saved: InstallationValues = {};
  private effective: EffectiveInstallation;
  private timer: NodeJS.Timeout | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly store: AppSettingsService,
    @Optional() @Inject(BUS) private readonly bus?: Bus,
  ) {
    this.effective = this.merge({});
  }

  /** Fixed values, without a database (unit tests): the environment's, with `saved` over them. */
  static of(config: Partial<AppConfig>, saved: InstallationValues = {}): InstallationSettings {
    const s = new InstallationSettings(config as AppConfig, null as unknown as AppSettingsService);
    s.apply(saved);
    return s;
  }

  async onModuleInit() {
    await this.refresh();
    this.timer = setInterval(() => void this.refresh(), INSTALLATION_REFRESH_MS);
    this.timer.unref();
    this.unsubscribe = this.bus?.subscribe(CHANGED, () => void this.refresh()) ?? null;
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.unsubscribe?.();
  }

  /** The values in force now. */
  get(): EffectiveInstallation {
    return this.effective;
  }

  /** The values saved in the app (those set). */
  stored(): InstallationValues {
    return { ...this.saved };
  }

  /** The environment's values. */
  defaults(): EffectiveInstallation {
    return this.merge({}, false);
  }

  bounds(key: InstallationKey) {
    return installationBounds(this.config, key);
  }

  /** Reads the saved values again; on failure the last ones stay. Returns whether it read them. */
  async refresh(): Promise<boolean> {
    try {
      const row = await this.store.get(INSTALLATION_KEY);
      this.apply(this.parse(row?.value ?? null));
      return true;
    } catch (e) {
      this.logger.warn(
        `Reading the installation settings failed; the last ones read stay: ${(e as Error).message}`,
      );
      return false;
    }
  }

  /**
   * Saves a change (keys left out stay, `null` clears) over the values saved now, and returns
   * the keys that changed with their values before and after. The caller has validated `patch`
   * (`InstallationSettingsPatch` and `checkCeilings`).
   */
  async save(
    patch: InstallationSettingsPatch,
    by: string | null,
  ): Promise<Record<string, { from: unknown; to: unknown }>> {
    // The latest saved values, not this process's copy: another may have saved meanwhile.
    const row = await this.store.get(INSTALLATION_KEY);
    const before = this.parse(row?.value ?? null);
    const after: Record<string, unknown> = { ...before };
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const k of INSTALLATION_KEYS) {
      if (!(k in patch)) continue;
      const to = patch[k] ?? null;
      const from = before[k] ?? null;
      if (to === null) delete after[k];
      else after[k] = to;
      if (from !== to) changes[k] = { from, to };
    }
    if (Object.keys(changes).length) {
      await this.store.set(
        INSTALLATION_KEY,
        Object.keys(after).length ? JSON.stringify(after) : null,
        by,
      );
      await this.bus?.publish(CHANGED, {}).catch(() => undefined);
    }
    this.apply(after);
    return changes;
  }

  /** The keys of `patch` above their ceiling (the environment's value). */
  aboveCeiling(patch: InstallationSettingsPatch): { key: InstallationKey; max: number }[] {
    const out: { key: InstallationKey; max: number }[] = [];
    for (const k of INSTALLATION_KEYS) {
      const v = patch[k];
      if (typeof v !== 'number') continue;
      const { max } = this.bounds(k);
      if (max !== null && v > max) out.push({ key: k, max });
    }
    return out;
  }

  private apply(saved: InstallationValues) {
    this.saved = saved;
    this.effective = this.merge(saved);
  }

  /** Each key on its own: one value no longer valid does not drop the others. */
  private parse(text: string | null): InstallationValues {
    if (!text) return {};
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      this.logger.warn('The installation settings saved are not valid JSON; ignored');
      return {};
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (!(INSTALLATION_KEYS as string[]).includes(k)) {
        this.logger.warn(`Installation setting ${k} is unknown; ignored`);
        continue;
      }
      const r = InstallationValueSchemas[k as InstallationKey].safeParse(v);
      if (r.success) out[k] = r.data;
      else this.logger.warn(`Installation setting ${k} saved is not valid; the default applies`);
    }
    return out;
  }

  /** The environment's values with the saved ones over them, a limit kept under its ceiling. */
  private merge(saved: InstallationValues, withSaved = true): EffectiveInstallation {
    const out: Record<string, unknown> = {};
    for (const k of INSTALLATION_KEYS) {
      const env = installationDefault(this.config, k);
      const v = withSaved ? saved[k] : undefined;
      if (v === undefined) {
        out[k] = env;
        continue;
      }
      // The environment may have lowered a ceiling since the value was saved.
      out[k] =
        typeof v === 'number' && (INSTALLATION_SETTINGS[k] as { ceiling?: boolean }).ceiling
          ? Math.min(v, env as number)
          : v;
    }
    return out as unknown as EffectiveInstallation;
  }
}
