import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Take a look around' }).click();
  await expect(page.getByText('Demo workspace.')).toBeVisible();
  // The first-run tour opens once per workspace, so a fresh browser context
  // always shows it; its backdrop would block every click in the demo.
  await page.getByRole('button', { name: 'Skip the tour' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('demo navigation and month switch', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.getByRole('button', { name: /Transactions/ }).click();
  await expect(page.getByRole('heading', { name: 'Transactions' })).toBeVisible();

  await page.getByRole('button', { name: /Dashboard/ }).click();
  await page.getByLabel('Viewing month').selectOption('12');
  await expect(page.getByRole('heading', { name: 'December 2026' })).toBeVisible();
});

test('a transaction can be added, edited and deleted', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: /Transactions/ }).click();
  // The log defaults to the calendar month, so pin it to every month or a row
  // dated in the demo's November disappears once the real calendar moves on.
  await page.getByLabel('Month filter').selectOption('All');
  await page.getByRole('button', { name: 'Add transaction' }).click();

  await page.locator('input[type="date"]').fill('2026-11-12');
  await page.locator('input[placeholder="0.00"]').fill('12.34');
  await page.locator('input[placeholder="e.g. Food"]').fill('E2E lunch');
  await page.getByRole('button', { name: /^Save( changes)?$/ }).click();

  let row = page.getByRole('row').filter({ hasText: 'E2E lunch' });
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Edit' }).click();
  await page.locator('input[placeholder="0.00"]').fill('99.99');
  await page.getByRole('button', { name: /^Save( changes)?$/ }).click();
  row = page.getByRole('row').filter({ hasText: 'E2E lunch' });
  await expect(row).toContainText('99.99');

  await row.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('E2E lunch')).toHaveCount(0);
});

