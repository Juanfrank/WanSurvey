import { NameField } from './NameField.js';
import { SaveStatus } from './SaveStatus.js';
import { MenuUndo } from './MenuUndo.js';
import { Link } from '@tanstack/react-router';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../routes/ui.js';
import { HeaderMore, PageHeader } from '../../routes/PageHeader.js';
import { PublishIcon } from '../../routes/icons.js';
import { type DraftApi } from '../useDraft.js';

/** The breadcrumb, with the questionnaire's name as the page's h1, and the tools on narrow screens. */
export function DesignerHeader({
  projectId,
  projectName,
  d,
  canEdit,
  canPublish,
  phoneBar,
  editingName,
  setEditingName,
  wideTools,
  tools,
  langTool,
  setPublishing,
}: {
  projectId: string;
  projectName: string | undefined;
  d: DraftApi;
  canEdit: boolean;
  canPublish: boolean;
  phoneBar: boolean;
  editingName: boolean;
  setEditingName: (editing: boolean) => void;
  wideTools: boolean;
  tools: ReactNode;
  langTool: ReactNode;
  setPublishing: (publishing: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <PageHeader
      nowrap
      parents={[
        <Link key="all" to="/projects" title={t('designer.projects')} className="hover:underline">
          {t('designer.projects')}
        </Link>,
        <Link
          key="p"
          to="/projects/$projectId"
          params={{ projectId }}
          title={projectName}
          className="hover:underline"
        >
          {projectName ?? t('designer.project')}
        </Link>,
      ]}
      title={
        <>
          {/* The name is said once: here, as the page's h1, and edited in place (the
                      toolbar below does not repeat it). It grows with the name and is cut short
                      with "…" when the row has no room (shown whole on pointing). */}
          {canEdit ? (
            <NameField
              name={d.name}
              onRename={d.rename}
              compact={phoneBar}
              editing={editingName}
              onEditing={setEditingName}
            />
          ) : (
            <span className="truncate" title={d.name}>
              {d.name || t('designer.untitled')}
            </span>
          )}
          {/* Not shown: lets the breadcrumb measure itself again when the name
                      changes (an input has no text of its own). */}
          <span hidden>{d.name}</span>
        </>
      }
      actions={wideTools ? null : tools}
      // No "‹" in the phone's bar: ☰ leads to the project, and the name keeps the
      // room (it was cut to a few letters).
      phoneBack={false}
      // On a phone's bar, at most two actions beside the name (R3): Publish, with a
      // short word, and «⋯» with undo, redo and the content language; before them
      // the save state as a dot, only when it is not "saved".
      phoneActions={
        // While the name is edited on a phone, it has the bar to itself.
        wideTools || editingName ? null : (
          <>
            {d.status === 'saved' ? null : <SaveStatus status={d.status} dot />}
            {canPublish ? (
              // An icon named "Publish": a word would leave the name 5 letters.
              <Button
                type="button"
                className="grid h-10 w-10 flex-none place-items-center px-0! py-0!"
                onClick={() => setPublishing(true)}
                disabled={d.status === 'conflict'}
                aria-label={t('designer.publish.short')}
                title={t('designer.publish.short')}
              >
                <PublishIcon className="h-5 w-5" />
              </Button>
            ) : null}
            <HeaderMore label={t('designer.barMore')}>
              {canEdit ? (
                <>
                  <MenuUndo
                    sign="↶"
                    label={t('designer.undo')}
                    disabled={!d.canUndo}
                    onClick={d.undo}
                  />
                  <MenuUndo
                    sign="↷"
                    label={t('designer.redo')}
                    disabled={!d.canRedo}
                    onClick={d.redo}
                  />
                </>
              ) : null}
              {langTool}
            </HeaderMore>
          </>
        )
      }
    />
  );
}
