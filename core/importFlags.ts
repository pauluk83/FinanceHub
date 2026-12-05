/**
 * PIP and Universal Credit are already scheduled income in FinanceHub: the
 * Income page holds their dates and amounts, so importing the bank's benefit
 * credit as well would count the same money twice. A staged row that is one of
 * those payments arrives unticked; the owner can still tick it deliberately.
 */
const PIP = /personal independence|\bpip\b/i;
const UC = /universal credit|\buc\b/i;

export function isScheduledBenefitRow(row: { description: string; type: string }): boolean {
  if (row.type !== 'Income') return false;
  const text = String(row.description ?? '').toLocaleLowerCase('en-GB');
  return PIP.test(text) || UC.test(text);
}