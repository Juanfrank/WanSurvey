import type { ComponentProps, RefObject } from 'react';
import { EditorHeader } from './EditorHeader.js';
import { ItemProblems } from './ItemProblems.js';
import { useTranslation } from 'react-i18next';
import { Drawer } from '../../routes/ui.js';
import { smallBtn } from '../../ui/fields.js';
import { ItemEditor } from '../ItemEditor.js';
import { SETTINGS_ID } from '../Outline.js';
import { CommentsPanel } from '../CommentsPanel.js';
import { type Draft } from '../tree.js';
import { type DraftApi } from '../useDraft.js';
import { QuietItemContext } from '../context.js';

/** The selected item's editor, with its header, problems and the comments drawer. */
export function EditorColumn({
  d,
  quiet,
  draft,
  selected,
  setSelected,
  canEdit,
  canComment,
  sameItem,
  openOnItem,
  commentsLabel,
  commentsOpen,
  setCommentsOpen,
  setSavingToLibrary,
  lang,
  variables,
  renameTick,
  editorRef,
  projectId,
  qid,
  onGoSettings,
}: {
  d: DraftApi;
  /** The selected item has no wording yet: its problems wait until it is left. */
  quiet: boolean;
  draft: Draft;
  selected: string;
  setSelected: (id: string) => void;
  canEdit: boolean;
  canComment: boolean;
  sameItem: string[] | undefined;
  openOnItem: number;
  commentsLabel: string;
  commentsOpen: boolean;
  setCommentsOpen: (open: boolean) => void;
  setSavingToLibrary: (saving: boolean) => void;
  lang: string;
  variables: ComponentProps<typeof ItemEditor>['variables'];
  renameTick: number;
  editorRef: RefObject<HTMLElement | null>;
  projectId: string;
  qid: string;
  /** Opens the questionnaire's general settings (from the comments panel). */
  onGoSettings: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <section
        ref={editorRef}
        tabIndex={-1}
        aria-label={t('designer.editor')}
        className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm focus:outline-none max-sm:p-3"
      >
        {sameItem?.length ? (
          <p
            className="mb-3 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-ink-950"
            data-testid="same-item"
          >
            {t('designer.collab.sameItem', {
              who: sameItem.join(', '),
            })}
          </p>
        ) : null}
        <EditorHeader
          draft={draft}
          selected={selected}
          onGo={setSelected}
          comments={
            <button
              type="button"
              className={`${smallBtn} shrink-0 whitespace-nowrap px-2`}
              aria-haspopup="dialog"
              title={commentsLabel}
              onClick={() => setCommentsOpen(true)}
              data-testid="comments-open"
            >
              {/* Compact, so the item's name keeps the room: 💬 and the count. */}
              <span aria-hidden="true">💬 {openOnItem}</span>
              <span className="sr-only">{commentsLabel}</span>
            </button>
          }
          onSave={
            canEdit && selected !== SETTINGS_ID && !draft.sections.some((x) => x.id === selected)
              ? () => setSavingToLibrary(true)
              : undefined
          }
        />
        <ItemProblems
          diagnostics={quiet ? [] : d.diagnostics.filter((x) => x.itemId === selected)}
        />
        <fieldset disabled={!canEdit} className="min-w-0">
          {selected === SETTINGS_ID ? (
            <p className="text-sm text-slate-600">
              {/* "Add a section" only while there is nothing to pick. */}
              {draft.sections.length === 0 ? t('designer.emptyEditor') : t('designer.pickItem')}
            </p>
          ) : (
            <QuietItemContext.Provider value={quiet}>
              <ItemEditor
                key={selected}
                draft={draft}
                id={selected}
                lang={lang}
                variables={variables}
                change={d.change}
                focusNameSignal={renameTick}
                select={setSelected}
              />
            </QuietItemContext.Provider>
          )}
        </fieldset>
      </section>
      {commentsOpen ? (
        <Drawer
          title={
            selected === SETTINGS_ID
              ? t('designer.comments.general')
              : t('designer.comments.onItem', { id: selected })
          }
          onClose={() => setCommentsOpen(false)}
        >
          <CommentsPanel
            bare
            projectId={projectId}
            qid={qid}
            itemId={selected === SETTINGS_ID ? null : selected}
            canWrite={canComment}
            onGoTo={(id) => {
              setCommentsOpen(false);
              if (id) setSelected(id);
              else onGoSettings();
            }}
          />
        </Drawer>
      ) : null}
    </div>
  );
}
