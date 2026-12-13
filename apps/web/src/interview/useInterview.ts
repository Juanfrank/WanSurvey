import type { ShortcutSettings } from '@wansurvey/schema';
import {
  createInterview,
  respondentFromCase,
  type CompiledQuestionnaire,
  type InterviewSession,
  type InterviewState,
} from '@wansurvey/logic';
import type { Mode } from '@wansurvey/schema';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { geolocation } from '../browser.js';
import { InterviewClock } from './paradata.js';
import { isOffline } from './device.js';
import {
  alignCopy,
  InterviewStore,
  keepStorage,
  lowOnSpace,
  serverCopy,
  type LocalInterview,
  type NewOp,
} from './store.js';
import { Syncer } from './sync.js';
import {
  IdbSegmentStore,
  SegmentRecorder,
  drawnLocally,
  flushSegments,
  recorderMime,
} from './audio.js';
import { must } from '@wansurvey/schema';

export interface InterviewPayload {
  interview: {
    id: string;
    projectId: string;
    caseId: string | null;
    questionnaireId: string;
    version: number;
    mode: Mode;
    language: string;
    status: string;
    disposition: string | null;
    startedAt: string;
    /** When the server copy last changed (absent on a device copy). */
    updatedAt?: string;
    state: Partial<InterviewState>;
    /** The snapshot's version on the server, and whether this device wrote it. */
    stateVersion?: number;
    ownState?: boolean;
    activeMs: number;
    totalMs: number;
    deviceId: string;
    interviewer: string | null;
    entryPass?: number;
  };
  context: {
    externalId?: string;
    case?: Record<string, unknown>;
    /** Personal fields the questionnaire shows: piped where it puts them, never listed. */
    personal?: string[];
    /** Face to face: personal fields needed to reach the household, listed apart. */
    fieldwork?: string[];
    /** Face to face, when the project marks addresses as needed in the field. */
    addresses?: { value: string; label: string | null }[];
  };
  compiled: CompiledQuestionnaire;
  settings?: {
    capi?: { gps: 'off' | 'start_end'; gpsNotice: string };
    shortcuts?: ShortcutSettings;
    /** Whether this interview is recorded, and what to ask before (ADR 0001, decision 5). */
    audio?: { record: boolean; consentText?: string; consentVersion?: number };
  };
  lastSeq: number;
  serverTime: string;
  /** The interviewer's latest note on the interview (absent on a device copy). */
  lastNote?: { key: string; text: string; at: string } | null;
  /** Opened from this device's copy, with no connection. */
  offline?: boolean;
  /** Held by another device or browser: this one only shows it until it takes it over. */
  heldElsewhere?: HeldElsewhere;
}

/**
 * An interview held by another device: when that one last reached the server, and why this one
 * may not take it over (the case is downloaded there, or the project is closed), if so.
 */
export interface HeldElsewhere {
  lastSeenAt: string | null;
  refused: 'CHECKED_OUT_ELSEWHERE' | 'PROJECT_CLOSED' | null;
}

/**
 * - `saved`: the server has every change;
 * - `saving`: sending now;
 * - `local`: kept on this device, not yet on the server (offline or waiting);
 * - `error`: could not be kept on this device.
 */
export type SaveState = 'saved' | 'saving' | 'local' | 'error';

/**
 * Changes are sent a moment after the last one (answers given in a row go together), and
 * whatever is still pending every few seconds; with hundreds of devices in the field this sets
 * the server's load. Each device's period varies a little, so devices that came back online
 * together do not keep syncing in step.
 */
const SYNC_AFTER_CHANGE_MS = 2000;
const SYNC_EVERY_MS = 10_000;
const jitter = (ms: number) => Math.round(ms * (0.8 + Math.random() * 0.4));

/** Keeps a copy on this device of an interview the server has just started or resumed. */
export async function keepOnDevice(p: InterviewPayload, store?: InterviewStore) {
  const own = store ?? (await InterviewStore.open());
  try {
    await alignCopy(own, serverCopy(p));
  } finally {
    if (!store) own.close();
  }
}

