'use strict';

/**
 * A report names its own PDF, so the name is untrusted: strip anything Windows
 * would treat as a path or refuse, and always end in `.pdf`.
 */
function pdfFileName(value) {
  const base = String(value ?? '')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/[\x00-\x1f]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.\s]+|\.+$/g, '')
    .trim()
    .slice(0, 120);
  const named = base || 'financehub-report';
  return named.toLowerCase().endsWith('.pdf') ? named : `${named}.pdf`;
}

module.exports = { pdfFileName };
