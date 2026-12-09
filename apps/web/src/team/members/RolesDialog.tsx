import { type Role } from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { Dialog } from '../../ui/Dialog.js';
import { Button, ErrorText } from '../../routes/ui.js';
import { ExternalReason } from '../ExternalReason.js';
import type { Grant, Member, ProjectRow } from './model.js';
import { RolesEditor, useExternalOpens } from './RolesEditor.js';
import { useSaveMutation } from '../../queries.js';
export function RolesDialog({
  member,
  grantable,
  projects,
  onClose,
  onSaved,
  errorText,
}: {
  member: Member;
  grantable: readonly Role[];
  projects: ProjectRow[];
  onClose(): void;
  onSaved(): Promise<void>;
  errorText(e: unknown): string;
}) {
  const { t } = useTranslation();
  const [grants, setGrants] = useState<Grant[]>(member.memberships);
  const [reason, setReason] = useState('');
  const opens = useExternalOpens(member.memberships, grants);
  const save = useSaveMutation({
    mutationFn: () =>
      api(`/users/${member.id}/memberships`, {
        method: 'PUT',
        body: { memberships: grants, ...(opens.length ? { reason: reason.trim() } : {}) },
      }),
    onSuccess: onSaved,
  });
  return (
    <Dialog
      title={t('team.roles.dialogTitle', { name: member.name })}
      onClose={onClose}
      wide
      // Kept in view under the rows, however many roles there are.
      footer={
        <>
          {/* The error beside the button that caused it, in view however far the body scrolls. */}
          {save.isError ? (
            <div className="mr-auto basis-full sm:basis-auto">
              <ErrorText>{errorText(save.error)}</ErrorText>
            </div>
          ) : null}
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            disabled={opens.length > 0 && reason.trim().length < 3}
            busy={save.isPending}
            onClick={() => save.mutate()}
          >
            {t('team.roles.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <RolesEditor
          value={grants}
          onChange={setGrants}
          grantable={grantable}
          projects={projects}
        />
        <ExternalReason opens={opens} reason={reason} onReason={setReason} />
      </div>
    </Dialog>
  );
}