/** This device's id (made on first use). */
export async function deviceId() {
  const store = await InterviewStore.open();
  try {
    return await store.deviceId();
  } finally {
    store.close();
  }
}

/** Starts (or resumes) an interview on a case and keeps a copy on this device. */
export async function startInterview(
  projectId: string,
  body: { caseId: string; questionnaireId: string; mode: Mode },
): Promise<InterviewPayload> {
  const store = await InterviewStore.open();
  try {
    const device = await store.deviceId();
    const p = await api<InterviewPayload>(`/projects/${projectId}/interviews`, {
      method: 'POST',
      body: { ...body, id: crypto.randomUUID(), deviceId: device },
    });
    await keepOnDevice(p, store);
    return p;
  } finally {
    store.close();
  }
}

const hasState = (s: unknown): s is Partial<InterviewState> =>
  !!s && typeof s === 'object' && Object.keys(s).length > 0;

/** The interview as this device has it, for opening with no connection (D2). */
async function localPayload(
  store: InterviewStore,
  local: LocalInterview,
): Promise<InterviewPayload | null> {
  const m = local.meta;
  if (!m) return null;
  const v = await store.getVersion(m.questionnaireVersionId);
  const c = await store.getCase(m.caseId);
  if (!v) return null;
  return {
    interview: {
      id: local.id,
      projectId: m.projectId,
      caseId: m.caseId,
      questionnaireId: '',
      version: v.version,
      mode: m.mode as Mode,
      language: m.language,
      status: 'in_progress',
      disposition: null,
      startedAt: m.startedAt,
      state: local.state ?? {},
      activeMs: local.activeMs,
      totalMs: local.totalMs,
      deviceId: await store.deviceId(),
      interviewer: null,
    },
    context: m.context,
    compiled: v.compiled as CompiledQuestionnaire,
    ...(c
      ? {
          settings: {
            capi: c.capi,
            ...(c.shortcuts ? { shortcuts: c.shortcuts } : {}),
            audio:
              c.audio && (await drawnLocally(local.id, c.audio.samplePercent))
                ? {
                    record: true,
                    consentText: c.audio.consentText,
                    consentVersion: c.audio.consentVersion,
                  }
                : { record: false },
          },
        }
      : {}),
    lastSeq: local.acked,
    serverTime: new Date().toISOString(),
    offline: true,
  };
}

/** The device's position, or why it could not be read (`gps` paradata, D4). */
function position(): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const geo = typeof navigator === 'undefined' ? undefined : geolocation();
    if (!geo) return resolve({ error: 'unavailable' });
    geo.getCurrentPosition(
      (p) =>
        resolve({
          lat: Math.round(p.coords.latitude * 1e6) / 1e6,
          lng: Math.round(p.coords.longitude * 1e6) / 1e6,
          accuracy: Math.round(p.coords.accuracy),
        }),
      (e) => resolve({ error: e.code === 1 ? 'denied' : 'unavailable' }),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}

/**
 * The interview on screen: the engine session, its copy on this device, the sync loop and the
 * timing. Every change is written to the device first, then sent; "Saved" means the server
 * has acknowledged everything.
 */
