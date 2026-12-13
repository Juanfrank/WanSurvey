import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, type CDPSession, type Locator, type Page } from '@playwright/test';

export const PASSWORD = 'demo-password-123';
export const PM = 'project.manager@demo.wansurvey.test';

/**
 * Downloads the cases ticked on My device. Chromium decides alone whether to keep a site's data
 * (`navigator.storage.persist()`, by how much the site was used), so a test cannot tell
 * beforehand whether the app will ask to download to an unprotected device: when it asks, the
 * test says yes.
 */
export async function downloadSelected(page: Page) {
  await page.getByRole('button', { name: 'Download selected' }).click();
  const ask = page.getByRole('dialog', { name: 'Download to an unprotected device?' });
  const done = page.getByTestId('device-message').filter({ hasText: /downloaded/ });
  await expect(ask.or(done)).toBeVisible();
  if (await ask.isVisible()) await ask.getByRole('button', { name: 'Download anyway' }).click();
}

export async function login(page: Page, email = PM) {
  await page.goto('/login');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

/**
 * Answers the app's in-page confirmation dialog with its main button. Call it right after the
 * click that asks; `message` is text the dialog must show. The default title and label are
 * "Please confirm" / "Confirm" in English and "Confirme" / "Confirmar" in Spanish.
 */
export async function acceptConfirm(page: Page, message?: string | RegExp) {
  const dialog = page.getByRole('dialog', { name: /^(Please confirm|Confirme)$/ });
  await expect(dialog).toBeVisible();
  if (message) await expect(dialog).toContainText(message);
  await dialog.getByRole('button', { name: /^(Confirm|Confirmar)$/ }).click();
  await expect(dialog).toHaveCount(0);
}

/** Opens the account menu (the badge at the top right) if it is closed. */
export async function openAccount(page: Page) {
  const badge = page.getByRole('button', { name: /^Account:/ });
  if ((await badge.getAttribute('aria-expanded')) !== 'true') await badge.click();
}

/** Switches to an organisation from the account menu (if not already in it) and closes the menu. */
export async function pickOrganisation(page: Page, name: string) {
  await openAccount(page);
  const org = page.getByRole('combobox', { name: 'Organisation' });
  await expect(org).toBeVisible();
  if ((await org.locator('option:checked').textContent()) !== name) {
    await org.selectOption({ label: name });
    await expect(org.locator('option:checked')).toHaveText(name);
  }
  await org.focus();
  await page.keyboard.press('Escape');
  await expect(org).toBeHidden();
}

/**
 * Opens a project's tab by its name (English or Spanish), wherever it is: in the row of tabs or
 * under "More ▾", where People, the project settings and the tabs that do not fit are kept.
 */
export async function gotoTab(page: Page, name: string) {
  const tabs = page.getByRole('tablist', { name: /^(Project sections|Secciones del proyecto)$/ });
  await expect(tabs.getByRole('tab').first()).toBeVisible();
  const tab = tabs.getByRole('tab', { name, exact: true });
  if (!(await tab.count())) {
    await page.getByRole('button', { name: /^(More sections|Más secciones)$/ }).click();
    await page
      .getByRole('menu', { name: /^(More sections|Más secciones)$/ })
      .getByRole('menuitem', { name, exact: true })
      .click();
  } else await tab.click();
  await expect(tabs.getByRole('tab', { name, exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
}

/**
 * Opens a topic of the questionnaire designer (Form, Routing, Preview… under Design; General,
 * Quotas… under Settings) by its name, wherever it is: in the row beside Design / Settings or,
 * when the row is narrow, under its "More ▾". A count after the name (Routing 2) is allowed.
 */
export async function designerTab(page: Page, name: string) {
  const tabs = page.getByRole('tablist', {
    name: /^(Design sections|Settings topics|Secciones del diseño|Temas de los ajustes)$/,
  });
  await expect(tabs.getByRole('tab').first()).toBeVisible();
  const named = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\d*$`);
  const tab = tabs.getByRole('tab', { name: named });
  if (!(await tab.count())) {
    const row = page.getByTestId('designer-tabs-row');
    await row.getByRole('button', { name: /^(More sections|Más secciones)$/ }).click();
    await page
      .getByRole('menu', { name: /^(More sections|Más secciones)$/ })
      .getByRole('menuitem', { name, exact: true })
      .click();
  } else await tab.click();
  await expect(tabs.getByRole('tab', { name: named })).toHaveAttribute('aria-selected', 'true');
}

/**
 * Opens a list's Filters panel (FilterBar: the selects and quick filters are behind the
 * "Filters" button), if it is closed. `scope`: where the list is, when the page has several.
 */
export async function openFilters(page: Page, scope?: Locator) {
  const button = (scope ?? page).getByRole('button', { name: /^(Filters|Filtros)( · \d+)?$/ });
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

/**
 * Closes the Filters panel if it is open: the button again, or "Done" when it is the sheet of a
 * narrow screen (under 900 px), whose dimmed page covers the button.
 */
export async function closeFilters(page: Page, scope?: Locator) {
  const button = (scope ?? page).getByRole('button', { name: /^(Filters|Filtros)( · \d+)?$/ });
  if ((await button.getAttribute('aria-expanded')) === 'true') {
    const panel = page.locator(`[id="${await button.getAttribute('aria-controls')}"]`);
    if ((await panel.getAttribute('data-sheet')) !== null)
      await panel.locator('[data-filters-done]').click();
    else await button.click();
  }
  await expect(button).toHaveAttribute('aria-expanded', 'false');
}

const require = createRequire(import.meta.url);

const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

/** axe-core in the real browser, including colour contrast. */
export async function expectAccessible(page: Page, include?: string) {
  // Evaluated through DevTools, which the page's Content-Security-Policy does not apply to
  // (a script tag would be refused, as it should be).
  await page.evaluate(axeSource);
  const violations = await page.evaluate(async (sel) => {
    const axe = (
      window as unknown as {
        axe: {
          run(
            ctx: unknown,
            opts: unknown,
          ): Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }>;
        };
      }
    ).axe;
    const r = await axe.run(sel ? { include: [sel] } : document, { resultTypes: ['violations'] });
    return r.violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
    );
  }, include ?? null);
  expect(violations).toEqual([]);
}

/** The element shows all of its text: not cut short with "…" (nor overflowing its box). */
export async function expectWhole(target: Locator) {
  await expect.poll(() => target.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
}

/**
 * Installed in every page when SHOT_WIDTHS is set (`fixtures.ts`), before the app's scripts: the
 * page's `matchMedia` answers the queries about the pointer (`hover`, `pointer`, `any-*`) as a
 * computer with a mouse would while `window.__desktopPointer` is set, and tells the lists already
 * made (`useMedia`) when their answer changes (the `ws:shot-pointer` event). Unset, every list
 * answers as the browser does. It is the script side of `sheetsHover`: after the touch emulation
 * of the pictures Chromium answers «no hover, no fine pointer» until the page is loaded again,
 * so a pane that opens by pointing at it (SideDrawer) no longer did.
 */
export function desktopPointerShim() {
  const w = window as unknown as { __desktopPointer?: boolean };
  const real = window.matchMedia.bind(window);
  const about = /\(\s*(any-)?(hover|pointer)\s*:/;
  const desktop = (q: string) =>
    q
      .replace(/\(\s*(any-)?hover\s*:\s*none\s*\)/g, '(max-width: 0px)')
      .replace(/\(\s*(any-)?hover\s*:\s*hover\s*\)/g, '(min-width: 0px)')
      .replace(/\(\s*(any-)?pointer\s*:\s*(coarse|none)\s*\)/g, '(max-width: 0px)')
      .replace(/\(\s*(any-)?pointer\s*:\s*fine\s*\)/g, '(min-width: 0px)');
  // A plain object on an EventTarget, no class: the function is sent to the page as its text,
  // so it may not lean on helpers the TypeScript compiler would add beside it.
  const list = (own: MediaQueryList, computer: MediaQueryList) => {
    const target = new EventTarget() as EventTarget & {
      onchange: ((ev: Event) => unknown) | null;
      matches: boolean;
      media: string;
      addListener(fn: EventListener): void;
      removeListener(fn: EventListener): void;
    };
    const value = () => (w.__desktopPointer ? computer : own).matches;
    let last = value();
    Object.defineProperty(target, 'matches', { get: value });
    target.media = own.media;
    target.onchange = null;
    target.addListener = (fn) => target.addEventListener('change', fn);
    target.removeListener = (fn) => target.removeEventListener('change', fn);
    const check = () => {
      const now = value();
      if (now === last) return;
      last = now;
      const ev = Object.assign(new Event('change'), { matches: now, media: own.media });
      target.dispatchEvent(ev);
      target.onchange?.(ev);
    };
    own.addEventListener('change', check);
    computer.addEventListener('change', check);
    window.addEventListener('ws:shot-pointer', check);
    return target as unknown as MediaQueryList;
  };
  window.matchMedia = (query: string) => {
    const own = real(query);
    return about.test(query) ? list(own, real(desktop(query))) : own;
  };
}

/**
 * The page's style sheets told how the mouse hovers, while Chromium cannot say it (below):
 * `hover` true rewrites each `(hover: none)` of a media rule as never true and each
 * `(hover: hover)` as always true, so the page looks as on a computer; `false` puts the rules
 * back as they were written. The rewrite lasts until the page is loaded again.
 */
/**
 * Gives a test the browser's own answers about the pointer again (no computer stand-in left by
 * the pictures at other widths): for a test that turns on a touch screen itself.
 */
export async function realPointer(page: Page) {
  await sheetsHover(page, false);
}

async function sheetsHover(page: Page, hover: boolean) {
  await page.evaluate((on) => {
    const w = window as unknown as {
      __shotHover?: [CSSMediaRule, string][];
      __desktopPointer?: boolean;
    };
    // The scripts' side (desktopPointerShim), then the style sheets'.
    w.__desktopPointer = on;
    window.dispatchEvent(new Event('ws:shot-pointer'));
    for (const [rule, text] of w.__shotHover ?? []) rule.media.mediaText = text;
    w.__shotHover = undefined;
    if (!on) return;
    const changed: [CSSMediaRule, string][] = [];
    const walk = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSMediaRule) {
          const text = rule.media.mediaText;
          const next = text
            .replace(/\(\s*(any-)?hover\s*:\s*none\s*\)/g, '(max-width: 0px)')
            .replace(/\(\s*(any-)?hover\s*:\s*hover\s*\)/g, '(min-width: 0px)');
          if (next !== text) {
            changed.push([rule, text]);
            rule.media.mediaText = next;
          }
        }
        if ('cssRules' in rule) walk((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules);
      } catch {
        // A sheet of another origin: not readable, and none of the app's.
      }
    }
    w.__shotHover = changed;
  }, hover);
}

const sessions = new WeakMap<Page, Promise<CDPSession>>();

/**
 * The page's DevTools session for the pictures, one for the page's life and never detached:
 * detaching a session makes Chromium drop the network conditions Playwright set on the page,
 * so a test `context.setOffline(true)` was back online after its first picture at other widths
 * (the interview submitted offline then hung trying to send).
 */
function devtools(page: Page) {
  let s = sessions.get(page);
  if (!s) {
    s = page.context().newCDPSession(page);
    sessions.set(page, s);
  }
  return s;
}

/**
 * A touch screen for the pictures at other widths: Chromium's touch emulation (DevTools), which
 * makes `(pointer: coarse)` and `(hover: none)` true, so the pictures show what a phone or a
 * tablet does (44 px targets, no keyboard hints: R8).
 *
 * `on()` turns it on, again after each change of the window's size: Playwright's own emulation
 * of a desktop (no touch) is applied again with the size, and with a full-page screenshot
 * (Chromium's capture beyond the window), so the full page is taken as a window that tall.
 *
 * `off()` turns it off. The pointer is then no longer coarse, but Chromium cannot give back the
 * hover of Playwright's headless mouse (it comes from `--blink-settings`, read when a page
 * loads): `(hover: none)` stays true on this page until it is loaded again. So that the rest of
 * the test sees a computer's page (keyboard hints shown, the names that include them, hover
 * styles), `off` rewrites the hover rules of the page's style sheets and has its scripts'
 * `matchMedia` answer as a computer (`sheetsHover`, `desktopPointerShim`); the next picture
 * puts them back first.
 */
async function touchScreen(page: Page) {
  await sheetsHover(page, false);
  const cdp = await devtools(page);
  const media = () =>
    page.evaluate(() => [
      matchMedia('(pointer: coarse)').matches,
      matchMedia('(hover: none)').matches,
    ]);
  return {
    async on() {
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
      await cdp.send('Emulation.setEmitTouchEventsForMouse', {
        enabled: true,
        configuration: 'mobile',
      });
      await expect
        .poll(media, { message: 'touch emulation for the pictures' })
        .toEqual([true, true]);
    },
    async off() {
      await cdp.send('Emulation.setEmitTouchEventsForMouse', { enabled: false });
      await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });
      await expect
        .poll(() => page.evaluate(() => matchMedia('(pointer: coarse)').matches))
        .toBe(false);
      if (await page.evaluate(() => !matchMedia('(hover: hover) and (pointer: fine)').matches))
        await sheetsHover(page, true);
    },
  };
}

/** The tallest window a full-page picture is taken with (Chromium draws no taller). */
const TALLEST = 16_000;

/**
 * SHOT_WIDTHS (e.g. "390,820"): the same screen also at those widths, in `<width>/<name>.png`
 * under SCREENSHOTS, for checking the responsive layout, as on a touch screen (`touchScreen`);
 * the page goes back to its own size and pointer afterwards. A screen already taken narrower
 * than 1000 px (a phone test) is left as it is.
 *
 * A full page is taken with a window as tall as the page (Playwright's full-page capture would
 * drop the touch emulation), unless a modal dialog is open: then the window's own height, as a
 * person sees it (a phone's dialog fills the screen; a taller window would stretch it).
 */
async function atOtherWidths(page: Page, name: string, fullPage: boolean) {
  const widths = (process.env.SHOT_WIDTHS ?? '')
    .split(',')
    .map((w) => Number(w.trim()))
    .filter((w) => w > 0);
  const own = page.viewportSize();
  if (!widths.length || !own || own.width < 1000) return;
  const touch = await touchScreen(page);
  try {
    for (const width of widths) {
      const height = width < 600 ? 844 : 1180;
      await page.setViewportSize({ width, height });
      await touch.on();
      await page.waitForTimeout(300);
      const tall = fullPage
        ? await page.evaluate(() =>
            [...document.querySelectorAll('dialog[open]:modal, [aria-modal="true"]')].some((d) =>
              d.checkVisibility(),
            )
              ? 0
              : document.scrollingElement!.scrollHeight,
          )
        : 0;
      if (tall > height) {
        await page.setViewportSize({ width, height: Math.min(tall, TALLEST) });
        await touch.on();
        await page.waitForTimeout(300);
      }
      await page.screenshot({
        path: `${process.env.SCREENSHOTS}/${width}/${name}.png`,
        animations: 'disabled',
      });
    }
  } finally {
    try {
      await touch.off();
    } finally {
      await page.setViewportSize(own);
      await page.waitForTimeout(300);
    }
  }
}

/**
 * No tab of the page is cut (R4): each one shown is whole, inside the visible part of its list
 * (`scrollWidth <= clientWidth`, and its box within the list's). Returns the visible tabs' names.
 */
export async function expectWholeTabs(page: Page) {
  const tabs = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('main [role="tab"]')]
      .filter((x) => x.getClientRects().length > 0)
      .map((x) => {
        const list = x.closest<HTMLElement>('[role="tablist"]')!;
        const r = x.getBoundingClientRect();
        const l = list.getBoundingClientRect();
        // A list's visible part is its box, but no more of it than the screen shows.
        const right = Math.min(l.right, document.documentElement.clientWidth);
        return {
          name: x.textContent?.trim() ?? '',
          whole:
            x.scrollWidth <= x.clientWidth &&
            r.left >= Math.max(l.left, 0) - 0.5 &&
            r.right <= right + 0.5,
        };
      }),
  );
  expect(tabs.filter((x) => !x.whole).map((x) => x.name)).toEqual([]);
  return tabs.map((x) => x.name);
}

/**
 * Beside a screenshot, `<name>.txt`: the words of the page as shown (its text, and its
 * `aria-label`, `title`, `placeholder` and `alt`), to look for English left in the Spanish
 * interface without reading every picture (docs/i18n.md).
 */
async function writeShownText(page: Page, name: string) {
  const text = await page.evaluate(() => {
    const attrs = ['aria-label', 'title', 'placeholder', 'alt'];
    const labels = [...document.querySelectorAll(attrs.map((a) => `[${a}]`).join(','))].flatMap(
      (e) => attrs.map((a) => e.getAttribute(a)).filter((v): v is string => !!v),
    );
    return [document.body.innerText, '--- attributes ---', ...labels].join('\n');
  });
  writeFileSync(`${process.env.SCREENSHOTS}/${name}.txt`, text);
}

/**
 * A full-page screenshot when SCREENSHOTS is set. Pictures are always of the Spanish
 * interface: the language is switched for the picture only, then put back.
 */
export async function shot(page: Page, name: string, opts: { fullPage?: boolean } = {}) {
  if (!process.env.SCREENSHOTS) return;
  const html = page.locator('html');
  const before = (await html.getAttribute('lang')) ?? 'es';
  const setLang = (lng: string) =>
    page.evaluate((l) => window.dispatchEvent(new CustomEvent('ws:lang', { detail: l })), lng);
  if (before !== 'es') {
    await setLang('es');
    await expect(html).toHaveAttribute('lang', 'es');
    await page.waitForTimeout(150);
  }
  // A dialog shows over what is on screen: a full-page picture of a page scrolled under it
  // drew the fixed parts (side menu, backdrop) shifted from the rest.
  const modal = await page.evaluate(() =>
    [...document.querySelectorAll('dialog[open]:modal, [aria-modal="true"]')].some((d) =>
      d.checkVisibility(),
    ),
  );
  await page.screenshot({
    path: `${process.env.SCREENSHOTS}/${name}.png`,
    fullPage: !modal && (opts.fullPage ?? true),
    // Transitions under way are shown at their end: a progress bar caught mid-way read
    // "100 % complete" over a bar 70 % full.
    animations: 'disabled',
  });
  await writeShownText(page, name);
  await atOtherWidths(page, name, opts.fullPage ?? true);
  if (before !== 'es') {
    await setLang(before);
    await expect(html).toHaveAttribute('lang', before);
    await page.waitForTimeout(150);
  }
}

/**
 * A screenshot of something that floats at a fixed place (an open "⋯" menu): `open` opens it
 * once the interface is in Spanish, so the text switch does not move the rows from under it;
 * Escape closes it after the picture. Without SCREENSHOTS nothing is done.
 */
export async function shotOpen(
  page: Page,
  name: string,
  open: () => Promise<void>,
  opts: { fullPage?: boolean } = {},
) {
  if (!process.env.SCREENSHOTS) return;
  const html = page.locator('html');
  const before = (await html.getAttribute('lang')) ?? 'es';
  const setLang = async (lng: string) => {
    await page.evaluate(
      (l) => window.dispatchEvent(new CustomEvent('ws:lang', { detail: l })),
      lng,
    );
    await expect(html).toHaveAttribute('lang', lng);
    await page.waitForTimeout(150);
  };
  if (before !== 'es') await setLang('es');
  await open();
  await shot(page, name, opts);
  await page.keyboard.press('Escape');
  if (before !== 'es') await setLang(before);
}

/** Opens a questionnaire's action (web survey, paper forms) from the Questionnaires tab. */
export async function questionnaireAction(
  page: Page,
  action: 'Web survey' | 'Paper forms',
  name = 'Household questionnaire',
) {
  await page.getByRole('tab', { name: 'Questionnaires', exact: true }).click();
  await page.getByRole('button', { name: `Actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

/** Opens a clerk's or interviewer's paper forms: their own tab, without the questionnaires. */
export async function paperTab(page: Page) {
  await page
    .getByRole('tablist', { name: 'Project sections' })
    .getByRole('tab', { name: 'Paper forms', exact: true })
    .click();
}

/**
 * Opens the summary (Results tab), the live dashboard (the project's Overview) or the metrics
 * (in Supervision beside the review queue, or a tab of their own).
 */
export async function resultsSection(page: Page, section: 'Summary' | 'Dashboard' | 'Metrics') {
  const tabs = page.getByRole('tablist', { name: 'Project sections' });
  if (section === 'Summary') return gotoTab(page, 'Results');
  if (section === 'Dashboard') return gotoTab(page, 'Overview');
  // Supervision, when there is one, holds the metrics beside the review queue.
  await expect(tabs.getByRole('tab').first()).toBeVisible();
  const more = page.getByRole('button', { name: 'More sections' });
  let supervision = (await tabs.getByRole('tab', { name: 'Supervision', exact: true }).count()) > 0;
  if (!supervision && (await more.count())) {
    await more.click();
    supervision =
      (await page.getByRole('menuitem', { name: 'Supervision', exact: true }).count()) > 0;
    await page.keyboard.press('Escape');
  }
  if (supervision) {
    await gotoTab(page, 'Supervision');
    await page
      .getByRole('tablist', { name: 'Supervision sections' })
      .getByRole('tab', { name: 'Metrics', exact: true })
      .click();
  } else await gotoTab(page, 'Metrics');
}

/** Picks one of the selected item's actions behind "⋯" in the designer's editor header. */
export async function itemAction(page: Page, id: string, action: string | RegExp) {
  await page.getByRole('button', { name: `More actions for ${id}` }).click();
  await page
    .getByRole('menu', { name: `More actions for ${id}` })
    .getByRole('menuitem', { name: action })
    .click();
}

/**
 * Opens (or folds back) the preview's test set-up (questionnaire, mode, language…): below
 * 768 px it is folded behind "Set up the test"; wider, it is always open and this does nothing.
 */
export async function previewSetup(page: Page, open = true) {
  const fold = page.getByRole('button', { name: /^Set up the test/ });
  // The set-up is there once the questionnaire runs: the fold, or the open mode picker.
  await expect(fold.or(page.getByTestId('mode')).first()).toBeVisible();
  if (!(await fold.count())) return;
  if ((await fold.getAttribute('aria-expanded')) !== String(open)) await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', String(open));
}
