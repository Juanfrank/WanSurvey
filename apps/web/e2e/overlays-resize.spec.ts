import { expect, test, type Page } from './fixtures.js';
import { gotoTab, login, pickOrganisation, shot } from './helpers.js';

/**
 * Turning a tablet or a phone, or resizing the window, closes nothing: a "⋯" menu stays open and
 * moves with its button, a dialog stays open and, on a phone, takes the whole screen with its ✕
 * at the top and its actions at the bottom. The ⓘ bubbles stay inside the screen.
 */
async function openProject(page: Page) {
  await login(page);
  await pickOrganisation(page, 'Demo Research');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
  await expect(page.getByRole('tablist', { name: 'Project sections' })).toBeVisible();
}

async function openCases(page: Page) {
  await openProject(page);
  await page.getByRole('tab', { name: 'Cases', exact: true }).click();
}

test('resizing keeps a ⋯ menu and a dialog open, and a phone shows the dialog full screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openCases(page);

  // A "⋯" menu open at 1280 px is still open at 820 px (a tablet), on screen.
  const more = page.getByRole('button', { name: 'More tools of the case list' });
  await more.click();
  const menu = page.getByRole('menu', { name: 'More tools of the case list' });
  await expect(menu).toBeVisible();
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.waitForTimeout(200);
  await expect(menu).toBeVisible();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toBeInViewport({ ratio: 1 });
  // It moved with its button: it opens just under it.
  const b = (await more.boundingBox())!;
  const m = (await menu.boundingBox())!;
  expect(Math.abs(m.y - (b.y + b.height + 4))).toBeLessThan(2);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  // A dialog open at 1280 px is still open at 390 px (a phone), and fills the screen there.
  await page.setViewportSize({ width: 1280, height: 800 });
  await more.click();
  await page.getByRole('menuitem', { name: 'Share out the free cases…' }).click();
  const share = page.getByRole('dialog', { name: 'Share out at random' });
  await expect(share).toBeVisible();
  // From 640 px the ✕ is not shown (the dialog has a Cancel button and Escape).
  await expect(share.getByRole('button', { name: 'Close' })).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(200);
  await expect(share).toBeVisible();
  const box = (await share.boundingBox())!;
  expect(box).toMatchObject({ x: 0, y: 0, width: 390, height: 844 });
  // The title and its ✕ at the top, the actions at the bottom, all in view.
  await expect(share.getByRole('heading', { name: 'Share out at random' })).toBeInViewport();
  await expect(share.getByRole('button', { name: 'Close' })).toBeInViewport();
  await expect(share.getByRole('button', { name: 'Share out', exact: true })).toBeInViewport();
  await expect(share.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  await shot(page, 'u4-distribute-phone', { fullPage: false });
  // Scrolled to the end, the title and the actions are still in view.
  await share.evaluate((d) => (d.scrollTop = d.scrollHeight));
  await expect(share.getByRole('button', { name: 'Close' })).toBeInViewport();
  await expect(share.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  // Back to a tablet: a box in the middle no taller than the window, its footer in view.
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.waitForTimeout(200);
  await expect(share).toBeVisible();
  expect((await share.boundingBox())!.height).toBeLessThanOrEqual(1180 - 32 + 1);
  await expect(share.getByRole('button', { name: 'Cancel' })).toBeInViewport();
  await page.setViewportSize({ width: 390, height: 844 });
  await share.getByRole('button', { name: 'Close' }).click();
  await expect(share).toBeHidden();
  await expect(more).toBeFocused();
});

test("a row's «⋯» stays open while its table turns into cards and back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openProject(page);
  await gotoTab(page, 'People');
  // A row's «⋯» open on a computer (a table)…
  const row = page
    .locator('tr[data-person]')
    .filter({ has: page.getByRole('button', { name: /^Actions for / }) })
    .first();
  const button = row.getByRole('button', { name: /^Actions for / });
  const name = (await button.getAttribute('aria-label'))!;
  await button.click();
  const menu = page.getByRole('menu', { name });
  await expect(menu).toBeVisible();
  // …is open on a phone, under the same person's card (a different element: R5)…
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('[data-view="cards"]')).toBeVisible();
  const card = page.getByRole('button', { name, exact: true });
  await expect(card).toHaveAttribute('aria-expanded', 'true');
  await expect(menu).toBeVisible();
  await expect(menu).toBeInViewport({ ratio: 1 });
  const b = (await card.boundingBox())!;
  expect(Math.abs((await menu.boundingBox())!.y - (b.y + b.height + 4))).toBeLessThan(2);
  // …and again on the computer, under the row's button.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('[data-view="table"]')).toBeVisible();
  await expect(menu).toBeVisible();
  await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  // Escape still closes it, and only one row's menu is ever open.
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('an ⓘ near the edge of a phone opens inside the screen', async ({ page }) => {
  // The project's overview (its first tab) has ⓘ beside its cards' titles.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openProject(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const tips = page.locator('[data-tip]');
  await expect(tips.first()).toBeAttached();
  const count = await tips.count();
  let tried = 0;
  for (let i = 0; i < count; i++) {
    const tip = tips.nth(i);
    if (!(await tip.isVisible())) continue;
    await tip.scrollIntoViewIfNeeded();
    await tip.focus();
    const bubble = page.locator(
      `[role="tooltip"][id="${await tip.getAttribute('aria-describedby')}"]`,
    );
    await expect(bubble).toBeVisible();
    const r = (await bubble.boundingBox())!;
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(390);
    if (tried === 0) await shot(page, 'u4-infotip-phone', { fullPage: false });
    await page.keyboard.press('Escape');
    tried++;
  }
  expect(tried).toBeGreaterThan(0);
});