test('statement totals render for the selected account', async ({ page }) => {
  await page.getByRole('button', { name: /Statements/ }).click();
  await expect(page.getByRole('heading', { name: 'Statements' })).toBeVisible();
  await expect(page.getByText('Opening balance', { exact: true })).toBeVisible();
  await expect(page.getByText('£1,800.00', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Closing balance', { exact: true })).toBeVisible();
  await expect(page.getByText('£12,045.10', { exact: true }).first()).toBeVisible();
});

test('a redacted support bundle downloads', async ({ page }) => {
  await page.getByRole('button', { name: /Data health/ }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download support bundle' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^financehub-support-\d{4}-\d{2}-\d{2}\.json$/);
});

test('an Excel statement downloads', async ({ page }) => {
  await page.getByRole('button', { name: /Statements/ }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Excel' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^statement-.+\.xls$/);
  const file = await download.path();
  expect(file).toBeTruthy();
  const xml = await readFile(file as string, 'utf8');
  expect(xml).toContain('urn:schemas-microsoft-com:office:spreadsheet');
  expect(xml).toContain('Statement');
});

test('a bank CSV is staged and only added after confirmation', async ({ page }) => {
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.locator('input[type="file"]').setInputFiles('tests/e2e/fixtures/bank.csv');

  // The bank's description is the staged comment, which lives in an input rather
  // than row text; the row itself is proven by the Ready badge below.
  await expect(page.getByLabel('Comment for E2E CSV import')).toHaveValue('E2E CSV import');
  await expect(page.locator('span.badge.green').filter({ hasText: 'Ready' })).toBeVisible();
  // Petrol and Other are cash ledgers, not bank accounts: the row must still
  // offer them, or a petrol payment can only be moved after it is added.
  const rowAccount = page.getByLabel('Account for E2E CSV import');
  await expect(rowAccount.locator('optgroup[label="Cash accounts"] option')).toHaveText(['Petrol', 'Other']);
  await page.getByRole('button', { name: 'Add 1 to log' }).click();
  await expect(page.getByText('1 transactions appended — nothing was auto-posted')).toBeVisible();
});

test('the phone changes the theme from one compact list in Settings', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Control+k');
  const settings = page.locator('.palette-item').filter({ hasText: 'Settings' }).first();
  await expect(settings).toBeVisible();
  await settings.click();

  const theme = page.locator('#settings-theme-select');
  const html = page.locator('html');
  await theme.selectOption('light');
  await expect(html).toHaveAttribute('data-theme', 'light');
  await expect(html).toHaveAttribute('data-theme-choice', 'light');

  await theme.selectOption('glass');
  await expect(html).toHaveAttribute('data-theme', 'glass');
  await expect(html).toHaveAttribute('data-theme-choice', 'glass');

  // The iPhone shell reads this selected value, not the resolved colour, so
  // Follow system can release its native appearance override.
  await theme.selectOption('system');
  await expect(html).toHaveAttribute('data-theme-choice', 'system');
  await expect(html).toHaveAttribute('data-theme', /^(light|dark)$/);

  const box = await theme.boundingBox();
  expect(box).not.toBeNull();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(40);
});

test('a bill removed from a future year can be kept or deleted from Bills', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByLabel('Viewing year').selectOption('2027');
  await page.getByRole('button', { name: /^Bills$/ }).click();

  // Paid from is a reference column, hidden until the header asks for it.
  await expect(page.getByRole('columnheader', { name: 'Paid from' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show Paid from' }).click();
  await expect(page.getByRole('columnheader', { name: 'Paid from' })).toBeVisible();
  await page.getByRole('button', { name: 'Hide Paid from' }).click();
  await expect(page.getByRole('columnheader', { name: 'Paid from' })).toHaveCount(0);

  // A link sheet no bill uses can be deleted from the same panel.
  await page.getByRole('button', { name: 'Delete link sheet Water' }).click();
  await expect(page.getByRole('button', { name: 'Delete link sheet Water' })).toHaveCount(0);

  // Removing a bill hides it with the stopped ones, not out of reach. A plan year
  // offers no whole-bill Delete, so it can never reach an earlier year.
  await page.getByRole('button', { name: 'Actions for Rent' }).click();
  await expect(page.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Remove from 2027' }).click();
  await expect(page.getByRole('button', { name: 'Actions for Rent' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Show stopped and removed bills' }).click();
  await page.getByRole('button', { name: 'Actions for Rent' }).click();
  await page.getByRole('button', { name: 'Keep in 2027' }).click();
  await expect(page.getByRole('button', { name: 'Actions for Rent' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show stopped and removed bills' })).toHaveCount(0);

  // A bill stopped in the live year is deleted from its own year's view, so the
  // delete starts where the bill still is rather than in a plan year.
  await page.getByLabel('Viewing year').selectOption('2026');
  await page.getByRole('button', { name: 'Actions for Energy' }).click();
  await page.getByRole('button', { name: /^Stop from/ }).click();
  await page.getByRole('button', { name: 'Actions for Energy' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Actions for Energy' })).toHaveCount(0);

  // The deleted bill is gone from the new year too, with no toggle left behind.
  await page.getByLabel('Viewing year').selectOption('2027');
  await expect(page.getByRole('button', { name: 'Actions for Energy' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /stopped and removed bills/ })).toHaveCount(0);
});

test('month end can be locked and unlocked', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: /Settings/ }).click();
  await page.locator('.settings-tabs').getByRole('button', { name: 'Budget', exact: true }).click();
  await page.getByLabel(/As-of date/).fill('2026-11-30');

  await page.getByRole('button', { name: /Month end/ }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Lock November 2026' }).click();
  await expect(page.getByRole('button', { name: 'Unlock this month' })).toBeVisible();

  await page.getByRole('button', { name: 'Unlock this month' }).click();
  await expect(page.getByRole('button', { name: 'Unlock this month' })).toHaveCount(0);
});

test('an encrypted restore point can be created and restored', async ({ page }) => {
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: /Settings/ }).click();
  await page.locator('.settings-tabs').getByRole('button', { name: 'Data', exact: true }).click();
  const section = page.locator('section').filter({ hasText: 'Encrypted backups & restore points' });
  await section.getByLabel(/Backup passphrase/).fill('playwright-test-passphrase');
  await section.getByLabel(/Restore point label/).fill('E2E restore');
  await section.getByRole('button', { name: 'Save restore point' }).click();

  await expect(section.getByRole('row').filter({ hasText: 'E2E restore' })).toBeVisible({ timeout: 15_000 });
  await section.getByLabel(/Backup passphrase/).fill('playwright-test-passphrase');
  await section.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page.getByText(/Restored \d+ transactions/)).toBeVisible({ timeout: 15_000 });
});
