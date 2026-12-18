import test from 'node:test';
import assert from 'node:assert/strict';
import { contentToLines, extractPdfText, parseToUnicode, trueTypeLetters } from '../core/pdfText.ts';

const encoder = new TextEncoder();

async function deflate(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate');
  const writer = stream.writable.getWriter();
  void writer.write(bytes);
  void writer.close();
  return new Uint8Array(await new Response(stream.readable).arrayBuffer());
}

const CMAP = `/CIDInit /ProcSet findresource begin
begincmap
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
2 beginbfchar
<0041> <0048>
<0042> <0069>
endbfchar
endcmap
end`;

/**
 * A one-page PDF with the given content stream. It has a page tree, one font and
 * a contents stream, which is the shape a bank statement PDF has.
 */
async function pdfWith(
  content: string,
  options: { compress?: boolean; cmap?: string; resources?: 'page' | 'pages' } = {},
): Promise<Uint8Array> {
  const fontAt = '<< /Font << /F1 5 0 R >> >>';
  let stream = encoder.encode(content);
  let filter = '';
  if (options.compress) {
    stream = await deflate(stream);
    filter = ' /Filter /FlateDecode';
  }
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  // A PDF may keep the fonts on the pages node, above the page that uses them.
  objects[2] = options.resources === 'pages'
    ? `<< /Type /Pages /Kids [3 0 R] /Count 1 /Resources ${fontAt} >>`
    : '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objects[3] = options.resources === 'pages'
    ? '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R >>'
    : `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources ${fontAt} /Contents 4 0 R >>`;
  objects[5] = options.cmap
    ? '<< /Type /Font /Subtype /Type0 /BaseFont /Test /ToUnicode 6 0 R >>'
    : '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  if (options.cmap) {
    const cmap = encoder.encode(options.cmap);
    objects[6] = `<< /Length ${cmap.length} >>\nstream\n${options.cmap}\nendstream`;
  }

  const head = '%PDF-1.4\n';
  let body = head;
  const offsets = new Map<number, number>();
  for (let id = 1; id <= 6; id += 1) {
    if (id === 4) continue;
    const dict = objects[id];
    if (!dict) continue;
    offsets.set(id, body.length);
    body += `${id} 0 obj\n${dict}\nendobj\n`;
  }
  offsets.set(4, body.length);
  body += `4 0 obj\n<< /Length ${stream.length}${filter} >>\nstream\n`;
  const headBytes = encoder.encode(body);
  const tailBytes = encoder.encode('\nendstream\nendobj\ntrailer\n<< /Root 1 0 R /Size 7 >>\n%%EOF\n');
  const out = new Uint8Array(headBytes.length + stream.length + tailBytes.length);
  out.set(headBytes, 0);
  out.set(stream, headBytes.length);
  out.set(tailBytes, headBytes.length + stream.length);
  return out;
}

const showLines = (lines: string[]) => [
  'BT /F1 10 Tf 50 800 Td',
  ...lines.map((line, index) => `${index === 0 ? '' : '0 -14 Td '}(${line}) Tj`),
  'ET',
].join(' ');

test('an uncompressed statement keeps its lines in reading order', async () => {
  const pdf = await pdfWith(showLines(['Date Description Amount', '18/11/2026 Tesco -12.34', '19/11/2026 Salary 2,000.00']));
  const text = await extractPdfText(pdf);
  assert.deepEqual(text.lines, [
    'Date Description Amount',
    '18/11/2026 Tesco -12.34',
    '19/11/2026 Salary 2,000.00',
  ]);
  assert.equal(text.pages, 1);
  assert.equal(text.scanned, false);
});

test('a Flate-compressed content stream is inflated before it is read', async () => {
  const pdf = await pdfWith(showLines(['01 Dec 2026 Rent 900.00']), { compress: true });
  const text = await extractPdfText(pdf);
  assert.deepEqual(text.lines, ['01 Dec 2026 Rent 900.00']);
  assert.equal(text.scanned, false);
});

test('a hex string is read as its bytes', async () => {
  const pdf = await pdfWith('BT /F1 10 Tf 50 800 Td <546573636F> Tj ET');
  const text = await extractPdfText(pdf);
  assert.deepEqual(text.lines, ['Tesco']);
});

