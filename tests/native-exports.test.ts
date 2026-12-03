import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative: string) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

const format = read('app/src/format.ts');
const print = read('app/src/print.ts');
const shell = read('app/src/nativeShell.ts');
const bridge = read('ios/FinanceHub/Sources/FinanceHub/ShellBridge.swift');
const renderer = read('ios/FinanceHub/Sources/FinanceHub/HtmlPdfRenderer.swift');
const app = read('app/src/App.tsx');

test('every export goes through the shell instead of a blob download in the app', () => {
  // WKWebView has no download manager: an <a download> there saves an empty file.
  assert.match(format, /if \(isNativeShell\(\)\)/);
  assert.match(format, /saveNativeFile\(filename, content, type\)/);
  assert.match(shell, /export async function saveNativeFile/);
  assert.match(shell, /call\('saveFile'/);
});

test('print builds a real PDF in the shell rather than calling window.print()', () => {
  assert.match(print, /if \(isNativeShell\(\)\)/);
  assert.match(print, /printNativeHtml\(html, filename\)/);
  assert.match(shell, /call\('print'/);
  assert.match(renderer, /createPDF\(configuration: pdf\)/);
});

test('a failed save or PDF reaches the app as a message', async () => {
  const messages: string[] = [];
  (globalThis as { financehubShell?: unknown }).financehubShell = {
    call: async () => ({ saved: false }),
  };
  const { onShellError, saveNativeFile, printNativeHtml } = await import('../app/src/nativeShell.ts');
  const off = onShellError((message) => messages.push(message));
  assert.equal(await saveNativeFile('financehub-transactions.csv', 'a,b'), false);
  assert.equal(await printNativeHtml('<p>report</p>'), false);
  off();
  (globalThis as { financehubShell?: unknown }).financehubShell = undefined;
  assert.deepEqual(messages, [
    'Could not save financehub-transactions.csv. The file was not written.',
    'The report PDF could not be created.',
  ]);
  // App.tsx ties the handler to the toast that every other failure uses.
  assert.match(app, /useEffect\(\(\) => onShellError\(notify\), \[\]\)/);
});

test('the shell writes the file and offers it, rather than replying without content', () => {
  assert.match(bridge, /case "saveFile":/);
  assert.match(bridge, /Data\(text\.utf8\)/);
  assert.match(bridge, /case "print":/);
  assert.match(bridge, /UIActivityViewController/);
  // A path from the page must never escape the temp directory.
  assert.match(bridge, /replacingOccurrences\(of: "\/", with: "-"\)/);
});
