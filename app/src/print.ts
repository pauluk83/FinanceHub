import { isNativeShell, printNativeHtml } from './nativeShell.ts';

export interface DesktopPrintReply {
  ok: boolean;
  canceled?: boolean;
  error?: string;
  path?: string;
  bytes?: number;
}

export interface DesktopPrintBridge {
  pdf(html: string, filename: string): Promise<DesktopPrintReply>;
}

type PrintFailureHandler = (message: string) => void;

let printFailureHandler: PrintFailureHandler | null = null;

/**
 * A report that could not be written has no other way back to the page, so the
 * app registers its toast here — the same arrangement the iPhone shell uses for
 * its exports. Without it a failed save looks like a button that did nothing.
 */
export function onPrintFailure(handler: PrintFailureHandler): () => void {
  printFailureHandler = handler;
  return () => {
    if (printFailureHandler === handler) printFailureHandler = null;
  };
}

function reportPrintFailure(message: string) {
  if (printFailureHandler) printFailureHandler(message);
  else if (typeof console !== 'undefined') console.warn(message);
}

function desktopPrint(): DesktopPrintBridge | null {
  const bridge = (globalThis as { financeHubDesktop?: { print?: DesktopPrintBridge } }).financeHubDesktop;
  return bridge?.print?.pdf ? bridge.print : null;
}

/**
 * Save a generated report as a PDF.
 *
 * - Windows/Electron: the main process renders it with printToPDF and asks where
 *   to save, so the file no longer depends on the dialog's PDF printer.
 * - iPhone: the shell renders it and offers the share sheet.
 * - Browser: the print dialog, where "Save as PDF" is the user's own choice.
 */
export function printHtml(html: string, filename = 'financehub-report.pdf'): boolean {
  if (typeof document === 'undefined') return false;
  if (isNativeShell()) {
    void printNativeHtml(html, filename);
    return true;
  }
  const desktop = desktopPrint();
  if (desktop) {
    void desktop
      .pdf(html, filename)
      .then((reply) => {
        if (!reply?.ok && !reply?.canceled) reportPrintFailure(reply?.error || 'The PDF was not saved.');
      })
      .catch(() => reportPrintFailure('The PDF was not saved.'));
    return true;
  }

  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) {
    frame.remove();
    return false;
  }
  doc.open();
  doc.write(html);
  doc.close();
  window.setTimeout(() => {
    try {
      win.focus();
      win.print();
    } finally {
      window.setTimeout(() => frame.remove(), 60_000);
    }
  }, 100);
  return true;
}
