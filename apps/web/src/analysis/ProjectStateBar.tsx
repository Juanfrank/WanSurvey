import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { dateOnly } from '../format.js';
import { Badge, type Tone } from '../routes/ui.js';
import type { Project } from '../types/project.js';

type State = 'draft' | 'active' | 'closed' | 'archived';
const STATES: readonly State[] = ['draft', 'active', 'closed', 'archived'];

const TONE: Record<State, Tone> = {
  draft: 'warning',
  active: 'success',
  closed: 'info',
  archived: 'neutral',
};

/**
 * The project's state under its title, on every tab: its name (Draft, In the field, Closed,
 * Archived), what it means in one line (not for In the field: the label says it) and, for
 * whoever runs the project, where to change it.
 * Before this the page looked the same before and after fieldwork opened, and after it closed:
 * only Settings → Project status said which it was. A draft's next step (finish the setup, open
 * fieldwork) is the setup banner under this line.
 */
export function ProjectStateBar({ project, manage }: { project: Project; manage: boolean }) {
  const { t } = useTranslation();
  const state = (STATES as readonly string[]).includes(project.status)
    ? (project.status as State)
    : 'draft';
  const closedOn = project.closedAt ? dateOnly(project.closedAt, project.timezone) : null;
  return (
    <p
      className="-mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-700"
      data-testid="project-state"
      data-state={state}
    >
      <Badge tone={TONE[state]} dot={state === 'active'}>
        {t(`analysis.state.name.${state}`)}
      </Badge>
      {/* "In the field" needs no gloss; the other states say what they mean for the work. */}
      {state === 'active' ? null : (
        <span>
          {closedOn && (state === 'closed' || state === 'archived')
            ? t(`analysis.state.meaningOn.${state}`, { date: closedOn })
            : t(`analysis.state.meaning.${state}`)}
        </span>
      )}
      {/* Closing, reopening and archiving ask first and list what changes: in the settings. */}
      {manage && (state === 'closed' || state === 'archived') ? (
        <Link
          to="/projects/$projectId"
          params={{ projectId: project.id }}
          search={{ tab: 'settings', topic: 'status' }}
          className="touch-link font-medium text-indigo-ink-700 underline"
        >
          {t(`analysis.state.action.${state}`)}
        </Link>
      ) : null}
    </p>
  );
}
