import test from 'node:test';
import assert from 'node:assert/strict';
import {
  leadingDate, looksLikePdf, moneyPence, parseStatementLines, statementToCsv,
} from '../core/pdfStatement.ts';

test('one amount column: a minus and brackets are money out, and a salary is in', () => {
  const parsed = parseStatementLines([
    'Date       Description              Amount',
    '18/11/2026 Tesco Stores Ltd          -12.34',
    '19/11/2026 Amazon Marketplace       (45.00)',
    '20/11/2026 Salary ACME LTD         2,000.00',
  ]);
  assert.equal(parsed.rows.length, 3);
  assert.deepEqual(parsed.rows[0], { date: '2026-11-18', description: 'Tesco Stores Ltd', amountPence: -1234, balancePence: null });
  assert.equal(parsed.rows[1].amountPence, -4500, 'a bracket is a debit');
  assert.equal(parsed.rows[2].amountPence, 200000, 'a credit word makes an unsigned amount money in');
  assert.equal(parsed.skipped, 1, 'the header line has no date');
});

test('two amount columns read as paid out then paid in', () => {
  const parsed = parseStatementLines([
    '02/12/2026  Tesco           12.34   0.00',
    '03/12/2026  Refund           0.00  20.00',
  ]);
  assert.equal(parsed.rows[0].amountPence, -1234);
  assert.equal(parsed.rows[1].amountPence, 2000);
});

test('three columns also keep the running balance', () => {
  const parsed = parseStatementLines(['04/12/2026  Rent   900.00  0.00  1,234.56']);
  assert.equal(parsed.rows[0].amountPence, -90000);
  assert.equal(parsed.rows[0].balancePence, 123456);
});

test('a month-name date and a trailing minus are read', () => {
  const parsed = parseStatementLines([
    '01 Dec 2026  Water 25.00-',
    '2 January 2026  Ovo Energy  £88.10',
  ]);
  assert.equal(parsed.rows[0].date, '2026-12-01');
  assert.equal(parsed.rows[0].amountPence, -2500);
  assert.equal(parsed.rows[1].date, '2026-01-02');
  assert.equal(parsed.rows[1].amountPence, -8810);
});

test('an ISO date line is read and page noise is skipped', () => {
  const parsed = parseStatementLines([
    'Statement for 1 November to 30 November 2026',
    'Page 1 of 3',
    '2026-11-18  Tesco  -10.00',
    'Balance carried forward        1,000.00',
  ]);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].date, '2026-11-18');
  assert.equal(parsed.skipped, 3);
});

test('a signed value and the running balance read as the value, not as two columns', () => {
  // Starling's export prints TYPE, TRANSACTION, CATEGORY, VALUE, BALANCE and both
  // money columns carry their own sign.
  const parsed = parseStatementLines([
    '01/12/2026 Card Subscription ZILCH TESCO STORES 478 Shopping -£6.10 +£675.99',
    '01/12/2026 Direct Credit Jh198019d Dwp Pip (000000004131619705) Payments +£306.80 +£682.09',
    '02/12/2026 Online Payment Zable Cards Bills And Services -£59.98 +£572.01',
  ]);
  assert.equal(parsed.rows.length, 3);
  assert.deepEqual(parsed.rows[0], {
    date: '2026-12-01',
    description: 'Card Subscription ZILCH TESCO STORES 478',
    amountPence: -610,
    balancePence: 67599,
  });
  assert.equal(parsed.rows[1].amountPence, 30680, 'a signed plus is money in');
  assert.equal(parsed.rows[1].balancePence, 68209);
  assert.equal(parsed.rows[2].amountPence, -5998);
  assert.equal(parsed.rows[2].description, 'Online Payment Zable Cards');
});

test('a page that arrives as one long line is split at each date', () => {
  const parsed = parseStatementLines([
    'Generated: 2026-12-13 01:21:34Account namePeriodZane Stanton01 Dec 2026 to 13 Dec 2026Account number20843801 01/12/2026 Direct Credit Jh198019d Payments +£306.80 +£682.09 02/12/2026 Zable Cards Bills And Services -£59.98 +£572.01 12/12/2026 Lee Staples (Loan) Payments -£5.00 +£178.90',
  ]);
  assert.equal(parsed.rows.length, 3);
  assert.equal(parsed.rows[0].amountPence, 30680);
  assert.equal(parsed.rows[1].amountPence, -5998);
  assert.equal(parsed.rows[2].balancePence, 17890);
});

