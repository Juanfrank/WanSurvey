import { expect, test } from './fixtures.js';
import { connectDb } from './db.js';
import { downloadSelected, expectAccessible, login, pickOrganisation, shot } from './helpers.js';

const INTERVIEWER = 'interviewer@demo.wansurvey.test';

/**
 * A case downloaded with one version of its questionnaire, not started, moves to the version
 * published since when the device syncs, and the device says so: new interviews there use it.
 */
test('a case not started moves to the version published since its download, on sync', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const db = connectDb();
  let added: string | null = null;
  let caseId: string | null = null;
  try {
    await login(page, INTERVIEWER);
    await pickOrganisation(page, 'Demo Research');
    await page
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Projects', exact: true })
      .click();
    await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
    await page.getByRole('link', { name: 'My device', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My device' })).toBeVisible();

    // One case, not among those other specs download (the first ones, the last five).
    const boxes = page.getByTestId('download-list').getByRole('checkbox');
    await expect(boxes.first()).toBeVisible();
    await boxes.nth((await boxes.count()) - 6).check();
    await downloadSelected(page);
    await expect(page.getByTestId('device-message')).toContainText('1 case downloaded.');
    const externalId = await page
      .getByTestId('device-cases')
      .locator('tbody tr')
      .first()
      .getAttribute('data-case');
    const [held] = await db.all(
      `SELECT c.id, c.device_version_id AS vid, v.version, v.questionnaire_id AS qid
         FROM cases c JOIN questionnaire_versions v ON v.id = c.device_version_id
        WHERE c.external_id = ? AND c.checked_out_device IS NOT NULL`,
      [externalId],
    );
    caseId = held!.id as string;

    // A new version is published meanwhile (the same content, as a copy of the one in use).
    const [{ next }] = (await db.all(
      `SELECT MAX(version) + 1 AS next FROM questionnaire_versions WHERE questionnaire_id = ?`,
      [held!.qid],
    )) as [{ next: number }];
    await db.run(
      `INSERT INTO questionnaire_versions (id, tenant_id, questionnaire_id, version, definition, compiled, hash)
       SELECT NEWID(), tenant_id, questionnaire_id, ?, definition, compiled, CONCAT(hash, N'-e2e')
         FROM questionnaire_versions WHERE id = ?`,
      [next, held!.vid],
    );
    const [row] = await db.all(
      `SELECT id FROM questionnaire_versions WHERE questionnaire_id = ? AND version = ?`,
      [held!.qid, next],
    );
    added = row!.id as string;

    await page.getByRole('button', { name: 'Sync now' }).click();
    await expect(page.getByTestId('device-message')).toContainText(
      `1 case not started moved to version ${next} of the questionnaire: new interviews use that version.`,
    );
    await shot(page, 'device-version-moved', { fullPage: false });
    // The guide at the foot of My device: folded, opened when setting up a tablet.
    const guide = page.getByTestId('device-guide');
    await guide.getByText('How to install and look after WanSurvey on the tablet').click();
    await expect(guide.getByRole('heading', { name: 'Install (once per tablet)' })).toBeVisible();
    // As on a tablet held upright.
    await page.setViewportSize({ width: 800, height: 1280 });
    await guide.scrollIntoViewIfNeeded();
    await shot(page, 'device-guide');
    await expectAccessible(page);
    const [after] = await db.all(`SELECT device_version_id AS vid FROM cases WHERE id = ?`, [
      caseId,
    ]);
    expect(after!.vid).toBe(added);
  } finally {
    // The copy leaves new interviews on the version they had, and the case leaves the device.
    if (added)
      await db.run(
        `UPDATE questionnaire_versions SET status = 'retired', retired_at = SYSDATETIMEOFFSET() WHERE id = ?`,
        [added],
      );
    if (caseId)
      await db.run(
        `UPDATE cases SET checked_out_device = NULL, checked_out_by = NULL, checked_out_at = NULL,
                          device_version_id = NULL WHERE id = ?`,
        [caseId],
      );
    await db.end();
  }
});
