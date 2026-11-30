import { expect, test, type Locator, type Page } from './fixtures.js';
import { totp } from '../../api/dist/common/crypto.js';
import { connectDb } from './db.js';
import { login, openFilters, closeFilters, pickOrganisation } from './helpers.js';

/**
 * No page scrolls sideways on a phone (390 × 844) or a tablet (820 × 1180): the main screens,
 * each with the demo person who uses it, in the Spanish interface (the default, and the longer
 * text). Two checks:
 *
 * - `document.scrollingElement.scrollWidth <= innerWidth + 1`;
 * - no element sticks out of the window to the right, unless a box of its own that scrolls or
 *   clips holds it (a table inside its scrolling card is fine). `html` and `body` clip sideways
 *   as a safety net (styles.css), so the first check alone would not see what they hide.
 *
 * Every screen and width is checked (soft assertions); a failure names the element that sticks
 * out furthest and the innermost ones that stick out (usually the cause).
 */

const PM = 'project.manager@demo.wansurvey.test';
const SUPERVISOR = 'supervisor@demo.wansurvey.test';
const INTERVIEWER = 'interviewer@demo.wansurvey.test';
const ADMIN = 'admin@demo.wansurvey.test';
const PROJECT = 'Household Survey 2026';

const WIDTHS = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
];

// Touch screens: `pointer: coarse` and `hover: none`, as on the phones and tablets measured.
test.use({ hasTouch: true });

let projectId = '';
let questionnaireId = '';

test.beforeAll(async () => {
  const db = connectDb();
  try {
    const [q] = await db.all(
      `select q.id, q.project_id from questionnaires q
       join projects p on p.id = q.project_id
       where q.name = 'Household questionnaire' and p.name = ?`,
      [PROJECT],
    );
    projectId = q!.project_id as string;
    questionnaireId = q!.id as string;
  } finally {
    await db.end();
  }
});

interface Screen {
  name: string;
  path: () => string;
  /** What shows once the screen has loaded (besides the page's main heading). */
  ready?: (page: Page) => Locator;
  /** The screen's own touch targets to measure (R8), at each width. */
  touch?: (page: Page) => Promise<unknown>;
  /** Where small text actions are known and left to another change (a CSS selector). */
  knownSmall?: string;
}

/**
 * Each of these that shows is at least 44 × 44 px (`wide`) or 44 px tall. Returns how many
 * showed, for a screen that expects some at a width.
 */
async function expectTouch(targets: Locator, what: string, wide = false) {
  let shown = 0;
  for (const target of await targets.all()) {
    if (!(await target.isVisible())) continue;
    shown++;
    const box = (await target.boundingBox())!;
    expect.soft(box.height, `${what}: alto`).toBeGreaterThanOrEqual(43.5);
    if (wide) expect.soft(box.width, `${what}: ancho`).toBeGreaterThanOrEqual(43.5);
  }
  return shown;
}

/** What sticks out of the window sideways, measured in the page. */
interface Overflow {
  scrollWidth: number;
  innerWidth: number;
  /** The element that sticks out furthest, with how far. */
  widest: string | null;
  /** The innermost elements that stick out (no descendant of theirs does): the likely cause. */
  innermost: string[];
  count: number;
  /** When the page is wider but no element counts: what reaches furthest, held or not. */
  furthest: string | null;
}

