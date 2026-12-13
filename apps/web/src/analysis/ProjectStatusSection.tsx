import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import type { Project } from '../types/project.js';
import { FoldedHelp } from '../ui/fields.js';
import { useNote } from '../i18n-messages.js';
import { Button, ErrorText, QueryState } from '../routes/ui.js';
import { wordsLocale } from '../format.js';
import { setupKey, stepsLeft, useSetupStatus } from '../wizard/hooks.js';
import { queryKeys, useSaveMutation } from '../queries.js';
import { useConfirm } from '../ui/confirm.js';
import { useCan } from '../ui/useCan.js';

type Status = 'draft' | 'active' | 'closed' | 'archived';
type Action = 'activate' | 'close' | 'reopen' | 'archive' | 'restore' | 'backToDraft';

/** The moves from each status, the main one first. */
const MOVES: Record<Status, { action: Action; to: Status }[]> = {
  draft: [{ action: 'activate', to: 'active' }],
  active: [
    { action: 'close', to: 'closed' },
    { action: 'backToDraft', to: 'draft' },
  ],
  closed: [
    { action: 'archive', to: 'archived' },
    { action: 'reopen', to: 'active' },
  ],
  archived: [{ action: 'restore', to: 'closed' }],
};

interface Closeout {
  status: string;
  openCases: number;
  openInterviews: number;
  pendingReview: number;
  exportsDone: number;
  lastExportAt: string | null;
  activeShareLinks: number;
  projectMembers: number;
  /** Cases downloaded to devices and not given back. */
  casesOnDevices?: number;
  /** People whose only roles here are field roles: they stop seeing the project once closed. */
  fieldPeople?: number;
  closedAt?: string | null;
  /** Pending cases that closing closes now (with their final disposition). */
  casesToClose?: number;
  /** Open cases closing leaves open: on a device or being interviewed. */
  casesKeptOpen?: number;
  /** Cases the project's closing closed and are still closed (reopening gives them back). */
  casesClosedByClosing?: number;
  /** Until when the latest export's file can be downloaded (null: kept, or no export). */
  lastExportAvailableUntil?: string | null;
}

/** A line of the checklist: what it says, whether it needs attention, and where to fix it. */
interface Item {
  key: string;
  text: string;
  open: boolean;
  link?: { tab: string; text: string };
}

/**
 * The project's life cycle (draft → active → closed → archived) with explicit moves, and what
 * is still open before closing or archiving it. The change is audited by the API.
 */
