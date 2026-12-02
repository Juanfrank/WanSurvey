import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { closedReason, Shell, type ClosedReason } from './RespondentPage.js';
import { respondentLang, respondentText } from './text.js';
import { OPEN_LINK_DONE, openLinkKey as key } from './open-link-store.js';

/**
 * An open link (`/o/$slug`): the first visit starts an anonymous interview and the browser
 * keeps its token, so coming back continues the same one instead of starting another (W6); once
 * it is sent, the token is forgotten and coming back says it was answered.
 */
export function OpenLinkPage({
  slug,
  go,
}: {
  slug: string;
  /** Moves on to another address of the application, replacing this one. */
  go: (href: string) => void | Promise<void>;
}) {
  const [failed, setFailed] = useState<ClosedReason | 'already' | null>(null);
  // The browser's language when the catalogue has it; the page says which one it uses.
  const lang = respondentLang(navigator.language);
  const t = respondentText(lang);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  useEffect(() => {
    void (async () => {
      let token: string | null = null;
      try {
        token = localStorage.getItem(key(slug));
      } catch {
        // Without storage, each visit starts a new interview.
      }
      if (token === OPEN_LINK_DONE) return setFailed('already');
      try {
        if (!token) {
          token = (await api<{ token: string }>(`/public/o/${slug}/start`, { method: 'POST' }))
            .token;
          try {
            localStorage.setItem(key(slug), token);
          } catch {
            // As above.
          }
        }
        // The open link's parameters (?sede=2) go on to the survey, which keeps them.
        await go(`/s/${token}${window.location.search}`);
      } catch (e) {
        setFailed(closedReason(e));
      }
    })();
  }, [slug, go]);

  return (
    <Shell title="" bare={!!failed}>
      {failed ? <p role="alert">{t[failed]}</p> : <p aria-busy="true">{t.loading}</p>}
    </Shell>
  );
}
