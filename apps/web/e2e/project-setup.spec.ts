import { expect, test, type Page } from './fixtures.js';
import { expectAccessible, login, pickOrganisation, shot, acceptConfirm } from './helpers.js';

const CODE = `TEL${Date.now() % 100000}`;
const NAME = `Phone survey ${CODE}`;

/** A frame of 20 people with a phone each. */
function frame() {
  const rows = ['id,first_name,phone'];
  for (let i = 1; i <= 20; i++)
    rows.push(
      [`T${String(i).padStart(3, '0')}`, `Person ${i}`, `96${1000000 + i * 3191}`].join(','),
    );
  return Buffer.from(rows.join('\n'));
}

const steps = (page: Page) => page.getByRole('navigation', { name: 'Setup steps' });
const step = (page: Page, name: string) =>
  steps(page).getByRole('button', { name: new RegExp(`^${name}`) });
const heading = (page: Page, name: string) =>
  page.getByRole('heading', { level: 2, name, exact: true });
const actions = (page: Page) => page.getByTestId('setup-actions');

test('a phone project from creation to open fieldwork, through its setup', async ({ page }) => {
  test.setTimeout(180_000);
  await login(page);
  await pickOrganisation(page, 'Demo Research');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();

  // Created with one mode, the telephone: the setup opens at its first step.
  await page.getByRole('button', { name: 'New project' }).click();
  const form = page.getByRole('form', { name: 'New project' });
  // Sent with something wrong, the form says what beside the field, instead of a grey button.
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(form.getByText('Type the project’s name.')).toBeVisible();
  await expect(form.getByLabel('Name')).toBeFocused();
  // The code is proposed from the name's initials, and never one the organisation has
  // (the demo project is HH2026).
  await form.getByLabel('Name').fill('Hogares de Hoy 2026');
  await expect(form.getByLabel('Code')).toHaveValue('HH2026-2');
  await form.getByLabel('Name').fill(NAME);
  await form.getByLabel('Code').fill('tel 2027');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(form.getByText(/no spaces/)).toBeVisible();
  await expect(form.getByLabel('Code')).toHaveAttribute('aria-invalid', 'true');
  // Changed by hand, the proposal is one click away.
  const proposed = form.getByTestId('new-project-code-suggestion');
  await expect(proposed).toContainText('Use the proposed one:');
  await proposed.click();
  await expect(form.getByLabel('Code')).not.toHaveAttribute('aria-invalid', 'true');
  await expect(proposed).toHaveCount(0);
  await form.getByLabel('Code').fill(CODE);
  await expect(form.getByText(/no spaces/)).toHaveCount(0);
  // No mode is ticked for you.
  await expect(form.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await form.getByRole('checkbox', { name: 'Phone', exact: true }).check();
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(/\/projects\/[^/]+\/setup/);
  const setupUrl = page.url().replace(/\?.*$/, '');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(NAME);
  // Only the steps a phone survey needs, in the order the work happens.
  await expect(steps(page).locator('[data-step]')).toHaveCount(8);
  expect(
    await steps(page)
      .locator('[data-step]')
      .evaluateAll((b) => b.map((x) => x.getAttribute('data-step'))),
  ).toEqual([
    'settings',
    'members',
    'questionnaire',
    'sample',
    'calling',
    'assignment',
    'test',
    'open',
  ]);
  await expect(step(page, 'Settings')).toHaveAttribute('aria-current', 'step');
  await expect(heading(page, 'Settings')).toBeVisible();
  await expectAccessible(page);
  await shot(page, 'setup-settings');

  // On a phone: "Step 1 of 8", which opens the list.
  await page.setViewportSize({ width: 390, height: 844 });
  const stepOf = page.getByTestId('setup-step-of');
  await expect(stepOf).toHaveText(/Step 1 of 8 · Settings/);
  await expect(step(page, 'Members')).toBeHidden();
  await stepOf.click();
  await expect(step(page, 'Members')).toBeVisible();
  await shot(page, 'setup-phone', { fullPage: false });
  await stepOf.click();
  await page.setViewportSize({ width: 1280, height: 800 });

  // 1. Settings: the fieldwork dates, and the legal basis for calling people.
  await expect(page.getByTestId('setup-basics')).toBeVisible();
  await expect(
    page.getByTestId('setup-basics').getByRole('checkbox', { name: 'Phone', exact: true }),
  ).toBeChecked();
  // Languages by name, picked from a list: add English, then take it away again.
  const languages = page.getByTestId('setup-languages');
  await expect(languages).toContainText('es');
  await page.getByRole('combobox', { name: '+ Add a language…' }).selectOption('en');
  await expect(languages.getByRole('listitem')).toHaveCount(2);
  await languages
    .getByRole('button', { name: /^Remove / })
    .last()
    .click();
  await expect(languages.getByRole('listitem')).toHaveCount(1);
  await page.getByLabel('Fieldwork starts').fill('2027-01-11');
  await page.getByLabel('Fieldwork ends').fill('2027-02-26');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  // "Still missing" leads to the field that fixes each item, opening its topic.
  await page
    .getByTestId('setup-missing')
    .getByRole('button', { name: 'The legal basis for telephone calls' })
    .click();
  await expect(page.getByLabel('Telephone calls')).toBeFocused();
  await page.getByLabel('Telephone calls').selectOption({ label: 'Public task' });
  // The chosen basis says what it means; the folded guide explains all four.
  await expect(page.getByTestId('basis-meaning')).toContainText('official statistics');
  await page.getByText('Which one to choose?').click();
  await expect(page.getByTestId('basis-guide')).toContainText('Legitimate interest');
  await shot(page, 'setup-lawful-basis');
  // Leaving the step with a change not saved asks first: kept editing, then saved and on.
  await expect(page.getByTestId('setup-save-all')).toContainText('There are changes not saved.');
  await actions(page).getByRole('button', { name: 'Continue' }).click();
  const leave = page.getByRole('dialog', { name: 'Changes not saved' });
  await leave.getByRole('button', { name: 'Keep editing' }).click();
  await expect(leave).toHaveCount(0);
  await expect(heading(page, 'Settings')).toBeVisible();
  await actions(page).getByRole('button', { name: 'Continue' }).click();
  await leave.getByRole('button', { name: 'Save and go on' }).click();

  // 2. Members: an interviewer for the calls.
  await expect(heading(page, 'Members')).toBeFocused();
  await expect(step(page, 'Settings')).toHaveAttribute('data-state', 'done');
  // Done already: the organisation has interviewers of all its projects, and the step says so.
  await expect(step(page, 'Members')).toHaveAttribute('data-state', 'done');
  await expect(page.getByTestId('setup-info')).toContainText('in the whole organisation');
  await page.getByRole('button', { name: '+ Add a user' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a user' });
  await dialog.getByRole('searchbox', { name: 'User' }).fill('interviewer@');
  await dialog.getByRole('checkbox', { name: /interviewer@demo\.wansurvey\.test/ }).check();
  await dialog.getByRole('radio', { name: /^Interviewer/ }).check();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(
    page.getByText('Demo interviewer is now Interviewer in this project.'),
  ).toBeVisible();
  await expect(step(page, 'Members')).toHaveAttribute('data-state', 'done');
  // Someone in the project itself: nothing left to explain.
  await expect(page.getByTestId('setup-info')).toHaveCount(0);

  // 3. The questionnaire: created here, published in the designer.
  await actions(page).getByRole('button', { name: 'Continue' }).click();
  await expect(heading(page, 'Questionnaire')).toBeFocused();
  await page.getByRole('button', { name: 'New questionnaire', exact: true }).click();
  await page.getByLabel('Questionnaire name').fill('Phone questionnaire');
  // The project's one mode is ticked for you.
  await expect(
    page.getByTestId('new-q-modes').getByRole('checkbox', { name: /CATI/ }),
  ).toBeChecked();
  await page.getByRole('button', { name: 'Create and open' }).click();
  await expect(page.getByRole('tree', { name: 'Outline' })).toBeVisible();
  await page
    .getByRole('tree', { name: 'Outline' })
    .getByRole('treeitem', { name: /SEC_A/ })
    .click();
  await page.getByRole('button', { name: 'Add a question' }).click();
  await page.getByRole('menuitem', { name: /^Single choice/ }).click();
  await page.getByRole('tab', { name: 'Question', exact: true }).click();
  await page.getByLabel('Variable name').fill('_WORK');
  await page.getByLabel('Variable name').press('Tab');
  await page.getByLabel('Question wording (es)').fill('¿Trabaja?');
  await page.getByLabel('Label of option 1 (es)').fill('Sí');
  await page.getByLabel('Label of option 2 (es)').fill('No');
  await page.getByRole('button', { name: 'Publish…' }).click();
  const publish = page.getByRole('dialog', { name: 'Publish a new version' });
  await publish.getByRole('button', { name: 'Publish version 1' }).click();
  await expect(publish).toBeHidden();

  // Back to the setup: it opens at the first step not done, the sample.
  await page.goto(setupUrl);
  await expect(heading(page, 'Sample')).toBeVisible();
  await expect(step(page, 'Sample')).toHaveAttribute('aria-current', 'step');
  await expect(step(page, 'Questionnaire')).toHaveAttribute('data-state', 'done');

  // 4. The sample: a frame of 20, all of them selected.
  await expect(page.getByTestId('setup-questionnaire')).toHaveText(
    'Questionnaire: Phone questionnaire',
  );
  const selector = page.getByTestId('sampling');
  await selector.getByRole('button', { name: 'Import sample' }).click();
  await page.getByLabel('Sample file (.csv or .xlsx)').setInputFiles({
    name: 'phones.csv',
    mimeType: 'text/csv',
    buffer: frame(),
  });
  await page.getByRole('button', { name: 'Upload and read' }).click();
  await page.getByLabel('Country code for phones without one').fill('51');
  await page.getByRole('button', { name: 'Check the file' }).click();
  await page.getByRole('button', { name: 'Load 20 units into the frame' }).click();
  await page.getByRole('button', { name: 'Continue with the design' }).click();
  await expect(selector.getByTestId('frame-units')).toHaveText('20 units');
  await selector
    .getByRole('combobox', { name: 'Objective' })
    .selectOption({ label: 'A fixed number of completes' });
  await selector.getByRole('textbox', { name: 'Completes wanted' }).fill('5');
  await selector.getByRole('textbox', { name: 'Expected response' }).fill('50');
  await selector.getByRole('textbox', { name: 'Expected response' }).press('Tab');
  await expect(selector.locator('[data-size="toSelect"]')).toHaveText('10');
  await selector.getByRole('button', { name: 'Select the sample and create the cases…' }).click();
  await acceptConfirm(page);
  await expect(selector.locator('[data-role="main"]')).toContainText('10');
  await expect(step(page, 'Sample')).toHaveAttribute('data-state', 'done');

  // 5–7. The calling rules, the assignment and the test: checked and confirmed, each leading
  // on to the next step.
  await actions(page).getByRole('button', { name: 'Continue' }).click();
  await expect(heading(page, 'Calling rules')).toBeFocused();
  await expect(page.getByTestId('cati-settings')).toBeVisible();
  // What "Confirm" keeps is said first: these steps have defaults.
  await expect(page.getByTestId('setup-confirm-summary')).toContainText(
    'Confirming keeps: calls from 09:00 to 21:00',
  );
  await actions(page).getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByText('“Calling rules” is confirmed.')).toBeVisible();
  await expect(step(page, 'Calling rules')).toHaveAttribute('data-state', 'done');
  await expect(heading(page, 'Assignment')).toBeFocused();
  await actions(page).getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(step(page, 'Assignment')).toHaveAttribute('data-state', 'done');
  await expect(heading(page, 'Test')).toBeFocused();
  // The preview, in the questionnaire's mode.
  await expect(
    page.getByTestId('setup-test-links').getByRole('link', { name: 'Test in Phone' }),
  ).toHaveAttribute('href', /sub=preview.*mode=CATI|mode=CATI.*sub=preview/);
  await actions(page).getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(step(page, 'Test')).toHaveAttribute('data-state', 'done');

  // 8. Every required step is done: fieldwork opens.
  await expect(heading(page, 'Open fieldwork')).toBeFocused();
  await expect(page.getByText('Every required step is done: fieldwork can open.')).toBeVisible();
  await shot(page, 'setup-open');
  await page.getByRole('button', { name: 'Open fieldwork', exact: true }).click();
  // Asked first: what starts, and what stays as it is.
  const opening = page.getByRole('dialog', { name: /^Open fieldwork of / });
  await expect(opening).toContainText('the call queue serves cases to interviewers');
  await expect(opening).toContainText('the setup no longer changes them');
  await opening.getByRole('button', { name: 'Open fieldwork', exact: true }).click();
  await expect(page.getByTestId('setup-opened')).toHaveText(
    'Fieldwork is open: the project is active.',
  );
  await expect(
    page
      .getByTestId('setup-next-steps')
      .getByRole('link', { name: 'Follow fieldwork on the project’s page' }),
  ).toBeVisible();
  await expect(step(page, 'Open fieldwork')).toHaveAttribute('data-state', 'done');

  // The project is active: no banner on its page, and its status says so.
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: NAME })
    .click();
  await expect(page.getByTestId('setup-banner')).toHaveCount(0);
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await expect(page.getByTestId('projects').locator('li', { hasText: NAME })).toContainText(
    `${CODE} · active`,
  );
});
