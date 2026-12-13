import { expect, overlaysSettled, test, type Page } from './fixtures.js';
import {
  expectAccessible,
  expectWhole,
  login,
  shot,
  pickOrganisation,
  openFilters,
  closeFilters,
} from './helpers.js';

const INTERVIEWER = 'interviewer@demo.wansurvey.test';
const SUPERVISOR = 'supervisor@demo.wansurvey.test';

async function openProject(page: Page, email: string) {
  await login(page, email);
  await pickOrganisation(page, 'Demo Research');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
  await expect(page.getByRole('tablist', { name: 'Project sections' })).toBeVisible();
}

const saveStatus = (page: Page) => page.getByTestId('save-status');
/** Keys are variable names (A1_CONSENT…): match the item id they start with. */
const question = (page: Page, id: string) => page.locator(`[data-qkey^="${id}"]`).first();
/** The question is on screen and has keyboard focus (the runner moves it there after render). */
async function onQuestion(page: Page, id: string) {
  const q = question(page, id);
  await expect(q).toBeVisible();
  await expect
    .poll(() =>
      q.evaluate((el) => el === document.activeElement || el.contains(document.activeElement)),
    )
    .toBe(true);
}

test('an interview autosaves, survives a reload and going offline, and submits', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await openProject(page, INTERVIEWER);
  await page.getByRole('tab', { name: 'My cases' }).click();
  await openFilters(page);
  await page.getByRole('combobox', { name: /^Status/ }).selectOption('assigned');
  await closeFilters(page);
  const row = page.getByTestId('cases-table').locator('tbody tr').first();
  // Wait for the filtered list (earlier tests finish some of these cases).
  await expect(row).toContainText('Assigned');
  const caseId = (await row.getAttribute('data-case'))!;
  // Straight from the work list: the questionnaire has two modes, so the mode is asked first.
  await row.getByRole('button', { name: `Start case ${caseId}` }).click();
  const start = page.getByRole('dialog', { name: `Start an interview on case ${caseId}` });
  await start.getByLabel('Mode').selectOption('CAPI');
  // The dialog is the screen's, not the row's: turning to a phone, where the row becomes a card,
  // keeps it open with the choice made, its button in the footer.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('cases-table')).toHaveAttribute('data-view', 'cards');
  await expect(start).toBeVisible();
  await expect(start.getByLabel('Mode')).toHaveValue('CAPI');
  await expect(start.getByRole('button', { name: 'Start interview' })).toBeInViewport();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(start).toBeVisible();
  await shot(page, 'v2-my-cases-start-dialog', { fullPage: false });
  await start.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Case ${caseId}`) })).toBeVisible();

  // Personal data only where the questionnaire puts it: the consent text greets the person by
  // name; the case details list no name, surname or contacts.
  await onQuestion(page, 'A0_CONSENT_TEXT');
  await expect(question(page, 'A0_CONSENT_TEXT')).toContainText(/Hola [^,•{]+, estamos/);
  const side = page.getByRole('complementary', { name: 'Case details' });
  await expect(side.getByTestId('sample-data')).toContainText('City');
  await expect(side.getByTestId('sample-data')).not.toContainText(/First name|Last name/);
  await expect(side.getByRole('heading', { name: 'Contacts' })).toHaveCount(0);
  await shot(page, 'v2-interview-minimal-personal-data', { fullPage: false });
  // Consent text, consent yes, age 40: by keyboard.
  await page.keyboard.press('Enter');
  await onQuestion(page, 'A1');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await onQuestion(page, 'A2');
  await page.keyboard.type('40');
  await page.keyboard.press('Enter');
  await onQuestion(page, 'A3');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 });
  await shot(page, 'interview-screen');
  await expectAccessible(page);
  // Where the interview sits: the project, the interviewer's cases and the case (64).
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs).toContainText('Household Survey 2026');
  await expect(crumbs.getByRole('link', { name: 'My cases' })).toBeVisible();
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText(`Case ${caseId}`);
  // The case is never cut short: the steps before it give way first.
  await expectWhole(crumbs.locator('h1 > span'));
  await shot(page, 'v2-interview-breadcrumb', { fullPage: false });
  // A note before stopping: the card shown when it is taken up again repeats it (176).
  await page.keyboard.press('Control+m');
  const noteDialog = page.getByRole('dialog', { name: /^Note on / });
  await noteDialog.getByLabel('Note').fill('Call back after 5 pm, the respondent is at work');
  await noteDialog.getByRole('button', { name: 'Add note' }).click();
  await expect(noteDialog).toBeHidden();
  await onQuestion(page, 'A3');

  // Reload: same question, same answers.
  await page.reload();
  await onQuestion(page, 'A3');
  await expect(page.getByTestId('answers-so-far')).toContainText('40');
  // Taken up again: where it stopped; the region from the sample is still to be confirmed.
  await expect(page.getByTestId('resume-card')).toContainText('You stopped at');
  await expect(page.getByTestId('prefilled-answers')).toContainText('E5_REGION');
  await expect(page.getByTestId('resume-note')).toContainText('Call back after 5 pm');
  await shot(page, 'interview-resumed');
  await shot(page, 'v2-interview-resume-note', { fullPage: false });
  // The same screen on a phone and a tablet: the question first, the actions at the bottom.
  // One tab of a browser holds an interview at a time (I6), so this one steps away meanwhile.
  const url = page.url();
  await page.goto('about:blank');
  for (const [name, size] of [
    ['interview-phone', { width: 390, height: 844 }],
    ['interview-tablet', { width: 820, height: 1180 }],
  ] as const) {
    const small = await context.newPage();
    await small.setViewportSize(size);
    await small.goto(url);
    await expect(small.getByTestId('runner')).toBeVisible();
    // The question first; the case details below it, folded behind one line (R9).
    const details = small.getByRole('complementary', { name: 'Case details' });
    const fold = details.getByRole('button', { name: /^Case details/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(fold).toContainText('Section: ');
    await expect(details.getByTestId('section-nav')).toBeHidden();
    expect((await details.boundingBox())!.y).toBeGreaterThan(
      (await small.getByTestId('runner').boundingBox())!.y,
    );
    const actionBar = small.getByTestId('interview-actions');
    await expect(actionBar).toBeInViewport();
    // The bar's own "Hide/Show case details" is for the column of a wide screen.
    await expect(actionBar.getByRole('button', { name: /case details/ })).toHaveCount(0);
    if (size.width < 640) {
      // On a phone the bar is one line fixed at the bottom: Note, Pause and "⋯" with leaving,
      // 44 px tall; keyboard shortcuts are not offered. The page keeps room for it.
      await expect(actionBar).toHaveCSS('position', 'fixed');
      await expect(actionBar.getByRole('button', { name: 'Keyboard shortcuts' })).toHaveCount(0);
      const barBox = (await actionBar.boundingBox())!;
      expect(barBox.height).toBeLessThan(72);
      expect(barBox.y + barBox.height).toBeCloseTo(size.height, 0);
      for (const b of await actionBar.getByRole('button').all())
        expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await small.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      expect((await details.boundingBox())!.y + (await details.boundingBox())!.height).toBeLessThan(
        (await actionBar.boundingBox())!.y + 1,
      );
      await small.evaluate(() => window.scrollTo(0, 0));
      await actionBar.getByRole('button', { name: 'More actions of the interview' }).click();
      const more = small.getByRole('menu', { name: 'More actions of the interview' });
      await expect(more.getByRole('menuitem', { name: 'Suspend and leave' })).toBeVisible();
      await small.keyboard.press('Escape');
      await expect(more).toBeHidden();
      // Nothing sideways: long wording wraps.
      expect(
        await small.evaluate(() => document.scrollingElement!.scrollWidth),
      ).toBeLessThanOrEqual(size.width);
    } else {
      // A tablet keeps every action in view.
      for (const label of ['Note', 'Pause', 'Suspend and leave'])
        await expect(actionBar.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
    // Opened, the case details are in place under the question.
    await fold.click();
    await expect(fold).toHaveAttribute('aria-expanded', 'true');
    await expect(details.getByTestId('section-nav')).toBeVisible();
    await expect(details.getByTestId('answers-so-far')).toContainText('40');
    await fold.click();
    await expect(details.getByTestId('section-nav')).toBeHidden();
    // Under 1024 px only "‹ Case HH0031", whole; "Saved" on the line of the clocks.
    await expect(small.getByRole('navigation', { name: 'Breadcrumb' })).toHaveCount(0);
    await expect(small.getByRole('link', { name: 'Back to My cases' })).toBeVisible();
    await expectWhole(small.getByRole('heading', { level: 1 }));
    const clockBox = await small.getByTestId('elapsed').boundingBox();
    const savedBox = await saveStatus(small).boundingBox();
    expect(Math.abs((clockBox?.y ?? 0) - (savedBox?.y ?? 99))).toBeLessThan(12);
    await shot(small, name, { fullPage: false });
    await small.close();
  }
  // On a phone with a touch screen, Back and Next stay at the bottom, under the thumb (171).
  // (Same browser, so the same device: a touch screen emulated on a page of its own.)
  const thumb = await context.newPage();
  await thumb.setViewportSize({ width: 390, height: 844 });
  const cdp = await context.newCDPSession(thumb);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await thumb.goto(url);
  await expect(thumb.getByTestId('runner')).toBeVisible();
  await expect.poll(() => thumb.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  await thumb.getByTestId('resume-card').getByRole('button', { name: 'Continue here' }).click();
  const bar = thumb.getByTestId('runner-nav');
  await expect(bar).toHaveCSS('position', 'sticky');
  await expect(bar.getByRole('button', { name: /^Next/ })).toBeInViewport();
  // Just above the interview's own bar, fixed at the very bottom: neither covers the other.
  const navBox = (await bar.boundingBox())!;
  const actionsBox = (await thumb.getByTestId('interview-actions').boundingBox())!;
  expect(navBox.y + navBox.height).toBeLessThanOrEqual(actionsBox.y + 1);
  // No keyboard hints on a touch screen.
  await expect(bar.getByText('Enter', { exact: true })).toBeHidden();
  await expect(bar.getByText('Shift+Enter', { exact: true })).toBeHidden();
  await shot(thumb, 'v2-interview-phone-thumb-nav', { fullPage: false });
  await thumb.close();
  await page.goto(url);
  await expect(page.getByTestId('runner')).toBeVisible();
  await page.getByTestId('resume-card').getByRole('button', { name: 'Continue here' }).click();
  await expect(page.getByTestId('resume-card')).toBeHidden();

  // Turning the screen loses nothing (R5): the note dialog opened at 1280 px, half written, is
  // still open at 820 px (where the case details fold) and on a phone; the case details opened
  // on a tablet are still open after a turn to a laptop's width and back.
  await page.getByTestId('interview-actions').getByRole('button', { name: 'Note' }).click();
  const turning = page.getByRole('dialog', { name: /^Note on / });
  await turning.getByLabel('Note').fill('Half a note');
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.waitForTimeout(200);
  await expect(turning).toBeVisible();
  await expect(turning.getByLabel('Note')).toHaveValue('Half a note');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await expect(turning).toBeVisible();
  await expect(turning.getByLabel('Note')).toHaveValue('Half a note');
  await page.keyboard.press('Escape');
  await expect(turning).toBeHidden();
  await page.setViewportSize({ width: 820, height: 1180 });
  const folded = page.getByRole('button', { name: /^Case details/ });
  await folded.click();
  await expect(page.getByTestId('section-nav')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByTestId('section-nav')).toBeVisible();
  await expect(folded).toBeHidden();
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(folded).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('section-nav')).toBeVisible();
  // The "⋯" with leaving, open on a phone, is still open once turned to a tablet.
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByTestId('interview-actions')
    .getByRole('button', { name: 'More actions of the interview' })
    .click();
  const leaving = page.getByRole('menu', { name: 'More actions of the interview' });
  await expect(leaving.getByRole('menuitem', { name: 'Suspend and leave' })).toBeVisible();
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.waitForTimeout(200);
  await expect(leaving).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(leaving).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 720 });

  // In the dark theme the header and the action bar keep their contrast too.
  await page.evaluate(() => localStorage.setItem('ws.theme', 'dark'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await onQuestion(page, 'A3');
  await expectAccessible(page);
  await shot(page, 'dark-interview', { fullPage: false });
  await page.evaluate(() => localStorage.setItem('ws.theme', 'light'));
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await onQuestion(page, 'A3');

  // Offline: the answer stays on the device, then reaches the server.
  await context.setOffline(true);
  await question(page, 'A3').getByRole('radio').first().check();
  await question(page, 'A3').getByRole('radio').first().press('Enter');
  await onQuestion(page, 'A4');
  await expect(saveStatus(page)).toHaveText('Saved on this device');
  await context.setOffline(false);
  await expect(saveStatus(page)).toHaveText('Saved', { timeout: 15_000 });

  // Shortcuts: help, pause.
  await page.keyboard.press('?');
  await expect(page.getByTestId('shortcuts')).toContainText('Ctrl+M');
  await overlaysSettled(page, 1);
  await page.getByRole('button', { name: 'Close' }).click();
  // The note dialog too: axe looks at it open, and Escape gives the focus back.
  await page.keyboard.press('Control+m');
  const note = page.getByRole('dialog', { name: /^Note on / });
  await overlaysSettled(page, 2);
  await expect(note).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(note).toBeHidden();
  await page.keyboard.press('Control+p');
  await expect(page.getByTestId('paused')).toBeVisible();
  await page.getByTestId('paused').getByRole('button', { name: 'Resume' }).click();

  // Back to consent and change it to No: later answers are cleared and the interview ends.
  await page.getByTestId('section-nav').getByRole('button').first().click();
  await onQuestion(page, 'A0_CONSENT_TEXT');
  await page.keyboard.press('Enter');
  await onQuestion(page, 'A1');
  await page.keyboard.type('2');
  await expect(page.getByText(/removed \d+ later answers/)).toBeVisible();
  await page.keyboard.press('Enter');
  // One end card: a summary, submit, and going back to review.
  await expect(page.getByTestId('end-summary')).toContainText('Duration');
  // The disposition by its name, not its code.
  await expect(page.getByText('The interview has ended (refusal).')).toBeVisible();
  await shot(page, 'v2-interview-end-disposition', { fullPage: false });
  await expect(page.getByRole('button', { name: 'Go back to the last question' })).toBeVisible();
  await shot(page, 'interview-end');
  await page.getByRole('button', { name: 'Submit interview' }).click();
  await expect(page.getByRole('tablist', { name: 'Project sections' })).toBeVisible();
  await page.getByRole('tab', { name: 'My cases' }).click();
  await page.getByLabel('Search id or sample data').fill(caseId);
  await expect(page.locator(`tr[data-case="${caseId}"]`)).toContainText('Finalised');

  // The supervisor sees the interview and every answer change.
  const sup = await context.browser()!.newPage();
  await openProject(sup, SUPERVISOR);
  await sup.getByRole('tab', { name: 'Cases' }).click();
  await sup.getByLabel('Search id or sample data').fill(caseId);
  await sup.getByRole('button', { name: `Open case ${caseId}` }).click();
  const d = sup.getByRole('dialog', { name: `Case ${caseId}` });
  const history = d.getByTestId('interviews');
  await expect(history).toContainText('Submitted · Refusal');
  await history.locator('summary', { hasText: 'Changes' }).click();
  await expect(
    history.getByTestId('answer-history').locator('tr[data-reason="path_change"]').first(),
  ).toBeVisible();
  await shot(sup, 'interview-history');
  await expectAccessible(sup);
});

test('an interview open in another browser is continued there on request, nothing lost', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await openProject(page, INTERVIEWER);
  await page.getByRole('tab', { name: 'My cases' }).click();
  await openFilters(page);
  await page.getByRole('combobox', { name: /^Status/ }).selectOption('assigned');
  await closeFilters(page);
  const row = page.getByTestId('cases-table').locator('tbody tr').first();
  await expect(row).toContainText('Assigned');
  const caseId = (await row.getAttribute('data-case'))!;
  await row.getByRole('button', { name: `Start case ${caseId}` }).click();
  const start = page.getByRole('dialog', { name: `Start an interview on case ${caseId}` });
  await start.getByLabel('Mode').selectOption('CAPI');
  await start.getByRole('button', { name: 'Start interview' }).click();
  await onQuestion(page, 'A0_CONSENT_TEXT');
  await page.keyboard.press('Enter');
  await onQuestion(page, 'A1');
  await page.keyboard.type('1');
  await page.keyboard.press('Enter');
  await onQuestion(page, 'A2');
  await expect(saveStatus(page)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 });
  const url = page.url();

  // The same interviewer opens it in another browser: it is shown, held by the first one.
  const other = await browser.newContext({ storageState: './e2e/english-ui.json' });
  try {
    const second = await other.newPage();
    await login(second, INTERVIEWER);
    await pickOrganisation(second, 'Demo Research');
    await second.goto(url);
    const held = second.getByTestId('held-elsewhere');
    await expect(held).toContainText('This interview is open on another device');
    await expect(held).toContainText('The last change from there arrived');
    await expect(second.getByTestId('runner')).toHaveCount(0);
    await expectAccessible(second);
    await shot(second, 'v2-interview-held-elsewhere', { fullPage: false });
    await held.getByRole('button', { name: 'Continue on this device' }).click();
    const ask = second.getByRole('dialog', { name: 'Continue the interview on this device?' });
    await expect(ask).toContainText('The other copy stops saving');
    await ask.getByRole('button', { name: 'Continue on this device' }).click();
    // Continued here with what the first browser saved, and saved from here on.
    await onQuestion(second, 'A2');
    await expect(held).toHaveCount(0);
    await second.keyboard.type('40');
    await second.keyboard.press('Enter');
    await onQuestion(second, 'A3');
    await expect(saveStatus(second)).toHaveAttribute('data-status', 'saved', { timeout: 10_000 });
    await expect(second.getByTestId('answers-so-far')).toContainText('40');

    // The first browser learns at its next send that it no longer holds it, and can take it back.
    await page.keyboard.type('41');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('held-elsewhere')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('runner')).toHaveCount(0);
  } finally {
    await other.close();
  }
});
