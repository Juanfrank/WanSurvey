import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';

/**
 * What the period would do at the next nightly run: how many finished or withdrawn cases would
 * lose their personal data. Asked a moment after typing stops, before anything is saved.
 */
export function RetentionPreview({ projectId, days }: { projectId: string; days: number }) {
  const { t } = useTranslation();
  const [settled, setSettled] = useState(days);
  useEffect(() => {
    const id = setTimeout(() => setSettled(days), 400);
    return () => clearTimeout(id);
  }, [days]);
  const preview = useQuery({
    queryKey: ['retention-preview', projectId, settled],
    queryFn: () =>
      api<{ due: number; more: boolean }>(
        `/projects/${projectId}/privacy/retention-preview?days=${settled}`,
      ),
  });
  if (!preview.data) return null;
  return (
    <p className="max-w-prose text-slate-700" data-testid="retention-preview" aria-live="polite">
      {preview.data.due === 0
        ? t('cases.privacy.retentionPreviewNone', { count: settled })
        : t(
            preview.data.more
              ? 'cases.privacy.retentionPreviewMore'
              : 'cases.privacy.retentionPreview',
            { count: preview.data.due, days: settled },
          )}
    </p>
  );
}
