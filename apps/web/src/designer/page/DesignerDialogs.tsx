import type { Note } from '../../i18n-messages.js';
import { useTranslation } from 'react-i18next';
import { Button } from '../../routes/ui.js';
import { Dialog } from '../../ui/Dialog.js';
import { PublishDialog } from '../PublishDialog.js';
import { InsertFromLibraryDialog, SaveToLibraryDialog } from '../LibraryDialogs.js';
import { type Draft } from '../tree.js';
import { type DraftApi } from '../useDraft.js';
import { timeOnly } from '../../format.js';

/** The dialogs of the page: publish, insert from or save to the library, and the save conflict. */
export function DesignerDialogs({
  projectId,
  qid,
  d,
  draft,
  selected,
  setSelected,
  publishing,
  setPublishing,
  libraryAt,
  setLibraryAt,
  savingToLibrary,
  setSavingToLibrary,
  setMessage,
  setNotice,
  setTab,
  onGoSettings,
}: {
  projectId: string;
  qid: string;
  d: DraftApi;
  draft: Draft;
  selected: string;
  setSelected: (id: string) => void;
  publishing: boolean;
  setPublishing: (publishing: boolean) => void;
  libraryAt: { after: string | null; inside: boolean } | null;
  setLibraryAt: (at: { after: string | null; inside: boolean } | null) => void;
  savingToLibrary: boolean;
  setSavingToLibrary: (saving: boolean) => void;
  setMessage: (note: Note) => void;
  setNotice: (note: Note) => void;
  setTab: (sub: string) => void;
  /** Opens the questionnaire's own settings (its title, languages). */
  onGoSettings: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {publishing ? (
        <PublishDialog
          projectId={projectId}
          qid={qid}
          draft={draft}
          flush={d.flush}
          onClose={() => setPublishing(false)}
          onPublished={(v) => {
            setPublishing(false);
            setMessage({ key: 'designer.publish.done', vars: { version: v } });
            setTab('versions');
          }}
          onGoTo={(id) => {
            setPublishing(false);
            if (id === null) onGoSettings();
            else {
              setSelected(id);
              setTab('design');
            }
          }}
        />
      ) : null}
      {libraryAt ? (
        <InsertFromLibraryDialog
          draft={draft}
          afterId={libraryAt.after}
          inside={libraryAt.inside}
          onClose={() => setLibraryAt(null)}
          onInsert={(next, newId, msg) => {
            d.change(next);
            setSelected(newId);
            setLibraryAt(null);
            setMessage(msg);
            setNotice(msg);
          }}
        />
      ) : null}
      {savingToLibrary ? (
        <SaveToLibraryDialog
          draft={draft}
          id={selected}
          diagnostics={d.diagnostics}
          onClose={() => setSavingToLibrary(false)}
          onSaved={(msg) => {
            setSavingToLibrary(false);
            setMessage(msg);
            setNotice(msg);
          }}
        />
      ) : null}
      {d.conflict ? (
        // Closing would leave the draft unsaved with nothing to do about it: no ✕,
        // one of the two choices (Escape does nothing).
        <Dialog
          title={t('designer.conflict.title')}
          onClose={() => undefined}
          noClose
          footer={
            <>
              <Button variant="secondary" type="button" onClick={() => void d.reloadTheirs()}>
                {t('designer.conflict.reload')}
              </Button>
              <Button type="button" onClick={() => void d.overwriteMine()}>
                {t('designer.conflict.overwrite')}
              </Button>
            </>
          }
        >
          <p className="mb-4 text-sm">
            {t('designer.conflict.text', {
              who: d.conflict.updatedBy ?? t('designer.conflict.someone'),
              when: timeOnly(d.conflict.updatedAt),
            })}
          </p>
          {d.conflict.items?.length ? (
            <p className="mb-4 text-sm" data-testid="conflict-items">
              {t('designer.collab.conflictItems', { list: d.conflict.items.join(', ') })}
            </p>
          ) : null}
        </Dialog>
      ) : null}
    </>
  );
}