function measure(): Overflow {
  const W = document.documentElement.clientWidth;
  const describe = (el: Element) => {
    const r = el.getBoundingClientRect();
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const testid = el.getAttribute('data-testid');
    if (testid) s += `[data-testid="${testid}"]`;
    const cls = (el.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean);
    if (cls.length) s += `.${cls.slice(0, 8).join('.')}${cls.length > 8 ? '…' : ''}`;
    // Where it is: the nearest ancestors that have an id or a test id.
    const at: string[] = [];
    for (let a = el.parentElement; a && a !== document.body && at.length < 2; a = a.parentElement) {
      const id = a.getAttribute('data-testid') ?? a.id;
      if (id) at.push(id);
    }
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
    return (
      `${s} — ${Math.round(r.width)} px de ancho, llega a ${Math.round(r.right)} px` +
      (text ? ` «${text}»` : '') +
      (at.length ? ` (dentro de ${at.join(' < ')})` : '')
    );
  };
  // Held by a box of its own that scrolls or clips: one in its chain of containing blocks
  // (an absolute popover escapes an `overflow-hidden` box that is not positioned).
  const clippedByAncestor = (el: Element) => {
    const own = getComputedStyle(el).position;
    if (own === 'fixed') return false;
    let needBlock = own === 'absolute';
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (needBlock) {
        if (s.position === 'static') continue;
        needBlock = false;
      }
      if (s.overflowX !== 'visible') return true;
      if (s.position === 'fixed') return false;
      if (s.position === 'absolute') needBlock = true;
    }
    return false;
  };
  const fixedOffscreen = (el: Element) => {
    // A fixed box (a closed drawer moved off the window) does not widen the page while it is
    // wholly outside it; one that shows and is cut off does count.
    for (let a: Element | null = el; a && a !== document.body; a = a.parentElement)
      if (getComputedStyle(a).position === 'fixed') return a.getBoundingClientRect().left >= W - 1;
    return false;
  };
  const out: Element[] = [];
  // What widens the page without showing (a 1 px box for screen readers that escapes its
  // scrolling card), and failing that whatever reaches furthest, held or not.
  let furthest: Element | null = null;
  let furthestFree: Element | null = null;
  const further = (a: Element | null, b: Element) =>
    !a || b.getBoundingClientRect().right > a.getBoundingClientRect().right;
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.right <= W + 1) continue;
    if (further(furthest, el)) furthest = el;
    if (clippedByAncestor(el) || fixedOffscreen(el)) continue;
    if (further(furthestFree, el)) furthestFree = el;
    // Nothing drawn (display: none, or a 1 px box for screen readers).
    if (r.width <= 1 || r.height <= 1) continue;
    out.push(el);
  }
  furthest = furthestFree ?? furthest;
  const set = new Set(out);
  const innermost = out
    .filter((el) => !out.some((o) => o !== el && el.contains(o)))
    .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)
    .slice(0, 3);
  const widest = out
    .filter((el) => {
      for (let a = el.parentElement; a; a = a.parentElement) if (set.has(a)) return false;
      return true;
    })
    .sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right)[0];
  return {
    scrollWidth: document.scrollingElement!.scrollWidth,
    innerWidth: window.innerWidth,
    widest: widest ? describe(widest) : null,
    innermost: innermost.map(describe),
    count: out.length,
    furthest: furthest ? describe(furthest) : null,
  };
}

/**
 * The underlined actions that stand on their own (not in a sentence) and are under 44 px tall
 * on this touch screen (R8): a text button or link («Quitar los filtros», «Abrir usuarios», a
 * footer's links) that forgot `touch-link`. One in a sentence keeps the line's height: its
 * block has other words beside it. A table's cells and cards are left to the table (DataTable).
 */
function smallTextActions(known: string | null): string[] {
  const words = /[\p{L}\p{N}]/u;
  const actions = 'a[href], button, summary, [role="button"]';
  const out: string[] = [];
  for (const el of document.body.querySelectorAll<HTMLElement>(actions)) {
    const cls = el.getAttribute('class') ?? '';
    // A text action: underlined (always or on hover), or a bare link with no style at all.
    if (!/(^|\s|:)underline(\s|$)/.test(cls) && !(el.tagName === 'A' && !cls)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    if (el.closest('td, th, [data-view="cards"], [aria-hidden="true"], .sr-only, [inert]'))
      continue;
    if (known && el.closest(known)) continue;
    if (getComputedStyle(el).visibility === 'hidden') continue;
    // In a sentence: words on the same lines, i.e. text whose nearest box that is not inline
    // (not inside an action of its own) is the action's. A flex or grid item is a box.
    const boxOf = (from: Element | null) => {
      let b = from;
      while (b && b.parentElement) {
        const d = getComputedStyle(b).display;
        const parentD = getComputedStyle(b.parentElement).display;
        if (!d.startsWith('inline') || /flex|grid/.test(parentD)) break;
        b = b.parentElement;
      }
      return b;
    };
    const box = boxOf(el.parentElement);
    if (box) {
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
      let sentence = false;
      for (let n = walker.nextNode(); n && !sentence; n = walker.nextNode()) {
        const parent = n.parentElement!;
        if (el.contains(n) || parent.closest(actions) !== null) continue;
        if (parent.closest('.sr-only, [aria-hidden="true"]')) continue;
        if (boxOf(parent) !== box) continue;
        if (words.test(n.textContent ?? '')) sentence = true;
      }
      if (sentence) continue;
    }
    if (r.height >= 43.5) continue;
    const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 50);
    out.push(`${el.tagName.toLowerCase()} «${text}» — ${Math.round(r.height)} px de alto`);
  }
  return out;
}

