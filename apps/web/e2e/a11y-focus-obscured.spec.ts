import { expect, test, type Locator, type Page } from './fixtures.js';
import { login, pickOrganisation } from './helpers.js';

/**
 * WCAG 2.2, 2.4.11 Focus Not Obscured: on a phone of 320 px a dialog takes the whole screen
 * with its title held at the top and its actions at the bottom, and the body scrolls between
 * them. Moving through a long dialog with the keyboard, each field that gets the focus is
 * scrolled clear of both bars (the dialog keeps scroll padding as tall as they are, C43).
 */

/** Where the focused element is against the dialog's sticky bars; null when it is in one. */
async function focusPlace(dialog: Locator) {
  return dialog.evaluate((d) => {
    const el = document.activeElement;
    if (!el || !d.contains(el)) return { inside: false } as const;
    // The dialog itself takes the focus on its way round; it is no field to keep in view.
    if (el === d) return null;
    const head = d.querySelector(':scope > [data-dialog-head]');
    const foot = d.querySelector(':scope > [data-sticky-footer]');
    if (head?.contains(el) || foot?.contains(el)) return null;
    const r = el.getBoundingClientRect();
    return {
      inside: true,
      name: `${el.tagName} ${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? ''}`,
      top: r.top,
      bottom: r.bottom,
      headBottom: head?.getBoundingClientRect().bottom ?? 0,
      footTop: foot?.getBoundingClientRect().top ?? Infinity,
    } as const;
  });
}

/** Tabs through the dialog (`back`: with Shift) and checks each focused field is in clear view. */
async function tabThrough(page: Page, dialog: Locator, back: boolean) {
  let checked = 0;
  for (let i = 0; i < 60; i++) {
    await page.keyboard.press(back ? 'Shift+Tab' : 'Tab');
    // The browser scrolls the field into view on focus (smoothly, in some): let it settle.
    await page.waitForTimeout(50);
    const at = await focusPlace(dialog);
    if (!at) continue;
    // Past the dialog's last field the browser may take the focus to its own controls.
    if (!at.inside) return checked;
    expect.soft(at.top, `${at.name}: under the heading`).toBeGreaterThanOrEqual(at.headBottom - 1);
    expect.soft(at.bottom, `${at.name}: under the actions`).toBeLessThanOrEqual(at.footTop + 1);
    checked++;
  }
  return checked;
}

test('at 320 px, the field with the focus is never under a long dialog’s title or actions', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await login(page);
  await pickOrganisation(page, 'Demo Research');
  await page
    .getByRole('navigation', { name: 'Main' })
    .getByRole('link', { name: 'Projects', exact: true })
    .click();
  await page.getByRole('main').getByRole('link', { name: 'Household Survey 2026' }).click();
  await page.getByRole('tab', { name: 'Cases', exact: true }).click();
  await page.getByRole('button', { name: 'More tools of the case list' }).click();
  await page.getByRole('menuitem', { name: 'Share out the free cases…' }).click();
  const share = page.getByRole('dialog', { name: 'Share out at random' });
  await expect(share).toBeVisible();
  // A phone of 320 px (the dialog stays open, and takes the whole screen).
  await page.setViewportSize({ width: 320, height: 568 });
  await page.waitForTimeout(200);
  // Made long: every person with a weight to write, and the other roles unfolded.
  await share.getByRole('combobox', { name: 'Method' }).selectOption({ label: 'By capacity' });
  await share.getByRole('checkbox', { name: 'Write the weights by hand' }).check();
  await share.getByText(/Other roles \(\d+ people\)/).click();
  const sizes = await share.evaluate((d) => ({ scroll: d.scrollHeight, view: d.clientHeight }));
  expect(sizes.scroll, 'the dialog scrolls').toBeGreaterThan(sizes.view * 1.5);
  // The bars are held at the top and the bottom.
  await expect(share.locator(':scope > [data-dialog-head]')).toHaveCSS('position', 'sticky');
  await expect(share.locator(':scope > [data-sticky-footer]')).toHaveCSS('position', 'sticky');

  // From the top down, then from the bottom up (the footer's buttons back into the body).
  await share.evaluate((d) => (d.scrollTop = 0));
  await share.getByRole('combobox', { name: 'Method' }).focus();
  expect(await tabThrough(page, share, false)).toBeGreaterThan(5);
  await share.getByRole('button', { name: 'Cancel' }).focus();
  expect(await tabThrough(page, share, true)).toBeGreaterThan(5);

  await share.getByRole('button', { name: 'Cancel' }).click();
  await expect(share).toBeHidden();
});
