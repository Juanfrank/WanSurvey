import { useCallback, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../routes/ui.js';
import { Dialog } from './Dialog.js';

/** What a confirmation says; only `message` is needed. */
export interface ConfirmOptions {
  /** The dialog's heading; "Please confirm" when left out. */
  title?: string;
  message: string;
  /** The text of the button that goes ahead; "Confirm" when left out. */
  confirmLabel?: string;
  /** Draws the button that goes ahead as destructive. */
  danger?: boolean;
}

interface Pending extends ConfirmOptions {
  id: number;
  resolve(answer: boolean): void;
}

// One dialog is open at a time; the others wait their turn. The state lives outside React so
// that `confirm()` can be called from any handler, and `ConfirmHost` (mounted once, with the
// application) shows it.
let queue: Pending[] = [];
let nextId = 0;
const listeners = new Set<() => void>();

const publish = (next: Pending[]) => {
  queue = next;
  listeners.forEach((l) => l());
};

function ask(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => publish([...queue, { ...options, id: nextId++, resolve }]));
}

function answer(value: boolean) {
  const [first, ...rest] = queue;
  if (!first) return;
  publish(rest);
  first.resolve(value);
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/**
 * Asks the person to confirm before something that cannot be taken back (or throws their work
 * away). Resolves true when they go ahead; false when they cancel, press Escape or close the
 * dialog. Replaces `window.confirm`.
 *
 *   const confirm = useConfirm();
 *   onClick={async () => { if (await confirm({ message: t('…') })) remove.mutate(); }}
 */
export function useConfirm(): (options: ConfirmOptions) => Promise<boolean> {
  return useCallback((options) => ask(options), []);
}

/** Shows the confirmation `useConfirm` asked for. Mount it once, inside the application. */
export function ConfirmHost() {
  const { t } = useTranslation();
  const current = useSyncExternalStore(
    subscribe,
    () => queue[0],
    () => undefined,
  );
  if (!current) return null;
  const no = () => answer(false);
  const yes = () => answer(true);
  const label = current.confirmLabel ?? t('ui.confirm.ok');
  return (
    // Keyed by the request, so a queued one starts a fresh dialog (focus included).
    <Dialog
      key={current.id}
      title={current.title ?? t('ui.confirm.title')}
      onClose={no}
      stackFooter
      footer={
        <>
          <Button type="button" variant="secondary" onClick={no}>
            {t('ui.confirm.cancel')}
          </Button>
          {current.danger ? (
            <button
              type="button"
              className="rounded-md border border-red-700 bg-red-700 px-4 py-2 text-sm font-semibold text-on-fill hover:border-red-800 hover:bg-red-800"
              onClick={yes}
            >
              {label}
            </button>
          ) : (
            <Button type="button" onClick={yes}>
              {label}
            </Button>
          )}
        </>
      }
    >
      <p className="text-sm whitespace-pre-line text-slate-700">{current.message}</p>
    </Dialog>
  );
}
