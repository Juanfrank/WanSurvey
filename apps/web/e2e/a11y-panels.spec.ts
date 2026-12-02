import { expect, overlaysSettled, test, type Page } from './fixtures.js';
import { expectAccessible, login, openAccount, shot } from './helpers.js';

/**
 * Side panels and menus, in each state they can be in, with axe (colour contrast included) and
 * the keyboard: the application's side panel (open, compact, over the content, on a phone), the
 * account menu, and the side drawers of the designer (outline) and the calls screen (callbacks).
 */
const INTERVIEWER = 'interviewer@demo.wansurvey.test';

async function openProject(page: Page, email?: string) {
  await login(page, email);
  await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
  await expect(page.getByRole('tablist', { name: 'Project sections' })).toBeVisible();
}

test('the application side panel: open, compact, opened over the content, by keyboard', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav).toBeVisible();
  await expectAccessible(page);
  // The sections open and close; the choice is kept (folded away by default off their pages).
  await nav.getByRole('button', { name: 'Show the pages of Administration' }).click();
  await expect(nav.getByRole('group', { name: 'Administration' })).toBeVisible();
  await expectAccessible(page);
  await page.reload();
  await expect(nav.getByRole('group', { name: 'Administration' })).toBeVisible();

  // Compact: a rail of icons; every link keeps its name for a screen reader.
  await page.getByRole('button', { name: 'Compact the side panel' }).click();
  const toggle = page.getByRole('button', { name: 'Keep the side panel open' });
  await expect(toggle).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Projects', exact: true })).toBeAttached();
  await page.mouse.move(900, 500);
  await expectAccessible(page);

  // Keyboard focus on the rail opens it over the content; leaving closes it.
  await nav.getByRole('link', { name: 'Home' }).focus();
  await expect(nav.getByRole('link', { name: 'Projects', exact: true })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('main').focus();

  // Pointing at it opens it too.
  await page.getByRole('banner').hover();
  await expectAccessible(page);
  await toggle.click();
  await expect(page.getByRole('button', { name: 'Compact the side panel' })).toBeVisible();
});

test('on a phone the top row is one bar: ☰ opens the navigation in a drawer, the avatar the account', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await login(page);
  await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();
  // One bar of about 56 px: ☰, the title and the avatar; the navigation is not on the page.
  const burger = page.getByRole('button', { name: 'Open the navigation' });
  await expect(burger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  const bar = await page.locator('[data-topbar]').boundingBox();
  expect(bar!.height).toBeLessThanOrEqual(64);
  expect(bar!.y).toBe(0);
  await expectAccessible(page);
  // The bar takes no more than the page's width.
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // ☰ opens the drawer with the whole navigation; the focus is in it and stays there.
  await burger.click();
  await expect(burger).toHaveAttribute('aria-expanded', 'true');
  const drawer = page.getByRole('dialog', { name: 'Main' });
  const nav = drawer.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Home' })).toBeFocused();
  // A section's pages are folded away until it is opened (or one of them is shown).
  await expect(nav.getByRole('list', { name: 'Projects' })).toHaveCount(0);
  const projects = nav.getByRole('button', { name: 'Show the pages of Projects' });
  await projects.click();
  await expect(nav.getByRole('button', { name: 'Hide the pages of Projects' })).toHaveAttribute(
    'aria-expanded',
    'true',
  );
  await expect(nav.getByRole('list', { name: 'Projects' })).toBeVisible();
  await expectAccessible(page);
  await nav.getByRole('link', { name: 'Home' }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  expect(await drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  // Escape closes it and gives the focus back to ☰.
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(burger).toBeFocused();
  await expect(burger).toHaveAttribute('aria-expanded', 'false');

  // Following a link goes there and closes the drawer.
  await burger.click();
  await nav.getByRole('link', { name: 'Household Survey 2026' }).click();
  await expect(drawer).toBeHidden();
  await expect(page.getByRole('tablist', { name: 'Project sections' })).toBeVisible();
  // The breadcrumb is "‹ Projects" and the project's name.
  await expect(
    page
      .getByRole('navigation', { name: 'Breadcrumb' })
      .getByRole('link', { name: 'Back to Projects' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Household Survey 2026');
  await shot(page, 'phone-top-bar', { fullPage: false });

  // The avatar opens the account menu, with sign out at its foot.
  await page.getByRole('button', { name: /^Account:/ }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeHidden();
});

test('the account menu: opens, is accessible, closes with Escape and returns the focus', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();
  const badge = page.getByRole('button', { name: /^Account:/ });
  await expect(badge).toHaveAttribute('aria-expanded', 'false');
  await openAccount(page);
  await expect(badge).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('combobox', { name: 'Organisation' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('combobox', { name: 'Language' }).focus();
  await page.keyboard.press('Escape');
  await expect(badge).toHaveAttribute('aria-expanded', 'false');
  await expect(badge).toBeFocused();
});

test('the outline drawer of the designer: pinned, as a rail, over the editor; names and keys', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openProject(page);
  await page.getByRole('tab', { name: 'Questionnaires', exact: true }).click();
  await page.getByRole('link', { name: 'Household questionnaire' }).click();
  await expect(page.getByRole('tree', { name: 'Outline' })).toBeVisible();
  const outline = page.getByRole('complementary', { name: 'Outline' });
  await expect(outline).toBeVisible();
  await expectAccessible(page);
  // Unpinned: a rail whose button says whether the pane is open and what it controls.
  await page.getByRole('button', { name: 'Unpin: Outline' }).click();
  const rail = page.getByRole('button', { name: 'Outline', exact: true });
  await expect(rail).toHaveAttribute('aria-expanded', 'false');
  await expectAccessible(page);
  await page.keyboard.press('Alt+o');
  await expect(page.getByRole('tree', { name: 'Outline' })).toBeVisible();
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('tree', { name: 'Outline' })).toBeHidden();
  await expect(rail).toBeFocused();
});

test('the callbacks drawer of the calls screen: a floating button, over the content, pinned', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 900 });
  await openProject(page, INTERVIEWER);
  await page.getByRole('tab', { name: 'Calls' }).click();
  const drawer = page.getByRole('complementary', { name: 'My callbacks' });
  await expect(drawer).toBeVisible();
  // Folded by default: a floating button that says whether the pane is open.
  const button = drawer.getByRole('button', { name: /^Callbacks \(\d+\)$/ });
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expectAccessible(page);
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
  await overlaysSettled(page, 0);
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  await expect(button).toBeFocused();
  // Kept open: a column beside the content; unpinned, the floating button again.
  await button.click();
  await page.getByRole('button', { name: 'Keep open: My callbacks' }).click();
  await expect(page.getByRole('button', { name: 'Unpin: My callbacks' })).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('button', { name: 'Unpin: My callbacks' }).click();
  await expect(drawer.getByRole('button', { name: /^Callbacks \(\d+\)$/ })).toBeVisible();
});