/** Opens each screen at each width and checks that nothing sticks out sideways. */
async function checkScreens(page: Page, screens: Screen[]) {
  // The Spanish interface from here on (sign-in and set-up ran in English, as the helpers do).
  await page.evaluate(() => localStorage.setItem('ws.lang', 'es'));
  for (const size of WIDTHS)
    for (const screen of screens) {
      await page.setViewportSize(size);
      await page.goto(screen.path());
      await expect(page.locator('html')).toHaveAttribute('lang', 'es');
      // A screen that does not finish loading is reported, and measured all the same.
      await expect
        .soft(page.getByRole('heading', { level: 1 }).first(), `${screen.name}: título`)
        .toBeVisible();
      if (screen.ready)
        await expect.soft(screen.ready(page).first(), `${screen.name}: cargada`).toBeVisible();
      // Lists and figures that load after the page (some screens poll, so not "idle" forever).
      await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => undefined);
      // Tab rows and tables measure themselves after a frame or two.
      await page.waitForTimeout(400);
      const m = await page.evaluate(measure);
      const problems: string[] = [];
      if (m.scrollWidth > m.innerWidth + 1) {
        problems.push(`La página mide ${m.scrollWidth} px en una ventana de ${m.innerWidth} px.`);
        if (!m.widest && m.furthest) problems.push(`El que llega más lejos: ${m.furthest}`);
      }
      if (m.widest) {
        problems.push(`${m.count} elementos se salen por la derecha. El que más: ${m.widest}`);
        for (const x of m.innermost) problems.push(`Origen probable: ${x}`);
      }
      expect.soft(problems, `${screen.name} a ${size.width} px`).toEqual([]);
      expect
        .soft(
          await page.evaluate(smallTextActions, screen.knownSmall ?? null),
          `${screen.name} a ${size.width} px: táctil`,
        )
        .toEqual([]);
      await screen.touch?.(page);
    }
}

const project = (tab: string) => () => `/projects/${projectId}?tab=${tab}`;
const projectTabs = (page: Page) => page.getByRole('tablist', { name: 'Secciones del proyecto' });

test('the manager’s screens do not scroll sideways on a phone or a tablet', async ({ page }) => {
  test.setTimeout(240_000);
  await login(page, PM);
  await pickOrganisation(page, 'Demo Research');
  await checkScreens(page, [
    { name: 'Inicio', path: () => '/' },
    {
      name: 'Proyectos',
      path: () => '/projects',
      // The project's name in the list (designer/ProjectPages.tsx): its own change.
      knownSmall: '[data-testid="projects"]',
    },
    { name: 'Privacidad', path: () => '/privacy' },
    { name: 'Acerca de', path: () => '/about' },
    {
      name: 'Resumen del proyecto',
      path: project('overview'),
      ready: projectTabs,
      // The retention notice's link, set in its sentence but the notice's one action.
      touch: (p) =>
        expectTouch(p.getByTestId('retention-notice').getByRole('link'), 'Conservación'),
    },
    {
      name: 'Casos',
      path: project('cases'),
      ready: (p) => p.getByRole('tablist', { name: 'Secciones de casos' }),
      // Two filters on: «Quitar los filtros» after their chips.
      touch: async (p) => {
        await p.locator('[data-kpi="assigned"] button').click();
        await openFilters(p);
        await p.getByRole('combobox', { name: /^Asignado a/ }).selectOption({ index: 1 });
        await closeFilters(p);
        const clear = p.getByRole('button', { name: 'Quitar los filtros' });
        await expect.soft(clear).toBeVisible();
        await expectTouch(clear, 'Quitar los filtros');
      },
    },
    {
      name: 'Selector muestral',
      path: project('sampling'),
      ready: (p) => p.getByTestId('sampling'),
    },
    { name: 'Resultados', path: project('results'), ready: projectTabs },
    { name: 'Resumen de resultados', path: () => `/projects/${projectId}/summary` },
    {
      name: 'Exportar',
      path: project('exports'),
      ready: projectTabs,
      // The download says what it gets, at a button's size (no 11 px capitals).
      touch: async (p) => {
        for (const link of await p.getByRole('link', { name: /^Descargar / }).all()) {
          if (!(await link.isVisible())) continue;
          const size = await link.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
          expect.soft(size, 'Descargar: tamaño de letra').toBeGreaterThanOrEqual(14);
        }
      },
    },
    { name: 'Ajustes del proyecto', path: project('settings'), ready: projectTabs },
    {
      name: 'Diseñador',
      path: () => `/projects/${projectId}/questionnaires/${questionnaireId}`,
      ready: (p) => p.getByTestId('designer-tabs-row'),
      // Undo and redo (a glyph in a hidden span) as wide as tall; the link to the distribution.
      // On a tablet they are in the breadcrumb's row; on a phone in «⋯».
      touch: async (p) => {
        const undo = await expectTouch(
          p.getByRole('button', { name: /^(Deshacer|Rehacer)$/ }),
          'Deshacer',
          true,
        );
        if (p.viewportSize()!.width >= 768) expect.soft(undo, 'Deshacer y Rehacer').toBe(2);
        await expectTouch(p.getByRole('link', { name: 'Distribución →' }), 'Distribución');
      },
    },
    {
      name: 'Vista previa',
      path: () => '/preview',
      ready: (p) => p.locator('[data-qkey]'),
    },
  ]);
});

