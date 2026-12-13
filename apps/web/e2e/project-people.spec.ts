import { expect, test } from './fixtures.js';
import { expectAccessible, login, shot, gotoTab } from './helpers.js';

test('the project manager gives someone a role in the project, from the project', async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
  await gotoTab(page, 'People');
  await expect(page.getByRole('heading', { name: 'Users of the project' })).toBeVisible();

  // "Add a user" opens a side panel.
  await page.getByRole('button', { name: '+ Add a user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a user' });
  // A manager gives roles from supervisor down.
  await expect(dialog.getByRole('radio', { name: /^Project manager/ })).toHaveCount(0);
  // One search box over a list to tick; nobody found says so. A manager does not invite
  // people to the organisation, so there is no link to Users here: the administrators who
  // can are named, with a link to write to them.
  const search = dialog.getByRole('searchbox', { name: 'User' });
  await search.fill('nobody-by-this-name');
  await expect(dialog.getByText('Nobody matches the search.')).toBeVisible();
  await expect(dialog.getByRole('link', { name: /Invite someone new/ })).toHaveCount(0);
  await expect(dialog.getByTestId('ask-to-invite')).toContainText(
    'Only an administrator of the organisation can invite someone new',
  );
  await expect(dialog.getByRole('link', { name: /^Write to / }).first()).toHaveAttribute(
    'href',
    /^mailto:/,
  );
  await search.fill('client.viewer');
  await dialog.getByRole('checkbox', { name: /client\.viewer@demo\.wansurvey\.test/ }).check();
  await expect(dialog.getByText('1 chosen')).toBeVisible();
  await dialog.getByRole('radio', { name: /^Reviewer/ }).check();
  // A client given access to interviews and recordings: the dialog says so and asks why.
  const warning = dialog.getByTestId('external-warning');
  await expect(warning).toContainText('See all interviews');
  await expect(warning).toContainText('Listen to interview recordings');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await dialog
    .getByRole('textbox', { name: /Why do they need it/ })
    .fill('Audits the fieldwork for the client');
  await shot(page, 'project-people-external');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Demo client_viewer is now Reviewer in this project.')).toBeVisible();
  const row = page.locator('tr[data-person="client.viewer@demo.wansurvey.test"]');
  // On a computer, a table (cards on a phone).
  await expect(row).toBeVisible();
  await expect(row).toContainText('Reviewer');
  await expect(row).toContainText('Client (read only)');
  await shot(page, 'project-people');
  await expectAccessible(page);

  // Back as it was for the other tests.
  // Change role and Remove are in the row's "⋯".
  await row.getByRole('button', { name: 'Actions for Demo client_viewer' }).click();
  const remove = page.getByRole('menuitem', { name: 'Remove Demo client_viewer from the project' });
  await expect(remove).toBeVisible();
  await shot(page, 'p2-project-people-row-menu', { fullPage: false });
  // A screenshot at other widths (SHOT_WIDTHS) draws the cards and back: the «⋯» stays open.
  await expect(remove).toBeVisible();
  await remove.click();
  const confirm = page.getByRole('dialog', {
    name: 'Remove Demo client_viewer from this project?',
  });
  await expect(confirm).toContainText('Their role in the organisation stays');
  await confirm.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByText('Demo client_viewer left the project.')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('several people are chosen at once, with one role', async ({ page }) => {
  await login(page);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
  await gotoTab(page, 'People');
  await page.getByRole('button', { name: '+ Add a user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a user' });
  const boxes = dialog.getByTestId('pp-choices').getByRole('checkbox');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await expect(dialog.getByText('2 chosen')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Add 2' })).toBeVisible();
  // Not saved: other specs count this project's people.
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});
