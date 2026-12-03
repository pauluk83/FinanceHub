'use strict';

const { BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

/** A printed report is a few hundred KB; anything near this is not a report. */
const MAX_HTML_BYTES = 8 * 1024 * 1024;

/**
 * Render report HTML to a real PDF buffer.
 *
 * This replaces `window.print()` on Windows: the print dialog's "Microsoft Print
 * to PDF" produced empty or corrupt files from the hidden 1px iframe, and its
 * output depended on which printer the user picked. printToPDF renders the same
 * HTML at A4 with Chromium's own writer and returns the bytes for us to save.
 */
async function renderPdf(html) {
  if (typeof html !== 'string' || !html.trim()) throw new Error('The report had no content');
  if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) throw new Error('The report is too large to print');

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'financehub-print-'));
  const file = path.join(dir, 'report.html');
  await fs.writeFile(file, html, 'utf8');

  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, javascript: false, spellcheck: false },
  });
  try {
    await win.loadFile(file);
    return await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4', preferCSSPageSize: false });
  } finally {
    if (!win.isDestroyed()) win.destroy();
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Render and save in one step, so a caller cannot write a partial buffer. */
async function writePdf(html, filePath) {
  const pdf = await renderPdf(html);
  await fs.writeFile(filePath, pdf);
  return pdf.length;
}

module.exports = { renderPdf, writePdf, MAX_HTML_BYTES };