test('the supervisor’s screens do not scroll sideways on a phone or a tablet', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page, SUPERVISOR);
  await pickOrganisation(page, 'Demo Research');
  await checkScreens(page, [
    { name: 'Supervisión', path: project('review'), ready: projectTabs },
    {
      name: 'Métricas',
      path: project('metrics'),
      ready: (p) => p.getByRole('tablist', { name: 'Secciones de supervisión' }),
    },
  ]);
});

test('the interviewer’s screens do not scroll sideways on a phone or a tablet', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await login(page, INTERVIEWER);
  await pickOrganisation(page, 'Demo Research');
  // An interview of their own to look at: started from the work list, on the desktop.
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(project('cases')());
  await page.getByRole('tab', { name: 'My cases' }).click();
  await openFilters(page);
  await page.getByRole('combobox', { name: /^Status/ }).selectOption('assigned');
  await closeFilters(page);
  const row = page.getByTestId('cases-table').locator('tbody tr').first();
  await expect(row).toContainText('Assigned');
  const caseId = (await row.getAttribute('data-case'))!;
  await row.getByRole('button', { name: `Start case ${caseId}` }).click();
  const start = page.getByRole('dialog', { name: `Start an interview on case ${caseId}` });
  const mode = start.getByLabel('Mode');
  if (await mode.count()) await mode.selectOption('CAPI');
  await start.getByRole('button', { name: 'Start interview' }).click();
  await expect(page.getByRole('heading', { name: new RegExp(`Case ${caseId}`) })).toBeVisible();
  const interview = new URL(page.url()).pathname;

  await checkScreens(page, [
    {
      name: 'Mis casos',
      path: project('cases'),
      ready: projectTabs,
      // The whole strip of figures, the ones that only count too.
      touch: (p) => expectTouch(p.locator('[data-kpi] > *'), 'Cifras de Mis casos'),
    },
    { name: 'Mi dispositivo', path: () => `/projects/${projectId}/device` },
    {
      name: 'Entrevista',
      path: () => interview,
      ready: (p) => p.locator('[data-qkey]'),
    },
  ]);
});

test('the administration does not scroll sideways on a phone or a tablet', async ({ page }) => {
  test.setTimeout(120_000);
  // The administrator enrols a second factor on sign-in (as in the team and org-look tests).
  const db = connectDb();
  try {
    await db.run(
      'UPDATE users SET totp_enabled = 0, totp_secret_enc = NULL, totp_last_step = NULL WHERE email = ?',
      [ADMIN],
    );
  } finally {
    await db.end();
  }
  await login(page, ADMIN);
  await page.waitForURL(/\/login\/2fa\/setup/);
  const secret = (await page.getByTestId('totp-secret').textContent())!.trim();
  await page.getByLabel('Code').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();
  await checkScreens(page, [
    { name: 'Inicio del administrador', path: () => '/' },
    { name: 'Administración', path: () => '/admin' },
    { name: 'Usuarios', path: () => '/admin/users' },
    { name: 'Roles', path: () => '/admin/roles' },
    { name: 'Organización', path: () => '/admin/organisation' },
    { name: 'Bitácora', path: () => '/admin/audit' },
  ]);
});
