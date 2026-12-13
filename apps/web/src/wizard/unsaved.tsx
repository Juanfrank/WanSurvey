import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react';

/** A form with changes not saved yet: how to save them (false: not saved) or drop them. */
export interface PendingForm {
  save(): Promise<boolean>;
  discard(): void;
}

interface Unsaved {
  /** Sets (or clears, with null) the pending changes of one form. */
  set(key: string, form: PendingForm | null): void;
}

/**
 * The project setup's forms tell the page when they hold changes not saved, so that leaving the
 * step (Continue, Back, another step) or the page asks first instead of dropping them. Outside
 * the setup nothing listens.
 */
export const UnsavedContext = createContext<Unsaved | null>(null);

/**
 * True where several forms share one save button (the setup's Settings step): each form hides its
 * own and the step's button saves them all.
 */
export const SaveTogetherContext = createContext(false);

export const useSaveTogether = () => useContext(SaveTogetherContext);

/** Reports a form's changes not saved to the setup page, if there is one. */
export function useUnsaved(key: string, dirty: boolean, form: PendingForm) {
  const ctx = useContext(UnsavedContext);
  const latest = useRef(form);
  latest.current = form;
  useEffect(() => {
    if (!ctx) return;
    ctx.set(
      key,
      dirty ? { save: () => latest.current.save(), discard: () => latest.current.discard() } : null,
    );
  }, [ctx, key, dirty]);
  useEffect(() => () => ctx?.set(key, null), [ctx, key]);
}

/**
 * A place in the step the person asked to go to from "Still missing" (a field of the settings, the
 * button that adds a person): the settings switch to its topic, and the page moves the focus.
 */
export interface Jump {
  /** The settings topic that holds it, if any. */
  topic?: string;
  /** `data-jump` of the element to focus. */
  target: string;
  /** Changes on every request, so asking twice for the same place works. */
  tick: number;
}

export const JumpContext = createContext<Jump | null>(null);

export const useJump = () => useContext(JumpContext);

export function SaveTogether({ children }: { children: ReactNode }) {
  return <SaveTogetherContext.Provider value>{children}</SaveTogetherContext.Provider>;
}
