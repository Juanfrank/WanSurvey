import { useState, type ReactNode } from 'react';

/**
 * A part of the call form that, under 1024 px, goes to the end of the form folded behind one
 * line (its title and a summary) that opens it in place; from 1024 px, a titled part as before.
 * CSS alone decides, so turning a tablet keeps it as it was.
 */
export function Fold({
  id,
  title,
  summary,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-labelledby={id} className="min-w-0 text-sm max-lg:order-last">
      <h4 id={id} className="mb-1 font-semibold max-lg:hidden">
        {title}
      </h4>
      <h4 className="lg:hidden">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen(!open)}
          className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-left hover:bg-slate-50"
        >
          <span
            aria-hidden="true"
            className={`flex-none text-xs text-navy ${open ? 'rotate-90' : ''}`}
          >
            ▸
          </span>
          <span className="flex-none font-semibold">{title}</span>
          <span className="min-w-0 truncate font-normal text-slate-600">{summary}</span>
        </button>
      </h4>
      <div id={`${id}-body`} className={open ? 'max-lg:mt-2' : 'max-lg:hidden'}>
        {children}
      </div>
    </section>
  );
}
