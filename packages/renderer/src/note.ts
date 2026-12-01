import type { TFunction } from 'i18next';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RENDERER_NS } from './i18n.js';

/**
 * A message of the form (an alert, an announcement) kept as its translation key and values,
 * and written out in the current language each time it is shown: the respondent can switch
 * the language while it is on screen. The renderer's own counterpart of the web's `useNote`.
 */
export type RendererNote =
  { key: string; vars?: Record<string, unknown> } | { parts: RendererNote[] } | null;

/** Writes a `RendererNote` out ('' for none). */
export function rendererNoteText(t: TFunction, note: RendererNote): string {
  if (!note) return '';
  if ('parts' in note)
    return note.parts
      .map((p) => rendererNoteText(t, p))
      .filter(Boolean)
      .join(' ');
  return t(note.key, note.vars ?? {});
}

/** `useState` for a message of the form: `[text | null, setNote]`. */
export function useRendererNote() {
  const { t } = useTranslation(RENDERER_NS);
  const [note, setNote] = useState<RendererNote>(null);
  return [rendererNoteText(t, note) || null, setNote] as const;
}