test('a two-byte ToUnicode table maps glyph codes to characters', async () => {
  const pdf = await pdfWith('BT /F1 10 Tf 50 800 Td <00410042> Tj ET', { cmap: CMAP });
  const text = await extractPdfText(pdf);
  assert.deepEqual(text.lines, ['Hi']);
});

test('a picture-only page reports itself as scanned', async () => {
  const pdf = await pdfWith('q 100 0 0 100 20 20 cm /Im0 Do Q');
  const text = await extractPdfText(pdf);
  assert.equal(text.lines.length, 0);
  assert.equal(text.scanned, true);
  assert.equal(text.pages, 1);
});

test('a file that is not a PDF yields nothing', async () => {
  const text = await extractPdfText(encoder.encode('Date,Amount\n2026-11-18,-10.00\n'));
  assert.deepEqual(text, { lines: [], text: '', pages: 0, scanned: false });
});

test('two columns on one line keep a gap instead of running together', () => {
  const lines = contentToLines('BT /F1 9 Tf 40 700 Td (Tesco) Tj 120 0 Td (12.34) Tj ET', null);
  assert.deepEqual(lines, ['Tesco 12.34']);
});

test('a table row drawn cell by cell stays one line with its cells apart', async () => {
  const cells: Array<[number, number, string]> = [
    [40, 700, '01/12/2026'], [120, 700, 'ZILCH TESCO'], [300, 700, '-£6.10'], [400, 700, '+£675.99'],
    [40, 686, '02/12/2026'], [120, 686, 'Zable Cards'], [300, 686, '-£59.98'], [400, 686, '+£572.01'],
  ];
  const content = cells
    .map(([x, y, text]) => `BT /F1 9 Tf 1 0 0 1 ${x} ${y} Tm (${text}) Tj ET`)
    .join('\n');
  const pdf = await pdfWith(content, { compress: true });
  const text = await extractPdfText(pdf);
  assert.deepEqual(text.lines, [
    '01/12/2026 ZILCH TESCO -£6.10 +£675.99',
    '02/12/2026 Zable Cards -£59.98 +£572.01',
  ]);
});

test('a run drawn at its own advance keeps the word together', () => {
  // Chrome writes the first letter of a heading as its own run, moved by exactly
  // that letter's width. With the font's widths there is no gap, so no space.
  const fonts = new Map([['F1', {
    map: new Map(), twoByte: false, widths: new Map([['54', 611]]), defaultWidth: 500,
  }]]);
  assert.deepEqual(
    contentToLines('BT /F1 24 Tf 1 0 0 -1 24 46 Tm (T) Tj 14.664 0 Td (ransaction) Tj ET', fonts),
    ['Transaction'],
  );
  assert.deepEqual(
    contentToLines('BT /F1 24 Tf 1 0 0 -1 24 46 Tm (T) Tj 21 0 Td (ransaction) Tj ET', fonts),
    ['T ransaction'],
    'a real word gap still becomes a space',
  );
});

test('fonts kept on the pages node are found from the page that uses them', async () => {
  const pdf = await pdfWith('BT /F1 10 Tf 50 800 Td <00410042> Tj ET', { cmap: CMAP, resources: 'pages' });
  const text = await extractPdfText(pdf);
  assert.deepEqual(text.lines, ['Hi']);
});

/** A TrueType file with one `cmap` table: A is glyph 1 and B is glyph 2. */
function tinyFont(): Uint8Array {
  const subtable = new Uint8Array(32);
  const view = new DataView(subtable.buffer);
  view.setUint16(0, 4);
  view.setUint16(2, 32);
  view.setUint16(6, 4);
  view.setUint16(8, 4);
  view.setUint16(10, 1);
  view.setUint16(14, 0x42);
  view.setUint16(16, 0xffff);
  view.setUint16(20, 0x41);
  view.setUint16(22, 0xffff);
  view.setInt16(24, -0x40);
  view.setInt16(26, 1);

  const cmap = new Uint8Array(44);
  const cmapView = new DataView(cmap.buffer);
  cmapView.setUint16(2, 1);
  cmapView.setUint16(4, 3);
  cmapView.setUint16(6, 1);
  cmapView.setUint32(8, 12);
  cmap.set(subtable, 12);

  const font = new Uint8Array(28 + 44);
  const fontView = new DataView(font.buffer);
  fontView.setUint32(0, 0x00010000);
  fontView.setUint16(4, 1);
  fontView.setUint16(6, 16);
  font.set(encoder.encode('cmap'), 12);
  fontView.setUint32(20, 28);
  fontView.setUint32(24, 44);
  font.set(cmap, 28);
  return font;
}

