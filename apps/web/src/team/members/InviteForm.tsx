import { type Role } from '@wansurvey/schema';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { FoldedHelp } from '../../ui/fields.js';
import { Button, Drawer, ErrorText, Field } from '../../routes/ui.js';
import { ExternalReason } from '../ExternalReason.js';
import type { Grant, ProjectRow } from './model.js';
import { RolesEditor, useExternalOpens } from './RolesEditor.js';
import { useSaveMutation } from '../../queries.js';
export function InviteForm({
  passwords,
  grantable,
  projects,
  projectId,
  onCancel,
  onInvited,
  errorText,
}: {
  /**
   * Password sign-in exists. Without it (Microsoft only) the name is not asked: the directory
   * gives it at the first sign-in.
   */
  passwords: boolean;
  grantable: readonly Role[];
  projects: ProjectRow[];
  /**
   * The project it was opened from: the first role is in it, not the whole organisation (the
   * least access; widened on purpose when needed).
   */
  projectId?: string;
  onCancel(): void;
  onInvited(email: string, link?: string): Promise<void>;
  errorText(e: unknown): string;
}) {
  const { t } = useTranslation();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [firstName, setFirstName] = useState('');
  const [idCode, setIdCode] = useState('');
  const [grants, setGrants] = useState<Grant[]>([
    { role: 'interviewer', projectId: projectId ?? null },
  ]);
  const [reason, setReason] = useState('');
  const opens = useExternalOpens([], grants);
  const reasonOk = !opens.length || reason.trim().length >= 3;
  const invite = useSaveMutation({
    mutationFn: () =>
      api<{ invitationLink?: string } | null>('/users/invite', {
        method: 'POST',
        body: {
          email: email.trim(),
          ...(passwords && name.trim() ? { name: name.trim() } : {}),
          ...(passwords && firstName.trim() ? { firstName: firstName.trim() } : {}),
          ...(idCode.trim() ? { idCode: idCode.trim() } : {}),
          memberships: grants,
          ...(opens.length ? { reason: reason.trim() } : {}),
        },
      }),
    onSuccess: (r) => onInvited(email.trim(), r?.invitationLink),
  });
  const ok =
    /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/.test(email.trim()) &&
    (!passwords || name.trim()) &&
    grants.length &&
    reasonOk;
  const formId = useId();
  return (
    <Drawer
      title={t('team.invite.title')}
      onClose={onCancel}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={!ok || invite.isPending}>
            {t('team.invite.send')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-4"
        aria-label={t('team.invite.title')}
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) invite.mutate();
        }}
      >
        <FoldedHelp>{t(passwords ? 'team.invite.help' : 'team.invite.helpMicrosoft')}</FoldedHelp>
        <div className="grid gap-3">
          <Field
            id="invite-email"
            label={t('team.invite.email')}
            type="email"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {passwords ? (
            <>
              <Field
                id="invite-name"
                label={t('team.invite.name')}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Field
                id="invite-first"
                label={t('team.invite.firstName')}
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </>
          ) : (
            <p className="text-xs text-slate-600" data-testid="invite-name-from-directory">
              {t('team.invite.nameFromDirectory')}
            </p>
          )}
          <div>
            <Field
              id="invite-code"
              label={t('team.invite.idCode')}
              value={idCode}
              maxLength={50}
              aria-describedby="invite-code-help"
              onChange={(e) => setIdCode(e.target.value)}
            />
            <p id="invite-code-help" className="mt-1 text-xs text-slate-600">
              {t('team.invite.idCodeHelp')}
            </p>
          </div>
        </div>
        <RolesEditor
          value={grants}
          onChange={setGrants}
          grantable={grantable}
          projects={projects}
        />
        <ExternalReason opens={opens} reason={reason} onReason={setReason} />
        {invite.isError ? <ErrorText>{errorText(invite.error)}</ErrorText> : null}
      </form>
    </Drawer>
  );
}
