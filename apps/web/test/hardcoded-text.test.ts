/**
 * No text on screen without i18n (docs/i18n.md). Reads every component of the web app and of the
 * renderer with the TypeScript parser and fails on words that do not go through `t()`:
 *
 * - text between JSX tags (`<button>Save</button>`) and string children (`{ok ? 'Yes' : 'No'}`);
 * - text attributes (`aria-label`, `title`, `placeholder`, `alt`, `label`, …) and the text props
 *   of the app's own components (`empty`, `hint`, `caption`, …) given as a literal;
 * - `confirm()`, `alert()` and `prompt()` with a literal;
 * - a status message kept as finished text: a `useState` setter called with `t()` or
 *   `localiseError()` (it stays in the language of the moment it was made; use `useNote`);
 * - dates and numbers with a fixed locale or none (`toLocaleString()`, `'en-US'`), outside the
 *   helpers of `src/format.ts`.
 *
 * Text without words (×, ⋯, ‹, ▸, ↶, ·, or one letter alone as N or the v of "v3") passes: a
 * symbol needs a translated `aria-label` instead.
 * What else may stay is in ALLOWED, each entry with its reason; keep it short.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd(), '../..');
const SOURCES = ['apps/web/src', 'packages/renderer/src'];

/** `file|rule|text` that may stay as they are, and why. */
const ALLOWED: Record<string, string> = {
  // The product's name, drawn as the logo's two halves.
  'apps/web/src/routes/Logo.tsx|text|Wan': 'brand',
  'apps/web/src/routes/Logo.tsx|text|Survey': 'brand',
  // The prefix every API key starts with, shown before the key's last characters.
  'apps/web/src/admin/ApiKeysPage.tsx|text|wsk_': 'technical: the key format',
  // A key on the keyboard, beside the translated name of the shortcut.
  'apps/web/src/cases/settings/ShortcutSettings.tsx|text|Ctrl +': 'key name',
  // The case-sensitivity toggle of the pipe search, with a translated aria-label.
  'apps/web/src/designer/PipeAssist.tsx|text|Aa': 'symbol',
  // The type of question the feedback form uses, as the questionnaire language calls it.
  'apps/web/src/feedback/FeedbackDesigner.tsx|text|LIKERT': 'technical: question type',
  // Placeholders that show the syntax of a field: an expression, a parameter, a language tag.
  'apps/web/src/cases/sampling/QuotasEditor.tsx|attr|case.sex == 2': 'syntax example',
  'apps/web/src/cases/sampling/EligibilityFields.tsx|attr|case.age >= 18': 'syntax example',
  'apps/web/src/papi/PaperTab.tsx|attr|case.region == 1': 'syntax example',
  'apps/web/src/cawi/CawiTab.tsx|attr|https://': 'syntax example',
  'apps/web/src/cawi/CawiTab.tsx|attr|sede=2': 'syntax example',
  'apps/web/src/designer/LogicEditor.tsx|attr|sede': 'syntax example',
  'apps/web/src/feedback/FeedbackDesigner.tsx|attr|sede': 'syntax example',
  'apps/web/src/designer/SettingsEditor.tsx|attr|pt-BR': 'syntax example',
  'apps/web/src/setup/SetupPage.tsx|attr|sql.example.org': 'syntax example',
  // Keyboard shortcuts after the translated name of the button.
  'apps/web/src/designer/DesignerPage.tsx|attr|(Ctrl+Z)': 'key name',
  'apps/web/src/designer/DesignerPage.tsx|attr|(Ctrl+Y)': 'key name',
  // A date as YYYY-MM-DD, to compare with the goals' days (not shown).
  "apps/web/src/cases/list/helpers.ts|locale|new Date().toLocaleDateString('en-CA')":
    'technical: ISO day',
};

const TEXT_ATTRS = new Set([
  'aria-label',
  'aria-description',
  'aria-roledescription',
  'aria-valuetext',
  'aria-placeholder',
  'title',
  'placeholder',
  'alt',
  'label',
]);
/** Props of the app's own components that end up on screen. */
const TEXT_PROPS = new Set([
  'empty',
  'caption',
  'hint',
  'description',
  'heading',
  'message',
  'help',
  'tooltip',
  'subtitle',
  'legend',
  'menuLabel',
  'float',
  'count',
  'current',
  'aside',
  'summary',
  'confirmLabel',
  'cancelLabel',
  'emptyText',
]);
/** Words: two letters in a row. One letter alone is a symbol (N, n, i, the v of "v3"). */
const WORD = /\p{L}{2}/u;
const hasWord = (s: string) => WORD.test(s.replace(/&\w+;/g, ''));
const TRANSLATED = /(^|[^\w.])(t|i18n\.t|localiseError|localiseDiagnostic)\(/;
const FIXED_LOCALE = /\.(toLocaleString|toLocaleDateString|toLocaleTimeString)$/;

interface Finding {
  file: string;
  line: number;
  rule: 'text' | 'attr' | 'prop' | 'child' | 'dialog' | 'status' | 'locale';
  text: string;
}

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

/** The text of a literal (a template's fixed parts), or null for anything else. */
function literal(e: ts.Node | undefined): string | null {
  if (!e) return null;
  if (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
  if (ts.isTemplateExpression(e))
    return [e.head.text, ...e.templateSpans.map((s) => s.literal.text)].join('');
  if (ts.isJsxExpression(e) || ts.isParenthesizedExpression(e)) return literal(e.expression);
  return null;
}

/** The string literals a child expression can show: both sides of `?:` and `||`/`??`. */
function shownLiterals(e: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(e)) return shownLiterals(e.expression);
  if (ts.isConditionalExpression(e))
    return [...shownLiterals(e.whenTrue), ...shownLiterals(e.whenFalse)];
  if (ts.isBinaryExpression(e)) {
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.AmpersandAmpersandToken) return shownLiterals(e.right);
    if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken)
      return [...shownLiterals(e.left), ...shownLiterals(e.right)];
    return [];
  }
  return literal(e) !== null ? [e] : [];
}

