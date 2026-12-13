import { expect, test, type Page } from './fixtures.js';
import { expectAccessible, login, pickOrganisation, shot, gotoTab } from './helpers.js';

const outlineItem = (page: Page, name: string) =>
  page.getByRole('treeitem').filter({ has: page.locator(`span.font-mono:text-is("${name}")`) });

test('the information notice is part of the questionnaire: added from the designer, required by the project', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await login(page);
  await pickOrganisation(page, 'Demo Research');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();

  // The project asks every questionnaire to open with the notice.
  await gotoTab(page, 'Project settings');
  await page.getByRole('tab', { name: 'Privacy', exact: true }).click();
  // A usual retention period in one click, with what it would do tonight; left as it was.
  const retention = page.getByTestId('retention-settings');
  await retention.getByRole('button', { name: '365 days', exact: true }).click();
  await expect(retention.getByRole('spinbutton')).toHaveValue('365');
  await expect(retention.getByTestId('retention-preview')).toContainText('tonight');
  await retention.getByRole('spinbutton').fill('');
  await expect(retention.getByRole('alert')).toContainText(
    'No period: personal data is kept for ever.',
  );
  await page
    .getByLabel('Do not publish a questionnaire that does not open with the information notice')
    .check();
  await page
    .getByLabel('Exclude people under this age (the questionnaire must screen by age):')
    .check();
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
  await shot(page, 'settings-notice', { fullPage: true });
  // Below 1024 px the topics are one "Section" selector and the form takes the whole width (R11).
  await page.setViewportSize({ width: 820, height: 1180 });
  const section = page.getByRole('combobox', { name: 'Section:' });
  await expect(section).toHaveValue('privacy');
  await expect(page.getByRole('tab', { name: 'Privacy', exact: true })).toBeHidden();
  await section.selectOption('phone');
  await expect(page.getByTestId('cati-settings')).toBeVisible();
  const form = await page.getByTestId('cati-settings').boundingBox();
  expect(form!.x).toBeLessThan(80);
  await section.selectOption('privacy');
  await expect(page.getByTestId('notice-settings')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByRole('tab', { name: 'Privacy', exact: true })).toBeVisible();

  // A new questionnaire: the button adds the standard pair at the start.
  await page.getByRole('tab', { name: 'Questionnaires', exact: true }).click();
  await page.getByRole('button', { name: 'New questionnaire', exact: true }).click();
  await page.getByLabel('Questionnaire name').fill('Con aviso');
  for (const m of ['CATI', 'CAPI', 'CAWI', 'PAPI'])
    await page
      .getByTestId('new-q-modes')
      .getByRole('checkbox', { name: new RegExp(m) })
      .setChecked(m === 'CAPI');
  await page.getByRole('button', { name: 'Create and open' }).click();
  await expect(page.getByRole('tree', { name: 'Outline' })).toBeVisible();
  await page
    .getByRole('button', { name: 'Add the information notice at the start of the questionnaire' })
    .click();
  await expect(outlineItem(page, 'NOTICE_TEXT')).toBeVisible();
  await expect(outlineItem(page, 'NOTICE_ACCEPT')).toBeVisible();
  await expect(
    page.getByRole('button', {
      name: 'Add the information notice at the start of the questionnaire',
    }),
  ).toHaveCount(0);
  await expect(page.getByTestId('save-status')).toHaveAttribute('data-status', 'saved', {
    timeout: 10_000,
  });
  // The project sets a minimum age: the outline offers the age screen after the notice.
  await page
    .getByRole('button', { name: 'Add the age screen: under 18 the interview ends' })
    .click();
  await expect(outlineItem(page, 'AGE_SCREEN')).toBeVisible();
  // A question marked as sensitive is personal data too.
  await outlineItem(page, 'NOTICE_ACCEPT').click();
  await page.getByLabel('Sensitive data (special category)').selectOption({ label: 'Health' });
  await expect(page.getByRole('checkbox', { name: 'Personal data' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Personal data' })).toBeDisabled();
  await page
    .getByLabel('Sensitive data (special category)')
    .selectOption({ label: 'Not sensitive' });
  await shot(page, 'designer-notice', { fullPage: false });
  await expectAccessible(page);

  // Back as it was for the other tests.
  await page.getByRole('link', { name: 'Household Survey 2026' }).first().click();
  await gotoTab(page, 'Project settings');
  await page.getByRole('tab', { name: 'Privacy', exact: true }).click();
  await page
    .getByLabel('Do not publish a questionnaire that does not open with the information notice')
    .uncheck();
  await page
    .getByLabel('Exclude people under this age (the questionnaire must screen by age):')
    .uncheck();
  await page.getByRole('button', { name: 'Save settings', exact: true }).click();
  await expect(page.getByText('Settings saved.', { exact: true })).toBeVisible();
});
