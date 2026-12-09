import { useTranslation } from 'react-i18next';
import { Button } from '../../routes/ui.js';
import type { Member, Notice } from './model.js';
import { InvitationLink } from './InvitationLink.js';
/** The message after an action, with the invitation's link and, after a deactivation, "undo". */
export function NoticeBar({
  notice,
  members,
  pending,
  onReactivate,
}: {
  notice: Notice;
  members: Member[] | undefined;
  pending: boolean;
  onReactivate: (m: Member) => void;
}) {
  const { t } = useTranslation();
  const undo = notice.undo;
  return (
    <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-ink-800">
      {t(notice.key, notice.vars)}
      {notice.link ? <InvitationLink link={notice.link} /> : null}
      {undo && members?.find((x) => x.id === undo.id)?.status === 'deactivated' ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className="ml-3"
          disabled={pending}
          onClick={() => onReactivate(undo)}
        >
          {t('team.reactivate')}
        </Button>
      ) : null}
    </p>
  );
}