test('an embedded font gives its letters when the PDF has no letter table', () => {
  const letters = trueTypeLetters(tinyFont());
  assert.equal(letters?.get('0001'), 'A');
  assert.equal(letters?.get('0002'), 'B');
});

/** A one-page PDF whose CID font has no `ToUnicode`, only an embedded font. */
function pdfWithFontFile(font: Uint8Array): Uint8Array {
  const content = encoder.encode('BT /F1 12 Tf 1 0 0 -1 40 700 Tm <00010002> Tj ET');
  const parts: Array<string | Uint8Array> = [
    '%PDF-1.4\n',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n',
    `4 0 obj\n<< /Length ${content.length} >>\nstream\n`,
    content,
    '\nendstream\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type0 /BaseFont /Tiny /Encoding /Identity-H /DescendantFonts [6 0 R] >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Tiny /FontDescriptor 7 0 R /W [1 [500] 2 [500]] /CIDToGIDMap /Identity >>\nendobj\n',
    '7 0 obj\n<< /Type /FontDescriptor /FontName /Tiny /FontFile2 8 0 R >>\nendobj\n',
    `8 0 obj\n<< /Length ${font.length} >>\nstream\n`,
    font,
    '\nendstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
  ];
  const chunks = parts.map((part) => (typeof part === 'string' ? encoder.encode(part) : part));
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
  return out;
}

test('a page whose font has no letter table is read from the embedded font', async () => {
  const text = await extractPdfText(pdfWithFontFile(tinyFont()));
  assert.deepEqual(text.lines, ['AB']);
});

test('text placed only by a page matrix keeps its rows and columns apart', () => {
  const lines = contentToLines(
    'q 1 0 0 1 40 700 cm BT /F1 12 Tf (01/12/2026) Tj ET Q '
    + 'q 1 0 0 1 120 700 cm BT /F1 12 Tf (Tesco) Tj ET Q '
    + 'q 1 0 0 1 40 686 cm BT /F1 12 Tf (02/12/2026) Tj ET Q',
    null,
  );
  assert.deepEqual(lines, ['01/12/2026 Tesco', '02/12/2026']);
});

test('a small text matrix over a large font size keeps the advance right', () => {
  const fonts = new Map([['F1', {
    map: new Map(), twoByte: false, widths: new Map([['54', 611]]), defaultWidth: 500,
  }]]);
  // 0.24 × a 100 point font is 24 points, so the T is 14.66 points wide.
  assert.deepEqual(
    contentToLines('BT /F1 100 Tf 0.24 0 0 -0.24 0 0 Tm (T) Tj 61.1 0 Td (ransaction) Tj ET', fonts),
    ['Transaction'],
  );
  assert.deepEqual(
    contentToLines('BT /F1 100 Tf 0.24 0 0 -0.24 0 0 Tm (T) Tj 88.9 0 Td (ransaction) Tj ET', fonts),
    ['T ransaction'],
  );
});

test('a range and a list in a CMap both map their codes', () => {
  const glyphs = parseToUnicode(`1 begincodespacerange <00> <FF> endcodespacerange
1 beginbfrange <20> <22> <0041> endbfrange
1 beginbfrange <30> <31> [<0048> <004A>] endbfrange`);
  assert.equal(glyphs.twoByte, false);
  assert.equal(glyphs.map.get('20'), 'A');
  assert.equal(glyphs.map.get('22'), 'C');
  assert.equal(glyphs.map.get('30'), 'H');
  assert.equal(glyphs.map.get('31'), 'J');
});
