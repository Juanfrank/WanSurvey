import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

/**
 * The questionnaire's name, edited in place in the breadcrumb (the page's h1). It grows with the
 * name and is cut short with "…" when the row has no room (shown whole on pointing). On a phone
 * (`compact`) the bar leaves it a few letters, and an input cannot end in "…": there it is text
 * cut with "…", and tapping it turns it into the field (with the bar to itself, `onEditing`)
 * until Enter, Escape or leaving it.
 */
export function NameField({
  name,
  onRename,
  compact,
  editing,
  onEditing,
}: {
  name: string;
  onRename(name: string): void;
  compact: boolean;
  editing: boolean;
  onEditing(on: boolean): void;
}) {
  const { t } = useTranslation();
  const shown = name || t('designer.untitled');
  // The name when the editing started: Escape goes back to it.
  const before = useRef(name);
  // Back to text when the bar is no longer a phone's, or the field goes (no right to edit).
  useEffect(() => {
    if (!compact && editing) onEditing(false);
  }, [compact, editing, onEditing]);
  useEffect(() => () => onEditing(false), [onEditing]);
  if (compact && !editing)
    return (
      <button
        type="button"
        className="block max-w-full min-w-0 truncate rounded-md px-1 text-left font-bold focus-visible:ring-2 focus-visible:ring-focus"
        aria-label={t('designer.renameNamed', { name: shown })}
        title={shown}
        onClick={() => {
          before.current = name;
          onEditing(true);
        }}
        data-testid="questionnaire-name"
      >
        {shown}
      </button>
    );
  return (
    <input
      aria-label={t('designer.name')}
      className="field-sizing-content max-w-full min-w-[8ch] truncate rounded-md border border-transparent px-1.5 py-0.5 font-bold text-navy hover:border-slate-300 focus:border-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus"
      title={name}
      value={name}
      placeholder={t('designer.untitled')}
      size={Math.max(8, shown.length)}
      onChange={(e) => onRename(e.target.value)}
      autoFocus={compact}
      onFocus={compact ? (e) => e.currentTarget.select() : undefined}
      onBlur={compact ? () => onEditing(false) : undefined}
      onKeyDown={
        compact
          ? (e) => {
              if (e.key === 'Enter' || e.key === 'Escape') {
                e.preventDefault();
                // Escape leaves the name as it was.
                if (e.key === 'Escape' && name !== before.current) onRename(before.current);
                e.currentTarget.blur();
              }
            }
          : undefined
      }
    />
  );
}
