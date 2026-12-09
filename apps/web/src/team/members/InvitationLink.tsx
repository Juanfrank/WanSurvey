import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { clipboard } from '../../browser.js';
import { inputCls } from '../../ui/fields.js';
import { Button } from '../../routes/ui.js';

/** The invitation's link with a button to copy it: to send by chat or another channel. */
export function InvitationLink({ link }: { link: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <span className="mt-2 flex flex-wrap items-center gap-2">
      <span className="w-full">{t('team.invite.linkHelp')}</span>
      <input
        readOnly
        value={link}
        aria-label={t('team.invite.link')}
        onFocus={(e) => e.currentTarget.select()}
        className={`${inputCls} min-w-0 flex-1 bg-white font-mono text-xs`}
        data-testid="invitation-link"
      />
      <Button
        type="button"
        variant="secondary"
        size="sm"
        onClick={() =>
          void clipboard()
            ?.writeText(link)
            .then(() => setCopied(true))
        }
      >
        {copied ? t('team.invite.copied') : t('team.invite.copy')}
      </Button>
    </span>
  );
}