export function useInterview(id: string) {
  const [payload, setPayload] = useState<InterviewPayload | null>(null);
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [save, setSave] = useState<SaveState>('saved');
  const [problem, setProblem] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<HeldElsewhere | null>(null);
  /** Counts the loads: a takeover loads the interview again, as this device's now. */
  const [loads, setLoads] = useState(0);
  const [lowSpace, setLowSpace] = useState(false);
  /** The case is downloaded to this device (offline work). */
  const [onDevice, setOnDevice] = useState(false);
  /** Opened with answers already given: the interview is being taken up again. */
  const [resumed, setResumed] = useState<{
    updatedAt: string | null;
    serverTime: string;
    /** The latest note written on the interview: still on this device, or on the server. */
    note: string | null;
  } | null>(null);
  const [, setTick] = useState(0);
  /** Recording of the interview: not asked, waiting for the respondent's answer, on, or stopped. */
  const [audio, setAudio] = useState<'off' | 'ask' | 'recording' | 'declined'>('off');
  const audioRef = useRef<{ store: IdbSegmentStore; recorder: SegmentRecorder } | null>(null);
  const ref = useRef<{
    store: InterviewStore;
    syncer: Syncer;
    clock: InterviewClock;
    session: InterviewSession;
    lastKey: string | null;
    writes: Promise<unknown>;
    /** A send planned for shortly after the last change. */
    syncSoon?: ReturnType<typeof setTimeout>;
  } | null>(null);

  const refreshSave = useCallback(async () => {
    const r = ref.current;
    if (!r) return;
    const local = await r.store.get(id);
    const code = r.syncer.problems.get(id);
    setProblem(code ?? null);
    if (code) setSave('error');
    else setSave(local && local.seq > local.acked ? 'local' : 'saved');
  }, [id]);

  const sync = useCallback(
    async (opts: { force?: boolean; keepalive?: boolean } = {}) => {
      const r = ref.current;
      if (!r) return;
      await r.writes;
      const local = await r.store.get(id);
      if (!local || local.seq <= local.acked) return refreshSave();
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return setSave('local');
      setSave('saving');
      try {
        await r.syncer.flush([id], opts);
      } catch {
        // Kept on the device; the next try comes after a back-off.
      }
      await refreshSave();
    },
    [id, refreshSave],
  );

  /** Writes ops and the snapshot to the device, in order, then sends them. */
  const record = useCallback(
    (ops: NewOp[]) => {
      const r = ref.current;
      if (!r) return;
      const s = r.session;
      const snapshot = {
        state: s.state(),
        position: s.currentKey(),
        activeMs: r.clock.activeMs(),
        totalMs: r.clock.totalMs(),
      };
      r.writes = r.writes
        .then(() => r.store.record(id, ops, snapshot))
        .then(
          () => {
            setSave((st) => (st === 'error' ? st : 'local'));
            r.syncSoon ??= setTimeout(() => {
              r.syncSoon = undefined;
              void sync();
            }, SYNC_AFTER_CHANGE_MS);
          },
          () => setSave('error'),
        );
    },
    [id, sync],
  );

  const paradata = useCallback(
    (type: string, payloadData: Record<string, unknown> = {}): NewOp => ({
      kind: 'paradata',
      type,
      ...must(ref.current, 'a loaded interview').clock.at(),
      payload: payloadData,
    }),
    [],
  );

  /** Sends the segments waiting on this device; harmless to call at any time. */
  const flushAudio = useCallback(async () => {
    const a = audioRef.current;
    if (a) await flushSegments(a.store, id);
  }, [id]);

  /** Starts the recorder (consent already given) and sends what an earlier session left. */
  const startAudio = useCallback(async () => {
    const store = audioRef.current?.store ?? new IdbSegmentStore();
    const recorder = new SegmentRecorder(id, store, () => void flushSegments(store, id));
    audioRef.current = { store, recorder };
    if (await recorder.start()) {
      setAudio('recording');
      // A connection that comes back sends what waited for it.
      window.addEventListener('online', () => void flushSegments(store, id));
    } else {
      setAudio('declined');
    }
    void flushSegments(store, id);
  }, [id]);

  const initAudio = useCallback(
    async (p: InterviewPayload) => {
      const a = p.settings?.audio;
      if (!a?.record || p.interview.mode !== 'CAPI' || !recorderMime()) return;
      const store = new IdbSegmentStore();
      audioRef.current = { store, recorder: new SegmentRecorder(id, store) };
      const meta = await store.meta(id);
      if (!meta.decided) setAudio('ask');
      else if (meta.granted) await startAudio();
      else setAudio('declined');
    },
    [id, startAudio],
  );

  /** The respondent's answer: kept as paradata with the version of the text, then acted on. */
  const answerConsent = useCallback(
    async (granted: boolean) => {
      const a = audioRef.current;
      const version = payload?.settings?.audio?.consentVersion ?? 1;
      if (!a) return;
      await a.store.setMeta(id, { decided: true, granted });
      record([paradata('audio_consent', { granted, version })]);
      if (granted) await startAudio();
      else {
        await a.recorder.stop();
        setAudio('declined');
      }
    },
    [id, payload, record, paradata, startAudio],
  );

  // Load: the server copy, or this device's when it has changes the server lacks.
  useEffect(() => {
    let cancelled = false;
    // Set by the cleanup while loading: read through a call, as each await may change it.
    const stopped = () => cancelled;
    let store: InterviewStore | null = null;
    void (async () => {
      try {
        store = await InterviewStore.open();
        const deviceId = await store.deviceId();
        let local = await store.get(id);
        let p: InterviewPayload;
        // Started on this device and not yet on the server, or no connection: the device copy.
        const fromDevice = local?.start ? await localPayload(store, local) : null;
        if (fromDevice) p = fromDevice;
        else
          try {
            // Named, the device gets its own change numbers and learns if another holds it.
            p = await api<InterviewPayload>(
              `/interviews/${id}?deviceId=${encodeURIComponent(deviceId)}`,
            );
          } catch (e) {
            const copy = local && isOffline(e) ? await localPayload(store, local) : null;
            if (!copy) throw e;
            p = copy;
          }
        // The server's copy wins unless this device has changes of its own still to send on
        // the same state (another device or a reviewer may have gone on meanwhile).
        if (!p.offline) local = await alignCopy(store, serverCopy(p));
        const state = hasState(local?.state) ? local.state : p.interview.state;
        const s = createInterview(p.compiled, {
          mode: p.interview.mode,
          language: p.interview.language,
          seed: p.interview.id,
          now: () => new Date(p.interview.startedAt),
          context: {
            case: p.context.case ?? {},
            respondent: respondentFromCase(p.context.case ?? {}),
          },
          ...(hasState(state) ? { state: state } : {}),
        });
        s.drainEvents();
        const clock = new InterviewClock(p.serverTime, undefined, {
          activeMs: local?.activeMs ?? p.interview.activeMs,
          totalMs: local?.totalMs ?? p.interview.totalMs,
        });
        if (stopped()) return;
        ref.current = {
          store,
          syncer: new Syncer(store, deviceId),
          clock,
          session: s,
          lastKey: s.currentKey(),
          writes: Promise.resolve(),
        };
        clock.enter(s.currentKey());
        setOnDevice(!!local?.meta);
        setProblem(null);
        setElsewhere(p.heldElsewhere ?? null);
        setPayload(p);
        setSession(s);
        // Held by another device: shown, not worked, so nothing is written here until this
        // device takes it over (what it wrote would be refused, and the page would say so).
        if (p.heldElsewhere) {
          setResumed(null);
          setSave('saved');
          return;
        }
        const fresh = !hasState(state);
        // The server's time of the last change, when its copy is the latest one.
        const ahead = !!local && (!!local.start || local.seq > local.acked);
        const taken = s.state().visited.length > 0 && s.status().state === 'in_progress';
        // A note not sent yet is newer than any the server has.
        const unsent = taken
          ? (await store.pending(id, 100_000))
              .map((op) =>
                op.kind === 'paradata' && op.type === 'note_added' ? op.payload.text : null,
              )
              .filter((x): x is string => typeof x === 'string' && !!x)
              .pop()
          : undefined;
        if (stopped()) return;
        setResumed(
          taken
            ? {
                updatedAt: p.offline || ahead ? null : (p.interview.updatedAt ?? null),
                serverTime: p.serverTime,
                note: unsent ?? p.lastNote?.text ?? null,
              }
            : null,
        );
        record([paradata('enter_question', { key: s.currentKey(), resumed: !fresh })]);
        if (fresh && p.settings?.capi?.gps === 'start_end' && p.interview.mode === 'CAPI')
          void position().then((at) => record([paradata('gps', { when: 'start', ...at })]));
        void initAudio(p);
        void keepStorage();
        setLowSpace(await lowOnSpace());
      } catch (e) {
        if (!stopped()) setError(e);
      }
    })();
    return () => {
      cancelled = true;
      store?.close();
    };
  }, [id, record, paradata, initAudio, loads]);

  /**
   * Continues here an interview held by another device (or one that took it from this one):
   * the server moves it to this device and the other one's unsent changes are refused from now
   * on. This device's own unsent changes go on, unless the other one changed the interview
   * since (see `alignCopy`). Then the interview loads again, as this device's.
   */
  const takeOver = useCallback(async () => {
    const store = await InterviewStore.open();
    try {
      const p = await api<InterviewPayload>(`/interviews/${id}/takeover`, {
        method: 'POST',
        body: { deviceId: await store.deviceId() },
      });
      await keepOnDevice(p, store);
    } finally {
      store.close();
    }
    // Nothing more is sent from the copy on screen: the load that follows makes a new one.
    ref.current = null;
    setLoads((n) => n + 1);
  }, [id]);

  /** After every change in the runner: answer history, navigation paradata, then save. */
  const onChange = useCallback(() => {
    const r = ref.current;
    if (!r) return;
    const s = r.session;
    const ops: NewOp[] = s.drainEvents().map((e) => ({
      kind: 'answer',
      variable: e.key,
      oldValue: e.oldValue ?? null,
      newValue: e.newValue ?? null,
      at: r.clock.at().at,
      source: e.source,
      reason: e.reason ?? null,
    }));
    const cleared = ops.filter((o) => o.kind === 'answer' && o.reason === 'path_change');
    if (cleared.length)
      ops.push(
        paradata('answers_cleared', {
          keys: cleared.map((o) => (o.kind === 'answer' ? o.variable : '')),
        }),
      );
    const key = s.currentKey();
    if (key !== r.lastKey) {
      const left = r.clock.enter(key);
      if (left) ops.push(paradata('leave_question', { key: left.left, ms: left.ms }));
      const path = s.pathKeys();
      if (key && r.lastKey && path.indexOf(key) < path.indexOf(r.lastKey))
        ops.push(paradata('navigate_back', { from: r.lastKey, to: key }));
      if (key) ops.push(paradata('enter_question', { key }));
      r.lastKey = key;
    }
    if (ops.length) record(ops);
    setTick((n) => n + 1);
  }, [record, paradata]);

  // Send every few seconds, when back online, and when the page is hidden or closed. On hiding
  // the send asks for keepalive, which `api` grants only within the browser's budget
  // (`KEEPALIVE_MAX_BYTES`): a larger outbox goes as a plain request, and what a closing page
  // cuts short stays in the outbox for the next send.
  useEffect(() => {
    if (!session) return;
    const timer = setInterval(() => void sync(), jitter(SYNC_EVERY_MS));
    // Back online: soon, but not at the same instant as every other device in the area.
    const online = () => setTimeout(() => void sync({ force: true }), Math.random() * 3000);
    const offline = () => setSave((s) => (s === 'saved' ? s : 'local'));
    const visibility = () => {
      const r = ref.current;
      if (!r) return;
      if (document.visibilityState === 'hidden') {
        r.clock.hidden();
        record([paradata('focus_lost')]);
        void sync({ force: true, keepalive: true });
      } else {
        const ms = r.clock.visible();
        record([paradata('focus_gained', { hiddenMs: Math.round(ms) })]);
      }
    };
    const leave = () => void sync({ force: true, keepalive: true });
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', leave);
    return () => {
      clearInterval(timer);
      if (ref.current?.syncSoon) clearTimeout(ref.current.syncSoon);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', leave);
    };
  }, [session, sync, record, paradata]);

  const pause = useCallback(() => {
    ref.current?.clock.pause();
    record([paradata('pause', { key: ref.current?.session.currentKey() })]);
    setTick((n) => n + 1);
  }, [record, paradata]);

  const resume = useCallback(() => {
    const ms = ref.current?.clock.resume() ?? 0;
    record([paradata('resume', { ms: Math.round(ms) })]);
    setTick((n) => n + 1);
  }, [record, paradata]);

  const note = useCallback(
    (text: string) =>
      record([paradata('note_added', { key: ref.current?.session.currentKey(), text })]),
    [record, paradata],
  );

  /** Date and duration written on a paper form (P4). */
  const paperMeta = useCallback(
    (meta: { date: string | null; minutes: number | null }) =>
      record([paradata('paper_meta', meta)]),
    [record, paradata],
  );

  const setLanguage = useCallback(
    (lang: string) => {
      const r = ref.current;
      if (!r) return;
      const from = r.session.state().language;
      r.session.setLanguage(lang);
      record([paradata('language_switch', { from, to: lang })]);
      setTick((n) => n + 1);
    },
    [record, paradata],
  );

  /**
   * Sends everything, then submits; the server re-checks the path. With no connection (or an
   * interview the server has not seen yet) the submission waits on the device and is sent by
   * the next sync: `queued`.
   */
  const submit = useCallback(async (): Promise<{ status: string; disposition: string | null }> => {
    const r = must(ref.current, 'a loaded interview');
    if (payload?.settings?.capi?.gps === 'start_end' && payload.interview.mode === 'CAPI')
      record([paradata('gps', { when: 'end', ...(await position()) })]);
    // The recording ends with the interview; what is on the device goes up when it can.
    if (audioRef.current) {
      await audioRef.current.recorder.stop();
      setAudio('off');
    }
    await r.writes;
    const offline = () => typeof navigator !== 'undefined' && navigator.onLine === false;
    // Everything must be acknowledged first; a send already under way is waited for.
    for (let i = 0; i < 20 && !offline(); i++) {
      await sync({ force: true });
      const now = await r.store.get(id);
      if (now && now.seq <= now.acked && !now.start) break;
      await new Promise((ok) => setTimeout(ok, 250));
    }
    const local = await r.store.get(id);
    const body = { seq: local?.seq ?? 0, path: r.session.pathKeys() };
    const disposition = r.session.status().disposition ?? 'COMPLETE';
    const queue = async () => {
      await r.store.patch(id, { submit: body });
      if (local?.meta)
        await r.store.patchCase(local.meta.caseId, { status: 'queued', disposition });
      return { status: 'queued', disposition };
    };
    // Only interviews on this device can wait to be sent by its next sync (D2).
    const canQueue = !!local?.meta;
    const unsent = !!local && (!!local.start || local.seq > local.acked);
    if (canQueue && (offline() || unsent)) return queue();
    try {
      const res = await api<{ status: string; disposition: string }>(`/interviews/${id}/submit`, {
        method: 'POST',
        body: { deviceId: await r.store.deviceId(), ...body },
      });
      await r.store.remove(id);
      void flushAudio();
      if (local?.meta)
        await r.store.patchCase(local.meta.caseId, {
          status: 'done',
          disposition: res.disposition,
        });
      return res;
    } catch (e) {
      if (canQueue && isOffline(e)) return queue();
      throw e;
    }
  }, [id, sync, payload, record, paradata, flushAudio]);

  return {
    payload,
    session,
    error,
    save,
    problem,
    elsewhere,
    takeOver,
    lowSpace,
    onDevice,
    resumed,
    clock: ref.current?.clock ?? null,
    onChange,
    pause,
    resume,
    note,
    paperMeta,
    setLanguage,
    submit,
    sync,
    audio,
    answerConsent,
    stopRecording: () => answerConsent(false),
  };
}
