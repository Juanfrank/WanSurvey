import { useIsFetching } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

/** Waits this long before showing: a quick page shows no bar at all (no flash). */
const SHOW_AFTER_MS = 150;
/** Once shown, it stays at least this long, so it is seen to finish and not to flicker. */
const KEEP_MS = 300;

/**
 * A thin bar across the top of the window while a page loads: its code and route data when
 * one is opened, and the first data of what it shows (queries with nothing yet). Refreshes of
 * what is already on screen (live dashboards, polling) do not show it. Decorative: the parts of
 * the page that wait say so themselves (aria-busy), so it is hidden from assistive technology.
 */
export function PageLoadBar() {
  const routing = useRouterState({ select: (s) => s.status === 'pending' || s.isLoading });
  const firstLoads = useIsFetching({
    predicate: (q) => q.state.status === 'pending' && q.state.fetchStatus === 'fetching',
  });
  const busy = routing || firstLoads > 0;
  const [shown, setShown] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (busy) {
      setDone(false);
      const t = setTimeout(() => setShown(true), SHOW_AFTER_MS);
      return () => clearTimeout(t);
    }
    if (!shown) return;
    // Finishing: the bar fills and fades, then goes.
    setDone(true);
    const t = setTimeout(() => {
      setShown(false);
      setDone(false);
    }, KEEP_MS);
    return () => clearTimeout(t);
  }, [busy, shown]);

  if (!shown) return null;
  return (
    <div
      aria-hidden="true"
      data-testid="page-load-bar"
      data-state={done ? 'done' : 'loading'}
      className="no-print pointer-events-none fixed inset-x-0 top-0 z-[100] h-[3px] overflow-hidden"
    >
      <div className={`page-load-bar h-full bg-accent ${done ? 'page-load-bar-done' : ''}`} />
    </div>
  );
}
