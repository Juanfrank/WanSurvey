import { smallBtn } from '../../ui/fields.js';

/** Undo or redo in the phone's «⋯»: the arrow and its name; the panel stays open after it. */
export function MenuUndo({
  sign,
  label,
  disabled,
  onClick,
}: {
  sign: string;
  label: string;
  disabled: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className={`${smallBtn} flex min-h-11 items-center gap-2 text-left`}
      disabled={disabled}
      onClick={(e) => {
        const b = e.currentTarget;
        onClick();
        // Nothing left to undo (or redo): the button turns disabled and would drop the focus
        // out of the panel (where Escape closes it). The next control in it, or «⋯», takes it.
        requestAnimationFrame(() => {
          if (!b.disabled) return;
          const panel = b.parentElement;
          const next =
            panel?.querySelector<HTMLElement>('button:not(:disabled), select') ??
            (panel?.id
              ? document.querySelector<HTMLElement>(`[aria-controls="${panel.id}"]`)
              : null);
          next?.focus();
        });
      }}
      data-keep-open=""
    >
      <span aria-hidden="true" className="w-4 text-base">
        {sign}
      </span>
      {label}
    </button>
  );
}