/** Every finding of one source file. */
function scan(path: string, source: string): Finding[] {
  const file = relative(ROOT, path);
  const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: Finding[] = [];
  const add = (rule: Finding['rule'], node: ts.Node, text: string) =>
    out.push({
      file,
      rule,
      line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      text: text.trim().replace(/\s+/g, ' '),
    });
  // The setters of the file's `useState`s.
  const setters = new Set<string>();
  const collect = (n: ts.Node) => {
    if (
      ts.isVariableDeclaration(n) &&
      ts.isArrayBindingPattern(n.name) &&
      n.name.elements.length === 2 &&
      n.initializer &&
      ts.isCallExpression(n.initializer) &&
      n.initializer.expression.getText(sf) === 'useState'
    )
      setters.add(n.name.elements[1]!.getText(sf));
    ts.forEachChild(n, collect);
  };
  collect(sf);

  const visit = (n: ts.Node) => {
    if (ts.isJsxText(n)) {
      if (hasWord(n.text)) add('text', n, n.text);
    } else if (ts.isJsxAttribute(n) && n.initializer) {
      const name = n.name.getText(sf);
      const s = literal(n.initializer);
      if (s !== null && hasWord(s)) {
        if (TEXT_ATTRS.has(name)) add('attr', n, s);
        else if (TEXT_PROPS.has(name)) add('prop', n, s);
      }
    } else if (
      ts.isJsxExpression(n) &&
      n.expression &&
      (ts.isJsxElement(n.parent) || ts.isJsxFragment(n.parent))
    ) {
      for (const e of shownLiterals(n.expression)) {
        const s = literal(e)!;
        if (hasWord(s)) add('child', e, s);
      }
    } else if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(sf);
      if (/^(window\.)?(confirm|alert|prompt)$/.test(callee)) {
        const s = literal(n.arguments[0]);
        if (s !== null && hasWord(s)) add('dialog', n, `${callee}(${s})`);
      } else if (setters.has(callee) && n.arguments.length === 1) {
        const a = n.arguments[0]!;
        if (!ts.isArrowFunction(a) && !ts.isFunctionExpression(a) && TRANSLATED.test(a.getText(sf)))
          add('status', n, `${callee}(${a.getText(sf)})`);
      } else if (FIXED_LOCALE.test(callee) && !file.endsWith('src/format.ts')) {
        const first = n.arguments[0];
        if (!first || ts.isStringLiteral(first)) add('locale', n, n.getText(sf));
      }
    } else if (
      ts.isNewExpression(n) &&
      /^Intl\.\w+$/.test(n.expression.getText(sf)) &&
      !file.endsWith('src/format.ts')
    ) {
      const first = n.arguments?.[0];
      if (!first || ts.isStringLiteral(first)) add('locale', n, n.getText(sf));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

const key = (f: Finding) => `${f.file}|${f.rule}|${f.text}`;

describe('text on screen goes through i18n', () => {
  const all = SOURCES.flatMap((d) => files(join(ROOT, d))).flatMap((p) =>
    scan(p, readFileSync(p, 'utf8')),
  );

  it('no literal text, fixed locale or status message kept as text', () => {
    const left = all
      .filter((f) => !(key(f) in ALLOWED))
      .map((f) => `${f.file}:${f.line} [${f.rule}] ${f.text}`);
    expect(left).toEqual([]);
  });

  it('every entry of the allowlist is still needed', () => {
    const found = new Set(all.map(key));
    expect(Object.keys(ALLOWED).filter((k) => !found.has(k))).toEqual([]);
  });

  it('catches each kind of text', () => {
    const rules = scan(
      join(ROOT, 'apps/web/src/example.tsx'),
      `function A() {
        const [m, setM] = useState('');
        setM(t('a.b'));
        window.confirm('Delete it?');
        const d = new Date().toLocaleString();
        const n = new Intl.NumberFormat('en-US');
        return (
          <div aria-label="Close" title={'Open'}>
            Save
            {ok ? 'Yes' : t('no')}
            <List empty="Nothing here" />
            <span aria-hidden="true">×</span>
            <b>{t('fine')}</b>
          </div>
        );
      }`,
    ).map((f) => `${f.rule}:${f.text}`);
    expect(rules).toEqual([
      "status:setM(t('a.b'))",
      'dialog:window.confirm(Delete it?)',
      'locale:new Date().toLocaleString()',
      "locale:new Intl.NumberFormat('en-US')",
      'attr:Close',
      'attr:Open',
      'text:Save',
      'child:Yes',
      'prop:Nothing here',
    ]);
  });
});