export function ProjectStatusSection({ project }: { project: Project }) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [message, setMessage] = useNote();
  const [error, setError] = useNote();
  const status = (project.status in MOVES ? project.status : 'draft') as Status;
  // Whoever can review here gets a link to the queue; the others are told who can.
  const canReview = useCan('interviews.review', project.id);
  const canExport = useCan('exports.run', project.id);
  const closeout = useQuery({
    queryKey: ['closeout', project.id],
    queryFn: () => api<Closeout>(`/projects/${project.id}/closeout`),
    enabled: status !== 'draft',
  });
  // From a draft: the setup steps not done yet (ADR 0003), named before activating anyway.
  const setup = useSetupStatus(project.id, status === 'draft');
  const left = status === 'draft' ? stepsLeft(setup.data) : [];
  const move = useSaveMutation({
    mutationFn: ({ to, force }: { to: Status; force?: boolean }) =>
      api<Project & { casesClosed?: number; casesReopened?: number }>(`/projects/${project.id}`, {
        method: 'PATCH',
        body: { status: to, ...(force ? { force: true } : {}) },
      }),
    onSuccess: async (p) => {
      const { casesClosed, casesReopened, ...row } = p;
      qc.setQueryData(queryKeys.project(project.id), row);
      setError(null);
      const status = { key: `app.projectStatus.${p.status}` };
      setMessage(
        casesClosed
          ? { key: 'analysis.lifecycle.changedClosed', vars: { status, count: casesClosed } }
          : casesReopened
            ? { key: 'analysis.lifecycle.changedReopened', vars: { status, count: casesReopened } }
            : { key: 'analysis.lifecycle.changed', vars: { status } },
      );
    },
    invalidate: [
      ['projects'],
      ['closeout', project.id],
      setupKey(project.id),
      ['cases', project.id],
    ],
    onError: (e) => {
      setMessage(null);
      setError({ error: e });
    },
  });
  const date = (iso: string) =>
    new Date(iso).toLocaleDateString(wordsLocale(i18n.language), { dateStyle: 'medium' });
  const c = closeout.data;
  // Items that still need attention are marked; the rest are plain.
  // The latest export's file is deleted after a few days: not "done" for good.
  const expiresOn = c?.lastExportAvailableUntil ? date(c.lastExportAvailableUntil) : null;
  const items: Item[] = c
    ? [
        {
          key: 'openCases',
          text: t('analysis.lifecycle.openCases', { count: c.openCases }),
          open: c.openCases > 0,
        },
        // What closing does to them, said before; once closed, what reopening gives back.
        ...(status === 'active' && c.casesToClose
          ? [
              {
                key: 'casesToClose',
                text: t('analysis.lifecycle.casesToClose', { count: c.casesToClose }),
                open: true,
              },
            ]
          : []),
        ...(status === 'active' && c.casesKeptOpen
          ? [
              {
                key: 'casesKeptOpen',
                text: t('analysis.lifecycle.casesKeptOpen', { count: c.casesKeptOpen }),
                open: true,
              },
            ]
          : []),
        ...(status === 'closed' && c.casesClosedByClosing
          ? [
              {
                key: 'casesClosedByClosing',
                text: t('analysis.lifecycle.casesClosedByClosing', {
                  count: c.casesClosedByClosing,
                }),
                open: false,
              },
            ]
          : []),
        {
          key: 'openInterviews',
          text: t('analysis.lifecycle.openInterviews', { count: c.openInterviews }),
          open: c.openInterviews > 0,
        },
        {
          key: 'pendingReview',
          // Pending reviews stay as they are when the project closes; who can still finish
          // them then is said (see analysis.lifecycle.pendingReviewClosing).
          text: c.pendingReview
            ? `${t('analysis.lifecycle.pendingReview', { count: c.pendingReview })}. ${t(
                status === 'active'
                  ? 'analysis.lifecycle.pendingReviewClosing'
                  : 'analysis.lifecycle.pendingReviewClosed',
              )}`
            : t('analysis.lifecycle.pendingReview', { count: 0 }),
          open: c.pendingReview > 0,
          ...(c.pendingReview && canReview
            ? { link: { tab: 'review', text: t('analysis.lifecycle.reviewQueue') } }
            : {}),
        },
        {
          key: 'exports',
          text:
            c.exportsDone && c.lastExportAt
              ? `${t('analysis.lifecycle.exportsDone', {
                  count: c.exportsDone,
                  date: date(c.lastExportAt),
                })}${expiresOn ? `. ${t('analysis.lifecycle.exportsExpire', { date: expiresOn })}` : ''}`
              : t('analysis.lifecycle.noExport'),
          // Files that will be deleted are not a final copy: kept open until downloaded.
          open: !c.exportsDone || !!expiresOn,
          ...(canExport
            ? { link: { tab: 'exports', text: t('analysis.lifecycle.exportsLink') } }
            : {}),
        },
        {
          key: 'activeShareLinks',
          text: t('analysis.lifecycle.activeShareLinks', { count: c.activeShareLinks }),
          open: c.activeShareLinks > 0,
        },
        {
          key: 'projectMembers',
          text: t('analysis.lifecycle.projectMembers', { count: c.projectMembers }),
          open: c.projectMembers > 0,
        },
        // What closing changes for people and devices: said before, so it is no surprise.
        ...(status === 'active' && c.fieldPeople
          ? [
              {
                key: 'fieldPeople',
                text: t('analysis.lifecycle.fieldPeople', { count: c.fieldPeople }),
                open: true,
              },
            ]
          : []),
        ...(c.casesOnDevices
          ? [
              {
                key: 'casesOnDevices',
                text: t('analysis.lifecycle.casesOnDevices', { count: c.casesOnDevices }),
                open: true,
              },
            ]
          : []),
      ]
    : [];
  const closed = status === 'closed' || status === 'archived';
  /**
   * Back to draft stops fieldwork at once, as closing does, but without the field roles losing
   * the project: what stops, and what is waiting now (from the checklist), is said first.
   */
  const backToDraftAsk = () => {
    const waiting = [
      c?.openInterviews
        ? t('analysis.lifecycle.draftEffects.openInterviews', { count: c.openInterviews })
        : '',
      c?.casesOnDevices
        ? t('analysis.lifecycle.draftEffects.casesOnDevices', { count: c.casesOnDevices })
        : '',
    ].filter(Boolean);
    return {
      title: t('analysis.lifecycle.draftEffects.title', { name: project.name }),
      message: [
        t('analysis.lifecycle.draftEffects.stops'),
        (['field', 'web', 'paper'] as const)
          .map((k) => `• ${t(`analysis.lifecycle.draftEffects.${k}`)}`)
          .join('\n'),
        ...waiting,
        t('analysis.lifecycle.draftEffects.stays'),
      ].join('\n\n'),
      confirmLabel: t('analysis.lifecycle.actions.backToDraft'),
      danger: true,
    };
  };

  /**
   * Closing or archiving, confirmed with what it does now: the open cases that close (and the
   * ones left open), the reviews left pending, and export files that will be deleted.
   */
  const closeAsk = (action: 'close' | 'archive') =>
    [
      t(`analysis.lifecycle.confirm.${action}`, { name: project.name }),
      action === 'close' && c?.casesToClose
        ? t('analysis.lifecycle.casesToClose', { count: c.casesToClose })
        : '',
      action === 'close' && c?.casesKeptOpen
        ? t('analysis.lifecycle.casesKeptOpen', { count: c.casesKeptOpen })
        : '',
      action === 'close' && c?.pendingReview
        ? `${t('analysis.lifecycle.pendingReview', { count: c.pendingReview })}. ${t(
            'analysis.lifecycle.pendingReviewClosing',
          )}`
        : '',
      action === 'archive' && expiresOn
        ? t('analysis.lifecycle.archiveExports', { date: expiresOn })
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');

  return (
    <section
      aria-labelledby="lifecycle-title"
      className="flex max-w-3xl flex-col gap-4"
      data-testid="project-status"
    >
      <h3 id="lifecycle-title" className="text-lg font-semibold">
        {t('analysis.lifecycle.title')}
      </h3>
      <FoldedHelp className="-mt-3 max-w-prose">{t('analysis.lifecycle.help')}</FoldedHelp>
      <p className="font-medium" data-testid="project-status-current">
        {t('analysis.lifecycle.current', { status: t(`analysis.lifecycle.states.${status}`) })}
      </p>
      {closed ? (
        <div className="flex flex-col gap-1" data-testid="project-closed-note">
          {c?.closedAt ? (
            <p>{t('analysis.lifecycle.closedSince', { date: date(c.closedAt) })}</p>
          ) : null}
          {status === 'closed' ? (
            <p className="text-slate-600">{t('analysis.lifecycle.reopenHelp')}</p>
          ) : null}
        </div>
      ) : null}
      {status === 'active' ? (
        <div
          className="flex flex-col gap-1 rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2"
          data-testid="close-effects"
        >
          <h4 className="font-medium">{t('analysis.lifecycle.effects.title')}</h4>
          <ul className="list-disc pl-5 text-sm">
            {(['fieldwork', 'cases', 'web', 'access', 'devices', 'stays'] as const).map((k) => (
              <li key={k} data-effect={k}>
                {t(`analysis.lifecycle.effects.${k}`)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {left.length ? (
        <div
          className="flex flex-col gap-1 rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2"
          data-testid="setup-left"
        >
          <p className="font-medium">{t('wizard.activate.missing')}</p>
          <ul className="list-disc pl-5 text-sm">
            {left.map((s) => (
              <li key={s.step} data-step={s.step}>
                {t(`wizard.steps.${s.step}`)}
              </li>
            ))}
          </ul>
          <Link
            to="/projects/$projectId/setup"
            params={{ projectId: project.id }}
            className="touch-link self-start text-sm font-semibold text-indigo-ink-700 underline"
          >
            {t('wizard.banner.link')}
          </Link>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        {MOVES[status].map((m, i) => (
          <Button
            key={m.action}
            type="button"
            variant={i === 0 ? 'primary' : 'secondary'}
            // From a draft, once the setup steps are known.
            disabled={move.isPending || (m.action === 'activate' && setup.isPending)}
            onClick={async () => {
              // Activating a draft with setup steps missing: said by name, and confirmed.
              // (When the steps cannot be read, it is asked all the same.)
              const force =
                m.action === 'activate' && (setup.isError || (!!setup.data && !setup.data.ready));
              const ask = force
                ? left.length
                  ? t('wizard.activate.confirm', {
                      steps: left.map((s) => t(`wizard.steps.${s.step}`)).join(', '),
                    })
                  : t('wizard.activate.confirmUnknown')
                : m.action === 'close' || m.action === 'archive'
                  ? closeAsk(m.action)
                  : null;
              if (m.action === 'backToDraft') {
                if (!(await confirm(backToDraftAsk()))) return;
              } else if (ask && !(await confirm({ message: ask }))) return;
              move.mutate({ to: m.to, force });
            }}
          >
            {t(`analysis.lifecycle.actions.${m.action}`)}
          </Button>
        ))}
        <p role="status" aria-live="polite" data-testid="lifecycle-message">
          {message}
        </p>
      </div>
      <ErrorText>{error}</ErrorText>
      {status !== 'draft' ? (
        <div className="flex flex-col gap-2">
          <h4 className="font-medium">{t('analysis.lifecycle.checklist')}</h4>
          <p className="text-slate-600">{t('analysis.lifecycle.checklistHelp')}</p>
          <QueryState query={closeout}>
            <ul className="flex flex-col gap-1" data-testid="closeout">
              {items.map((it) => (
                <li key={it.key} data-item={it.key} data-open={it.open} className="flex gap-2">
                  <span
                    aria-hidden="true"
                    className={it.open ? 'text-amber-ink-900' : 'text-emerald-ink-900'}
                  >
                    {it.open ? '!' : '✓'}
                  </span>
                  <span>
                    {it.text}
                    {it.link ? (
                      <>
                        {' '}
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.id }}
                          search={{ tab: it.link.tab }}
                          className="touch-link text-indigo-ink-700 underline"
                        >
                          {it.link.text}
                        </Link>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </QueryState>
        </div>
      ) : null}
    </section>
  );
}
