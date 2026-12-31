export type ExportCell = string | number | boolean | null | undefined;

export interface ExportSheet {
  name: string;
  rows: ExportCell[][];
  /** A statement is a plain list: no grid boxes around each entry, thin header rule. */
  plainList?: boolean;
}

export interface PrintReport {
  title: string;
  subtitle?: string;
  summary?: Array<[string, string]>;
  head: string[];
  rows: string[][];
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeSheetName(name: string, index: number): string {
  const cleaned = name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31);
  return cleaned || `Sheet${index + 1}`;
}

function cellXml(value: ExportCell, styleId: string): string {
  const style = styleId ? ` ss:StyleID="${styleId}"` : '';
  if (value === null || value === undefined || value === '') {
    return `<Cell${style}/>`;
  }
  const numeric = typeof value === 'number' && Number.isFinite(value);
  const text = numeric ? String(value) : typeof value === 'boolean' ? (value ? 'TRUE' : 'FALSE') : String(value);
  return `<Cell${style}><Data ss:Type="${numeric ? 'Number' : 'String'}">${escapeXml(text)}</Data></Cell>`;
}

/** Column widths that fit the longest text, so a plain list reads without boxes. */
function plainColumns(rows: ExportCell[][]): string {
  const width: number[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      const length = String(cell ?? '').length;
      width[index] = Math.max(width[index] ?? 0, length);
    });
  }
  return width.map((length) => `<Column ss:AutoFitWidth="0" ss:Width="${Math.min(320, Math.max(48, length * 7 + 8))}"/>`).join('');
}

/**
 * Excel-readable SpreadsheetML. It opens as a normal workbook in Excel and
 * LibreOffice without adding a spreadsheet runtime dependency to the app.
 */
export function buildExcelWorkbook(sheets: ExportSheet[]): string {
  const worksheets = sheets.map((sheet, index) => {
    const headStyle = sheet.plainList ? 'plainHeader' : 'header';
    const rows = sheet.rows.map((row, rowIndex) => {
      const style = rowIndex === 0 ? headStyle : sheet.plainList ? 'plain' : '';
      return `<Row>${row.map((cell) => cellXml(cell, style)).join('')}</Row>`;
    }).join('');
    const columns = sheet.plainList ? plainColumns(sheet.rows) : '';
    const view = sheet.plainList
      ? '<WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><DoNotDisplayGridlines/></WorksheetOptions>'
      : '';
    return `<Worksheet ss:Name="${escapeXml(safeSheetName(sheet.name, index))}"><Table>${columns}${rows}</Table>${view}</Worksheet>`;
  }).join('');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:x="urn:schemas-microsoft-com:office:excel"
  xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="header"><Font ss:Bold="1"/></Style>
    <Style ss:ID="plainHeader"><Font ss:Bold="1"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
    <Style ss:ID="plain"><Borders/></Style>
  </Styles>
  ${worksheets}
</Workbook>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** A value that reads as a number, money or percentage, so its column is right-aligned. */
const NUMERIC_CELL = /^[-\u2212(]?[£$€]?\d[\d,]*(?:\.\d+)?[)%]?$/;

/** Columns after the first whose filled cells are all numeric (amounts, counts, shares). */
function numericColumns(report: PrintReport): Set<number> {
  const out = new Set<number>();
  for (let col = 1; col < report.head.length; col += 1) {
    const values = report.rows.map((row) => String(row[col] ?? '').trim()).filter((cell) => cell !== '' && cell !== '—');
    if (values.length > 0 && values.every((cell) => NUMERIC_CELL.test(cell))) out.add(col);
  }
  return out;
}

/** A self-contained report for the browser/Electron print-to-PDF dialog. */
export function buildPrintReport(report: PrintReport): string {
  const numeric = numericColumns(report);
  const summary = report.summary?.length
    ? `<div class="summary">${report.summary.map(([label, value]) => (
      `<div><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`
    )).join('')}</div>`
    : '';
  const head = report.head.map((cell, index) => `<th${numeric.has(index) ? ' class="num"' : ''}>${escapeHtml(cell)}</th>`).join('');
  const body = report.rows.map((row) => (
    `<tr>${row.map((cell, index) => `<td${numeric.has(index) ? ' class="num"' : ''}>${escapeHtml(cell)}</td>`).join('')}</tr>`
  )).join('');

  return `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(report.title)}</title>
<style>
  * { box-sizing: border-box; }
  body { font: 11px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; color: #17202a; margin: 24px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: #5b6773; margin: 0 0 16px; }
  .summary { display: flex; flex-wrap: wrap; gap: 10px; margin: 0 0 16px; }
  .summary div { border: 1px solid #d7dde3; border-radius: 6px; padding: 8px 12px; min-width: 120px; }
  .summary span { display: block; color: #5b6773; font-size: 10px; text-transform: uppercase; letter-spacing: .04em; }
  .summary strong { display: block; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; table-layout: auto; }
  th { text-align: left; background: #eef2f5; border-bottom: 1px solid #b9c3cc; padding: 5px 6px; font-size: 10px; text-transform: uppercase; letter-spacing: .03em; }
  td { border-bottom: 1px solid #e3e8ec; padding: 4px 6px; vertical-align: top; overflow-wrap: anywhere; }
  td.num, th.num { text-align: right; white-space: nowrap; overflow-wrap: normal; }
  @page { size: A4 landscape; margin: 12mm; }
  @media print { body { margin: 0; } thead { display: table-header-group; } tr { break-inside: avoid; } }
</style></head><body>
<h1>${escapeHtml(report.title)}</h1>
${report.subtitle ? `<p class="sub">${escapeHtml(report.subtitle)}</p>` : ''}
${summary}
<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
</body></html>`;
}