test('columns with no space between them still read as one row', () => {
  const parsed = parseStatementLines(['01/12/2026Card SubscriptionZILCH TESCO-£6.10+£675.99']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].date, '2026-12-01');
  assert.equal(parsed.rows[0].amountPence, -610);
  assert.equal(parsed.rows[0].balancePence, 67599);
});

test('an amount with a footer after it on the same line still reads', () => {
  const parsed = parseStatementLines([
    '12/12/2026 Faster Payment Lee Staples (Loan) Payments -£5.00 +£178.90 Legal Disclaimer This document is not a bank statement.',
  ]);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].amountPence, -500);
  assert.equal(parsed.rows[0].balancePence, 17890);
  assert.equal(parsed.rows[0].description, 'Faster Payment Lee Staples (Loan)');
});

test('a wrapped row is joined even when other rows read plainly', () => {
  const parsed = parseStatementLines([
    '01/12/2026 Tesco -12.34',
    '02/12/2026 Online Payment',
    'ZABLE CARDS',
    '-£59.98',
    '+£572.01',
  ]);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[1].amountPence, -5998);
  assert.equal(parsed.rows[1].balancePence, 57201);
});

test('a row drawn one cell per line is joined before it is read', () => {
  const parsed = parseStatementLines([
    '02/12/2026 Online Payment ZABLE CARDS',
    'Bills And Services',
    '-£59.98',
    '+£572.01',
    'Page 2 of 3',
  ]);
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0], {
    date: '2026-12-02',
    description: 'Online Payment ZABLE CARDS',
    amountPence: -5998,
    balancePence: 57201,
  });
});

test('a page of nonsense says why nothing was found', () => {
  const parsed = parseStatementLines(['Your statement', 'In this document', 'Page 2']);
  assert.equal(parsed.rows.length, 0);
  assert.match(parsed.reason, /No dated rows/);
  assert.match(parsed.reason, /CSV export/);
});

test('the rows become CSV the existing import path understands', () => {
  const csv = statementToCsv([
    { date: '2026-11-18', description: 'Tesco, Extra', amountPence: -1234, balancePence: null },
    { date: '2026-11-19', description: 'Salary', amountPence: 200000, balancePence: null },
  ]);
  assert.equal(csv.split('\n')[0], 'Date,Description,Amount');
  assert.match(csv, /2026-11-18,"Tesco, Extra",-12\.34/);
  assert.match(csv, /2026-11-19,Salary,2000\.00/);
});

test('dates, money and the PDF magic bytes follow the statement layouts banks print', () => {
  assert.deepEqual(leadingDate('18/11/2026 Tesco'), { date: '2026-11-18', rest: ' Tesco' });
  assert.deepEqual(leadingDate('11/18/2026 Tesco'), { date: '2026-11-18', rest: ' Tesco' }, 'a value over 12 can only be a day');
  assert.deepEqual(leadingDate('2026-11-18 Tesco'), { date: '2026-11-18', rest: ' Tesco' });
  assert.deepEqual(leadingDate('18 Nov 26 Tesco'), { date: '2026-11-18', rest: ' Tesco' });
  assert.equal(leadingDate('No date here'), null);
  assert.equal(leadingDate('31/02/2026 impossible'), null, 'a date that does not exist is refused');

  assert.equal(moneyPence('£1,234.56'), 123456);
  assert.equal(moneyPence('+£306.80'), 30680, 'a printed plus is money in');
  assert.equal(moneyPence('-12.34'), -1234);
  assert.equal(moneyPence('12.34-'), -1234);
  assert.equal(moneyPence('(12.34)'), -1234);
  assert.equal(moneyPence('12'), null, 'a bare number is not money');

  assert.equal(looksLikePdf(new TextEncoder().encode('%PDF-1.7 ...')), true);
  assert.equal(looksLikePdf(new TextEncoder().encode('Date,Amount')), false);
});
