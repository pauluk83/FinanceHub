import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

test('the Windows app saves reports with printToPDF instead of the print dialog', () => {
  const print = read('app/src/print.ts');
  const main = read('electron/main.cjs');
  const preload = read('electron/preload.cjs');
  const renderer = read('electron/print-pdf.cjs');

  assert.match(print, /desktopPrint\(\)/);
  assert.match(print, /desktop\s*\n?\s*\.pdf\(html, filename\)/);
  assert.match(preload, /print: \{\s*\n\s*pdf: \(html, filename\) => ipcRenderer\.invoke\('print:pdf'/);
  assert.match(main, /ipcMain\.handle\('print:pdf'/);
  assert.match(main, /await writePdf\(html, target\.filePath\)/);
  assert.match(main, /pdfFileName\(payload\?\.filename\)/);
  assert.match(main, /showSaveDialog/);
  // Chromium writes it, so the dialog's PDF printer is out of the picture.
  assert.match(renderer, /printToPDF\(\{ printBackground: true, pageSize: 'A4'/);
  assert.match(renderer, /MAX_HTML_BYTES/);
});

test('a failed desktop PDF reaches the app toast', () => {
  const print = read('app/src/print.ts');
  const app = read('app/src/App.tsx');
  assert.match(print, /export function onPrintFailure/);
  assert.match(print, /The PDF was not saved\./);
  assert.match(app, /useEffect\(\(\) => onPrintFailure\(notify\), \[\]\)/);
});

test('printed reports are named for what they are', () => {
  assert.match(read('app/src/views/money.tsx'), /printHtml\(html, 'financehub-transaction-log\.pdf'\)/);
  assert.match(read('app/src/views/reports.tsx'), /printHtml\(html, 'financehub-accountant-pack\.pdf'\)/);
  assert.match(read('app/src/views/evidence.tsx'), /financehub-\$\{pack\.id\}-\$\{packYear\}\.pdf/);
  assert.match(read('app/src/views/providers.tsx'), /financehub-statement-\$\{account\}-\$\{reportYear\}\.pdf/);
});

test('a report filename cannot walk out of the folder the dialog chose', () => {
  const require_ = createRequire(import.meta.url);
  const { pdfFileName } = require_('../electron/pdf-name.cjs') as { pdfFileName: (value: unknown) => string };
  assert.equal(pdfFileName(''), 'financehub-report.pdf');
  assert.equal(pdfFileName('log'), 'log.pdf');
  assert.equal(pdfFileName('financehub-transaction-log.pdf'), 'financehub-transaction-log.pdf');
  const escaped = pdfFileName('../../evil:c?.pdf');
  assert.doesNotMatch(escaped, /[/\\:*?"<>|]/);
  assert.ok(!escaped.includes('..'));
  assert.ok(escaped.endsWith('.pdf'));
});

test('the Electron check covers export bytes and a multi-page PDF', () => {
  const entry = read('scripts/electron-print-check.entry.cjs');
  const runner = read('scripts/electron-print-check.mjs');
  assert.match(entry, /will-download/);
  assert.match(entry, /written === source/);
  assert.match(entry, /%PDF-/);
  assert.match(entry, /%%EOF/);
  assert.match(entry, /pages >= 2/);
  assert.match(entry, /await writePdf\(html, file\)/);
  assert.match(entry, /pdfFileName\('\.\./);
  assert.match(runner, /core', 'exporters\.ts'\)/);
});
