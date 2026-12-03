import { allTypes } from '@wansurvey/fixtures';
import { compile } from '@wansurvey/logic';
import { Questionnaire } from '@wansurvey/schema';
import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { interpret } from '../src/papi/omr/interpret.js';
import { layoutForm, pageCode, parsePageCode, type Bubble } from '../src/papi/omr/layout.js';
import { measurer, scanFormsPdf } from '../src/papi/omr/pdf.js';
import {
  fill,
  findCode,
  locate,
  MAX_SCAN_IMAGE_PIXELS,
  MAX_SCAN_PIXELS,
  rasterize,
} from '../src/papi/omr/read.js';
import { fillAndScan } from './support/scan.js';

const WORDS = {
  markAll: 'Mark all that apply',
  writeHere: 'write here',
  continued: 'continued',
  special: { DK: "Don't know", RF: 'Refused', NA: 'N/A' },
};

describe('machine-readable paper forms', () => {
  it('lays out a form, splits a PDF of several cases, and reads the marks back', async () => {
    const compiled = compile(Questionnaire.parse(allTypes));
    const measure = await measurer();
    const layout = layoutForm(compiled, compiled.questionnaire.defaultLanguage, WORDS, measure);
    expect(layout.pages).toBeGreaterThan(0);
    const marked = layout.questions.filter((q) => q.reading === 'marks');
    expect(marked.length).toBeGreaterThan(2);

    const pdf = await scanFormsPdf(
      layout,
      {
        title: 'All types',
        versionId: '00000000-0000-4000-8000-000000000001',
        lang: compiled.questionnaire.defaultLanguage,
        instructions: 'Fill the circle completely.',
        pageOf: (n, of) => `Page ${n} of ${of}`,
      },
      [
        { caseId: '00000000-0000-4000-8000-0000000000a1', externalId: 'A1' },
        { caseId: '00000000-0000-4000-8000-0000000000a2', externalId: 'A2' },
      ],
    );
    // Case A1: the first option of each single choice; two marks on the first multi-choice.
    const single = marked.find((q) => q.type === 'single')!;
    const multi = marked.find((q) => q.type === 'multi');
    const marks = [single.bubbles[0]!];
    if (multi) marks.push(multi.bubbles[0]!, multi.bubbles[1]!);
    // Case A2 (pages after A1's): two marks on the single choice, a conflict.
    const shifted = (b: Bubble) => ({ ...b, page: b.page + layout.pages });
    marks.push(shifted(single.bubbles[0]!), shifted(single.bubbles[1]!));
    const scan = await fillAndScan(pdf, marks, { tilt: 1.2 });

    const pages = await rasterize(scan);
    expect(pages).toHaveLength(layout.pages * 2);
    const forms = new Map<string, number[]>();
    for (const [i, img] of pages.entries()) {
      const code = findCode(img);
      expect(code, `page ${i + 1}`).not.toBeNull();
      const parsed = parsePageCode(code!.text)!;
      forms.set(parsed.caseId, [...(forms.get(parsed.caseId) ?? []), parsed.page]);
    }
    // Two forms, each with all its pages.
    expect([...forms.values()].map((p) => p.length)).toEqual([layout.pages, layout.pages]);

    const readCase = (offset: number) => {
      const fills = new Map<Bubble, number>();
      for (const q of layout.questions)
        for (const b of q.bubbles) {
          const img = pages[offset + b.page - 1]!;
          const t = locate(img, findCode(img)!)!;
          fills.set(b, fill(img, t, b));
        }
      return fills;
    };
    const a1 = readCase(0);
    expect(interpret(single, a1)).toEqual({ value: single.bubbles[0]!.code });
    if (multi)
      expect(interpret(multi, a1).value).toEqual([multi.bubbles[0]!.code, multi.bubbles[1]!.code]);
    const other = marked.find((q) => q !== single && q !== multi)!;
    expect(interpret(other, a1).issue?.kind).toBe('blank');
    const a2 = readCase(layout.pages);
    expect(interpret(single, a2).issue?.kind).toBe('multiple');
  }, 60_000);
  it('refuses a PDF with an oversized page anywhere, not only on the first', async () => {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    doc.addPage([14_000, 14_000]);
    await expect(rasterize(Buffer.from(await doc.save()))).rejects.toThrow(/larger than A3/);
    // Pages within the limit are read at the scanning resolution.
    const ok = await PDFDocument.create();
    ok.addPage([595, 842]);
    ok.addPage([842, 1190]);
    const pages = await rasterize(Buffer.from(await ok.save()));
    expect(pages.map((p) => [p.width, p.height])).toEqual([
      [1240, 1755],
      [1755, 2480],
    ]);
  });
  it('carries a signature in the page code, and still reads codes printed without one', () => {
    const c = '00000000-0000-4000-8000-0000000000a1';
    const v = '00000000-0000-4000-8000-000000000001';
    const signed = pageCode(c, v, 'es', 1, 3, () => 'abcdefghijklmnop');
    const p = parsePageCode(signed)!;
    expect(p).toMatchObject({ caseId: c, versionId: v, lang: 'es', page: 1, pages: 3 });
    expect(p.mac).toBe('abcdefghijklmnop');
    // What was signed is the code without its signature.
    expect(signed).toBe(`${p.text}.${p.mac}`);
    const old = parsePageCode(pageCode(c, v, 'es', 1, 3))!;
    expect(old).toMatchObject({ caseId: c, mac: null, text: p.text });
    // A signature of the wrong length is not a code.
    expect(parsePageCode(`${p.text}.abc`)).toBeNull();
  });
  it('refuses a PDF whose pages add up to too many pixels, before drawing any (M8)', async () => {
    const doc = await PDFDocument.create();
    // 300 A3 pages at 150 dpi: about 1.3 billion pixels.
    for (let i = 0; i < 300; i++) doc.addPage([842, 1190]);
    expect(1755 * 2480 * 300).toBeGreaterThan(MAX_SCAN_PIXELS);
    await expect(rasterize(Buffer.from(await doc.save()))).rejects.toThrow(/too large/);
  });
  it('leaves out an image too large to decode, drawing the rest of the page (L20)', async () => {
    /** An A4 page covered by one black grey-scale image of `side` × `side` pixels. */
    const blackPage = async (side: number) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([595, 842]);
      const image = doc.context.flateStream(new Uint8Array(side * side), {
        Type: 'XObject',
        Subtype: 'Image',
        Width: side,
        Height: side,
        ColorSpace: 'DeviceGray',
        BitsPerComponent: 8,
      });
      page.node.setXObject(PDFName.of('Im0'), doc.context.register(image));
      const ops = doc.context.flateStream('q 595 0 0 842 0 0 cm /Im0 Do Q');
      page.node.addContentStream(doc.context.register(ops));
      const [p] = await rasterize(Buffer.from(await doc.save()));
      return p!.grey;
    };
    const mean = (g: Uint8Array) => g.reduce((a, b) => a + b, 0) / g.length;
    // An ordinary scan is drawn.
    expect(mean(await blackPage(1000))).toBeLessThan(10);
    // Past the limit (here 64 million pixels, 64 MB of zeros in under 100 kB) it is not.
    expect(8000 * 8000).toBeGreaterThan(MAX_SCAN_IMAGE_PIXELS);
    expect(mean(await blackPage(8000))).toBe(255);
  }, 60_000);
});
