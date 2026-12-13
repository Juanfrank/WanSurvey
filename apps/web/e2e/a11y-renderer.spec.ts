import { expect, test, type Page } from './fixtures.js';
import { expectAccessible, login, previewSetup, shot } from './helpers.js';

/**
 * Every question type, as respondents see it, passes axe (contrast included) before and after
 * it is answered and with its error shown, and reflows at 320 px without sideways scrolling.
 */
async function openAllTypes(page: Page, mode: 'CAWI' | 'CAPI') {
  await login(page);
  await page.getByRole('link', { name: 'Open the preview' }).click();
  await expect(page.getByRole('heading', { name: 'Questionnaire preview' })).toBeVisible();
  // The sample picker is in the folded "Questionnaire: …" line (on a phone, inside the folded
  // test set-up).
  await previewSetup(page);
  await page.getByTestId('preview-source').locator('summary').first().click();
  await page
    .locator('select', { has: page.locator('option[value="all-types"]') })
    .selectOption('all-types');
  await page.getByTestId('mode').selectOption(mode);
  await expect(page.locator('[data-qkey]').first()).toBeVisible();
}

/** Answers what the page shows: first option, a mid scale point, a moved rank, some text. */
async function answerPage(page: Page) {
  for (const q of await page.locator('[data-qkey]').all()) {
    const radios = q.locator('input[type=radio]');
    const groups = new Set<string>();
    for (const r of await radios.all()) {
      const name = (await r.getAttribute('name')) ?? '';
      if (groups.has(name)) continue;
      groups.add(name);
      // A second click on the chosen option clears it: leave answered groups alone.
      if (await q.locator(`input[type=radio][name="${name}"]:checked`).count()) continue;
      await r.check({ force: true });
    }
    // The first option of a multiple choice (not a warning's confirmation box).
    const box = q.locator('[data-qbody] input[type=checkbox]').first();
    if ((await box.count()) && !(await box.isChecked())) await box.click();
    const down = q.locator('[data-move="down"]').first();
    if (await down.count()) {
      await down.click();
      await expect(q.getByTestId('rank-announce')).not.toBeEmpty();
    }
    // A searchable dropdown: open it and take the first option.
    for (const combo of await q.getByRole('combobox').all()) {
      await combo.focus();
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press('Enter');
    }
    for (const input of await q
      .locator(
        'input:not([type=radio]):not([type=checkbox]):not([type=range]):not([type=search]):not([role=combobox]), textarea',
      )
      .all()) {
      if (!(await input.isEditable()) || (await input.inputValue())) continue;
      const type = await input.getAttribute('type');
      const mode = await input.getAttribute('inputmode');
      await input.fill(
        type === 'date'
          ? '2026-01-15'
          : type === 'time'
            ? '10:30'
            : type === 'datetime-local'
              ? '2026-01-15T10:30'
              : type === 'email'
                ? 'ana@example.org'
                : mode === 'numeric' || mode === 'decimal' || type === 'tel'
                  ? '3'
                  : 'Texto',
      );
    }
  }
}

for (const width of [1280, 320]) {
  test(`every question type is accessible as a respondent sees it (${width} px)`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    await openAllTypes(page, 'CAWI');
    const next = page.getByRole('button', { name: /Siguiente/ });
    for (let n = 0; n < 40 && (await next.count()); n++) {
      await expectAccessible(page);
      if (width === 320)
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
          320,
        );
      // Moving on without answering shows the errors: still accessible, fields marked invalid.
      const before = await page.locator('[data-qkey]').first().getAttribute('data-qkey');
      await next.click();
      const after = await page.locator('[data-qkey]').first().getAttribute('data-qkey');
      if (after === before && (await page.locator('[data-rule]').count())) {
        await expectAccessible(page);
        await answerPage(page);
        await expectAccessible(page);
        await next.click();
      }
    }
  });
}

test('an interviewer’s screen of every question type is accessible', async ({ page }) => {
  test.setTimeout(120_000);
  await openAllTypes(page, 'CAPI');
  const next = page.getByRole('button', { name: /Next|Siguiente/ });
  for (let n = 0; n < 40 && (await next.count()) && (await next.isEnabled()); n++) {
    await answerPage(page);
    await expectAccessible(page);
    await next.click();
  }
});

/**
 * The points of the 0–10 scale of the all-types sample, as the respondent's page lays them out,
 * and the width of the question they follow (in rem).
 */
async function npsPoints(page: Page) {
  const next = page.getByRole('button', { name: /Siguiente/ });
  const nps = page.locator('[data-qkey="Q_NPS"]');
  for (let n = 0; n < 40 && !(await nps.count()); n++) {
    await answerPage(page);
    await next.click();
  }
  await expect(nps).toBeVisible();
  return nps.locator('[data-scale]').evaluate((grid) => ({
    rem:
      grid.parentElement!.clientWidth /
      parseFloat(getComputedStyle(document.documentElement).fontSize),
    points: [...grid.querySelectorAll('label')].map((l) => {
      const r = l.getBoundingClientRect();
      return { top: Math.round(r.top), width: r.width, height: r.height };
    }),
  }));
}

for (const width of [320, 390, 1280])
  test(`a 0–10 scale keeps 44 px points at ${width} px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    await openAllTypes(page, 'CAWI');
    const { rem, points } = await npsPoints(page);
    expect(points).toHaveLength(11);
    // Every point is a target of at least 44 × 44 px (WCAG 2.5.5, as the rest of the page).
    expect(points.filter((p) => p.width < 44 || p.height < 44)).toEqual([]);
    // One row where 11 fit (34rem), two rows of 6 where 6 fit (18.375rem), else one under another.
    const rows = rem >= 34 ? 1 : rem >= 18.375 ? 2 : 11;
    expect(new Set(points.map((p) => p.top)).size).toBe(rows);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await expectAccessible(page);
  });

/**
 * On a phone, where each answer leads ("→ next question") goes under an option's label when it
 * does not fit beside it: the label keeps the width and does not fold letter by letter.
 */
for (const width of [320, 390])
  test(`an interviewer’s options keep their labels whole beside their routes at ${width} px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    await page.getByRole('link', { name: 'Open the preview' }).click();
    // The household sample, as the CATI interviewer sees it: A4_MARITAL branches.
    const current = page.locator('[data-qkey]').first();
    const intro = page.locator('[data-qkey="A0_CONSENT_TEXT"]');
    await intro.focus();
    await page.keyboard.press('Enter');
    for (const v of ['1', '40', '2']) {
      await page.keyboard.type(v);
      await page.keyboard.press('Control+Enter');
    }
    await expect(current).toHaveAttribute('data-qkey', 'A4_MARITAL');
    const rows = current.locator('[data-option-text]');
    await expect(rows).toHaveCount(3);
    for (const row of await rows.all()) {
      const box = await row.evaluate((el) => {
        const label = el.firstElementChild!.getBoundingClientRect();
        const route = el.lastElementChild!.getBoundingClientRect();
        const line = parseFloat(getComputedStyle(el.firstElementChild!).lineHeight);
        return {
          lines: Math.round(label.height / line),
          overlap: label.right > route.left && label.bottom > route.top,
        };
      });
      expect(box).toEqual({ lines: 1, overlap: false });
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
    await shot(page, `interview-routes-${width}`, { fullPage: false });
  });
