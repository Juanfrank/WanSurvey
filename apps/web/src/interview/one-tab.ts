import { useEffect, useState } from 'react';

/**
 * - `pending`: asking for the interview (a moment);
 * - `held`: this tab drives the interview;
 * - `waiting`: another tab of this browser has it open; this one takes over when it closes.
 */
export type TabTurn = 'pending' | 'held' | 'waiting';

/**
 * One tab at a time on an interview (I6). Each tab runs its own engine in memory and sends a
 * whole snapshot of the answers under the same device id, so two tabs on the same interview
 * would overwrite each other's answers on the server. The first tab holds a Web Lock while it
 * is open; another tab waits for it, says why, and opens the interview once the first one is
 * closed (its changes are on the device and the server by then). Without Web Locks (an old
 * browser), every tab goes ahead, as before.
 */
export function useOneTab(name: string): TabTurn {
  // The turn belongs to a name: moving to another interview asks again before showing it.
  const [state, setState] = useState<{ name: string; turn: TabTurn }>({ name, turn: 'pending' });
  useEffect(() => {
    const set = (turn: TabTurn) => setState({ name, turn });
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (!locks?.request) {
      set('held');
      return;
    }
    set('pending');
    const lock = `ws:tab:${name}`;
    const left = new AbortController();
    let release!: () => void;
    // Held until this page leaves the interview (or the tab closes, which frees it as well).
    const hold = new Promise<void>((ok) => (release = ok));
    const take = () => {
      // Granted after this page left (a quick remount): freed at once for the next one.
      if (left.signal.aborted) return undefined;
      set('held');
      return hold;
    };
    locks
      .request(lock, { ifAvailable: true }, (got) => {
        if (got) return take();
        if (left.signal.aborted) return undefined;
        set('waiting');
        locks.request(lock, { signal: left.signal }, take).catch(() => undefined);
        return undefined;
      })
      .catch(() => undefined);
    // A page kept in the back/forward cache frees the interview; brought back, it starts over,
    // since another tab may have gone on with it meanwhile.
    const hidden = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      left.abort();
      release();
    };
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener('pagehide', hidden);
    window.addEventListener('pageshow', shown);
    return () => {
      left.abort();
      release();
      window.removeEventListener('pagehide', hidden);
      window.removeEventListener('pageshow', shown);
    };
  }, [name]);
  return state.name === name ? state.turn : 'pending';
}
