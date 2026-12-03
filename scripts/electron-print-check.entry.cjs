'use strict';

const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { writePdf } = require('../electron/print-pdf.cjs');
const { pdfFileName } = require('../electron/pdf-name.cjs');
const { buildPrintReport } = require('../tmp/electron-check/exporters.cjs');

// The production CSP, frame-src 'none' included: the point is to test under it.
const CSP = "default-src 'self'; base-uri 'none'; object-src 'none'; frame-src 'none'; form-action 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:;";
const failures = [];
let checksRun = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Each check closes its own window; Electron would otherwise quit the app after
// the first one and report success without running the rest.
app.on('window-all-closed', () => {});

function check(ok, pass, fail) {
  checksRun += 1;
  if (ok) console.log(`PASS  ${pass}`);
  else {
    failures.push(fail);
    console.log(`FAIL  ${fail}`);
  }
}

/** An export's saved bytes, using the exact download() body from format.ts. */
async function exportCheck() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'financehub-export-check-'));
  const page = path.join(dir, 'page.html');
  fs.writeFileSync(
    page,
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"></head><body>probe</body></html>`,
  );
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, sandbox: true } });
  await win.loadFile(page);

  const saved = path.join(dir, 'financehub-transactions.csv');
  let item = null;
  session.defaultSession.once('will-download', (_event, downloadItem) => {
    item = downloadItem;
    downloadItem.setSavePath(saved);
  });

  const source = await win.webContents.executeJavaScript(`
    (() => {
      let content = 'Date,Account,Amount\\n';
      for (let i = 0; i < 400; i += 1) content += '2026-12-01,Current,"' + (i * 1.37).toFixed(2) + '"\\n';
      const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'financehub-transactions.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return content;
    })()
  `);

  for (let i = 0; i < 40 && !fs.existsSync(saved); i += 1) await sleep(100);
  await sleep(500);
  const written = fs.existsSync(saved) ? fs.readFileSync(saved, 'utf8') : '';
  check(Boolean(item) && item.getState() === 'completed', `the export download completed (${written.length} bytes)`, `the export download did not complete (state: ${item ? item.getState() : 'none'})`);
  check(written.length === source.length && written === source, `the saved export matches its source byte for byte (${written.length} bytes)`, `the saved export does not match its source (${written.length} of ${source.length} bytes)`);
  check(written.startsWith('Date,Account,Amount'), 'the saved export starts with its header', 'the saved export is empty or missing its header');

  win.destroy();
  fs.rmSync(dir, { recursive: true, force: true });
}

/** A multi-page report PDF, rendered by the same code the app calls. */
async function pdfCheck() {
  const rows = Array.from({ length: 500 }, (_, i) => [
    `2026-12-${String((i % 28) + 1).padStart(2, '0')}`,
    'Current',
    'Expense',
    (i * 1.37).toFixed(2),
    `Row ${i + 1}`,
    'Food',
    'weekly',
  ]);
  const html = buildPrintReport({
    title: 'FinanceHub transaction log',
    subtitle: '500 rows · all accounts',
    summary: [['Rows', '500'], ['Net', '£1,234.56']],
    head: ['Date', 'Account', 'Type', 'Amount', 'Comments', 'Category', 'Tags'],
    rows,
  });

  // Write the file the app actually leaves on disk, then read it back.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'financehub-pdf-check-'));
  const file = path.join(dir, pdfFileName('financehub-transaction-log.pdf'));
  const reported = await writePdf(html, file);
  const pdf = fs.readFileSync(file);
  const raw = pdf.toString('latin1');
  const pages = (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  check(reported === pdf.length, `the saved report PDF is ${pdf.length} bytes`, `the file on disk (${pdf.length}) does not match the reported size (${reported})`);
  check(raw.startsWith('%PDF-'), 'the saved report PDF starts with %PDF-', 'the saved report PDF does not start with %PDF-');
  check(raw.trimEnd().endsWith('%%EOF'), 'the saved report PDF ends with its EOF marker', 'the saved report PDF is truncated (no %%EOF)');
  check(pages >= 2, `the saved report PDF has ${pages} pages`, `the saved report PDF has ${pages} page(s), expected at least 2`);
  check(pdf.length > 20_000, `the saved report PDF is ${pdf.length} bytes`, `the saved report PDF is only ${pdf.length} bytes`);
  fs.rmSync(dir, { recursive: true, force: true });
}

/** A report names its own file, so the name must not be able to walk out. */
function nameCheck() {
  const escaped = pdfFileName('../..\\evil:c?.pdf');
  check(!/[/\\:*?"<>|]/.test(escaped) && !escaped.includes('..'), `a report filename cannot escape its folder (${escaped})`, `the report filename still carries a path: ${escaped}`);
  check(pdfFileName('') === 'financehub-report.pdf' && pdfFileName('log').endsWith('.pdf'), 'an unnamed report still saves as a .pdf', 'an unnamed report does not produce a .pdf name');
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  try {
    await exportCheck();
    await pdfCheck();
    nameCheck();
  } catch (error) {
    failures.push(String(error));
    console.log(`FAIL  ${error && error.message ? error.message : error}`);
  }
  // Both halves must have reported something; a silent skip is a failure.
  if (checksRun < 10) failures.push(`only ${checksRun} of 10 checks ran`);
  console.log(failures.length ? `\n${failures.map((failure) => `- ${failure}`).join('\n')}` : '\nelectron print/export check passed');
  app.exit(failures.length ? 1 : 0);
});
