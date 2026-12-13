import { expect, test } from './fixtures.js';
import { connectDb, marks } from './db.js';
import { downloadSelected, expectAccessible, login, pickOrganisation, shot } from './helpers.js';

const INTERVIEWER = 'interviewer@demo.wansurvey.test';
const SUPERVISOR = 'supervisor@demo.wansurvey.test';

/**
 * Visits without an interview (1.3): the interviewer notes on the device, with no connection,
 * that nobody was at home or that the household refused; the visits are sent on the next sync,
 * a refusal closes its case and gives it back, and the supervisor sees the visits in the case.
 */
test('records visits without an interview offline, sends them, and the case shows them', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  const db = connectDb();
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

    // Two cases on the device: not the first ones (other specs interview HH0001) nor the last
    // three (capi.spec downloads those); the refused one stays closed, the other is given back.
    const boxes = page.getByTestId('download-list').getByRole('checkbox');
    await expect(boxes.first()).toBeVisible();
    const n = await boxes.count();
    await boxes.nth(n - 5).check();
    await boxes.nth(n - 4).check();
    await downloadSelected(page);
    await expect(page.getByTestId('device-message')).toContainText('2 cases downloaded.');
    const rows = page.getByTestId('device-cases').locator('tbody tr');
    await expect(rows).toHaveCount(2);
    const [nobody, refused] = await rows.evaluateAll((trs) =>
      trs.map((tr) => tr.getAttribute('data-case')!),
    );

    // No connection at the door.
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await context.setOffline(true);
    await expect(page.getByTestId('connection')).toHaveText('Offline');

    // Nobody at home, with a note.
    await page.getByRole('button', { name: `More actions for case ${nobody}` }).click();
    await page.getByRole('menuitem', { name: `Visit without an interview: ${nobody}` }).click();
    let dialog = page.getByRole('dialog', { name: `Visit without an interview · ${nobody}` });
    await expect(dialog.getByText('No visits yet.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save the visit' })).toBeDisabled();
    await dialog.getByRole('radio', { name: 'Nobody at home' }).check();
    await dialog.getByRole('textbox', { name: 'Note (optional)' }).fill('Grey gate, ring twice');
    await shot(page, 'device-visit');
    await expectAccessible(page);
    await dialog.getByRole('button', { name: 'Save the visit' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('device-message')).toContainText(
      `Visit to ${nobody} saved on this device`,
    );
    const nobodyRow = page.locator(`tr[data-case="${nobody}"]`);
    await expect(nobodyRow).toHaveAttribute('data-status', 'ready');
    await expect(nobodyRow.getByTestId('visits')).toHaveAttribute('data-unsent', '1');
    await expect(nobodyRow.getByTestId('visits')).toContainText('Last: Nobody at home');

    // An appointment needs its time; the household then refuses on the other case instead.
    await page.getByRole('button', { name: `More actions for case ${refused}` }).click();
    await page.getByRole('menuitem', { name: `Visit without an interview: ${refused}` }).click();
    dialog = page.getByRole('dialog', { name: `Visit without an interview · ${refused}` });
    await dialog.getByRole('radio', { name: 'They asked me to come back: appointment' }).check();
    await expect(dialog.getByLabel('Date and time of the appointment')).toBeVisible();
    await dialog.getByRole('radio', { name: /Refused the interview/ }).check();
    await expect(dialog.getByLabel('Date and time of the appointment')).toBeHidden();
    await expect(
      dialog.locator('label', { hasText: 'Refused the interview' }).getByText('Closes the case'),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Save the visit' }).click();
    await expect(page.locator(`tr[data-case="${refused}"]`)).toHaveAttribute(
      'data-status',
      'queued',
    );
    await expect(page.getByTestId('visits-waiting')).toHaveText('2 visits to send');

    // Back online: both are sent; the refusal closes its case, which leaves the device.
    await context.setOffline(false);
    await expect(page.getByTestId('device-message')).toContainText(
      '2 visits without an interview sent.',
      { timeout: 30_000 },
    );
    await expect(page.getByTestId('visits-waiting')).toBeHidden();
    await expect(rows).toHaveCount(1);
    await expect(nobodyRow.getByTestId('visits')).toHaveAttribute('data-unsent', '0');
    // Given back, so the other specs find the device and the case as they left them.
    await page.getByRole('button', { name: `More actions for case ${nobody}` }).click();
    await page.getByRole('menuitem', { name: `Remove ${nobody} from this device` }).click();
    await expect(rows).toHaveCount(0);

    const recorded = await db.all(
      `select c.external_id, a.mode, a.outcome, a.disposition, a.note from call_attempts a
       join cases c on c.id = a.case_id where c.external_id in (${marks(2)})
       order by c.external_id`,
      [nobody, refused].sort(),
    );
    expect(recorded).toEqual(
      expect.arrayContaining([
        {
          external_id: nobody,
          mode: 'CAPI',
          outcome: 'nobody_home',
          disposition: 'NOBODY_HOME',
          note: 'Grey gate, ring twice',
        },
        {
          external_id: refused,
          mode: 'CAPI',
          outcome: 'refusal',
          disposition: 'REFUSAL',
          note: null,
        },
      ]),
    );
    const closed = await db.all(
      `select status, disposition, attempts, checked_out_device from cases where external_id = ?`,
      [refused],
    );
    expect(closed[0]).toMatchObject({
      status: 'finalised',
      disposition: 'REFUSAL',
      attempts: 1,
      checked_out_device: null,
    });

    // The supervisor sees the visit, with the note, in the case's details and history.
    const sup = await context.browser()!.newPage();
    await login(sup, SUPERVISOR);
    await pickOrganisation(sup, 'Demo Research');
    await sup
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Projects', exact: true })
      .click();
    await sup.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
    const casesTab = sup.getByRole('tab', { name: 'Cases', exact: true });
    if (await casesTab.count()) await casesTab.click();
    await sup.getByLabel('Search id or sample data').fill(nobody!);
    await sup.getByRole('button', { name: `Open case ${nobody}` }).click();
    const drawer = sup.getByRole('dialog', { name: `Case ${nobody}` });
    const visits = drawer.getByTestId('case-visits');
    await expect(visits).toContainText('1 visit without an interview of 3 allowed');
    await expect(visits).toContainText('Nobody at home · Demo interviewer');
    await expect(visits).toContainText('Grey gate, ring twice');
    await expect(drawer).toContainText('Visit without an interview · Nobody at home');
    await shot(sup, 'case-visits');
    await sup.close();
  } finally {
    await db.end();
  }
});
