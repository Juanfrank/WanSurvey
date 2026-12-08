import { useRef, type ReactNode } from 'react';
import { Button } from '../routes/ui.js';
import { useConfirm } from './confirm.js';
import { smallBtn } from './fields.js';

/**
 * The row that picks, replaces and removes a logo (the organisation's, a project's): the logo
 * as it is now (or a line saying there is none), a hidden file input behind the upload button,
 * and the remove button, which asks first. It sends nothing itself: the page validates the file
 * in `onPick` and runs the upload and the removal, then tells this row when they are under way.
 */
export function LogoUploader({
  preview,
  noLogoText,
  accept,
  chooseLabel,
  uploadLabel,
  replaceLabel,
  removeLabel,
  confirmRemove,
  uploading,
  removing,
  canChoose,
  onPick,
  onRemove,
}: {
  /** The logo as shown now; null when there is none (then `noLogoText` shows instead). */
  preview: ReactNode | null;
  noLogoText: string;
  /** The file types the picker offers (the `accept` of the input). */
  accept: string;
  /** The hidden input's accessible name. */
  chooseLabel: string;
  uploadLabel: string;
  replaceLabel: string;
  removeLabel: string;
  /** What the confirmation says before the logo is removed. */
  confirmRemove: string;
  uploading: boolean;
  removing: boolean;
  /** Asked before the file picker opens; false keeps it shut (the page says why). */
  canChoose?(): boolean;
  onPick(file: File): void;
  onRemove(): void;
}) {
  const confirm = useConfirm();
  const file = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      {preview ?? <span className="text-sm text-slate-600">{noLogoText}</span>}
      <input
        ref={file}
        type="file"
        accept={accept}
        className="sr-only"
        aria-label={chooseLabel}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f);
          e.target.value = '';
        }}
      />
      <Button
        type="button"
        size="sm"
        disabled={uploading}
        onClick={() => {
          if (!canChoose || canChoose()) file.current?.click();
        }}
      >
        {preview ? replaceLabel : uploadLabel}
      </Button>
      {preview ? (
        <button
          type="button"
          className={smallBtn}
          disabled={removing}
          onClick={async () => {
            if (await confirm({ message: confirmRemove, danger: true })) onRemove();
          }}
        >
          {removeLabel}
        </button>
      ) : null}
    </div>
  );
}
