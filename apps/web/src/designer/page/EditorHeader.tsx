import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { MoreMenu } from '../../routes/MoreMenu.js';
import { SETTINGS_ID } from '../Outline.js';
import { flatten, isSection, locate, type Draft } from '../tree.js';
import { iconKeyOf, KindIcon } from '../kinds.js';
import { nodeName } from '../vars.js';

/**
 * The editor's title row: what is selected (icon, kind and name), with arrows at each end to
 * step to the previous or next row of the outline, and the item's other actions ("Save to library…") behind "⋯" on the right.
 */
export function EditorHeader({
  draft,
  selected,
  onGo,
  onSave,
  comments,
}: {
  draft: Draft;
  selected: string;
  onGo(id: string): void;
  onSave?: () => void;
  /** The button that opens the item's comments. */
  comments?: ReactNode;
}) {
  const { t } = useTranslation();
  const order = flatten(draft).map((r) => r.node.id);
  const i = order.indexOf(selected);
  const prev = i > 0 ? order[i - 1] : undefined;
  const next = i >= 0 && i < order.length - 1 ? order[i + 1] : undefined;
  const node = selected === SETTINGS_ID ? null : (locate(draft, selected)?.node ?? null);
  // No item chosen (not the questionnaire's settings, which have their own tab).
  const kind = !node
    ? t('designer.noItem')
    : isSection(node)
      ? t('designer.kind.section')
      : node.kind === 'question'
        ? t(`designer.type.${node.type}`)
        : t(`designer.kind.${node.kind}`);
  const nameOf = (id: string | undefined) => {
    if (!id) return '';
    if (id === SETTINGS_ID) return t('designer.settings.title');
    const n = locate(draft, id)?.node;
    return n ? nodeName(n) : id;
  };
  const arrow =
    'flex size-8 shrink-0 items-center justify-center rounded-md border border-slate-200 text-slate-700 hover:border-slate-400 hover:bg-slate-50 disabled:opacity-30 pointer-coarse:size-11';
  return (
    <div className="@container -mx-1 mb-4 flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-slate-200 pb-3">
      <button
        type="button"
        className={arrow}
        disabled={!prev}
        aria-label={t('designer.prevItem', { name: nameOf(prev) })}
        title={t('designer.prevItem', { name: nameOf(prev) })}
        onClick={() => prev && onGo(prev)}
        data-testid="editor-prev"
      >
        <span aria-hidden>‹</span>
      </button>
      {/* The type and the code read whole. In a narrow editor (a phone, under 28rem) they take
          a line of their own under the arrows and buttons; short of room there too, the code
          goes under the type. The type is never cut (it wraps between words); only a very long
          code is cut short with "…", whole in its title. */}
      <h2 className="order-last flex min-w-0 basis-full flex-wrap items-center gap-x-2 text-lg font-semibold @md:order-none @md:flex-1">
        <span className="flex min-w-0 max-w-full items-center gap-2">
          {node ? (
            <KindIcon k={iconKeyOf(node)} className="size-5 flex-none text-indigo-ink-700" />
          ) : null}
          <span className="min-w-0 break-words">{kind}</span>
        </span>
        {node ? (
          <span
            className="min-w-0 max-w-full truncate font-mono text-base font-normal text-slate-500"
            title={nodeName(node)}
          >
            {nodeName(node)}
          </span>
        ) : null}
      </h2>
      {/* Narrow: "‹" on the left, the item's buttons and "›" on the right. */}
      <span aria-hidden className="flex-1 @md:hidden" />
      {comments}
      {/* The item's less used actions behind "⋯", so its type and code read in full. */}
      {onSave && node ? (
        <MoreMenu
          label={t('designer.itemMore', { id: nodeName(node) })}
          className="h-8 shrink-0"
          entries={[
            {
              type: 'item',
              id: 'save-library',
              label: t('designer.outline.menuSaveLibrary'),
              onSelect: onSave,
            },
          ]}
        />
      ) : null}
      <button
        type="button"
        className={arrow}
        disabled={!next}
        aria-label={t('designer.nextItem', { name: nameOf(next) })}
        title={t('designer.nextItem', { name: nameOf(next) })}
        onClick={() => next && onGo(next)}
        data-testid="editor-next"
      >
        <span aria-hidden>›</span>
      </button>
    </div>
  );
}
