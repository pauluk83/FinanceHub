import { test, expect } from '@playwright/test';

/**
 * The Starling feed is a native bridge (Electron or the iPhone shell). The demo
 * page has no bridge, so this stub supplies the same read-only calls and one
 * settled line, then the test drives the review grid exactly as the owner would.
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const accountUid = '11111111-1111-4111-8111-111111111111';
    const categoryUid = '22222222-2222-4222-8222-222222222222';
    const ok = (value: unknown) => Promise.resolve({ ok: true, value });
    (window as unknown as { financeHubDesktop: unknown }).financeHubDesktop = {
      bank: {
        starling: {
          status: () => ok({ hasToken: true, secureStorage: true }),
          saveToken: () => ok({ hasToken: true, secureStorage: true }),
          forget: () => ok({ hasToken: false, secureStorage: true }),
          accounts: () => ok([{
            accountUid,
            defaultCategoryUid: categoryUid,
            name: 'Everyday Current',
            accountType: 'PRIMARY',
            currency: 'GBP',
          }]),
          balance: () => ok({
            currency: 'GBP',
            clearedPence: 100_000,
            effectivePence: 100_000,
            pendingPence: 0,
            availablePence: 90_000,
          }),
          transactions: () => ok([{
            feedItemUid: 'feed-alex-loan',
            status: 'SETTLED',
            direction: 'OUT',
            amount: { currency: 'GBP', minorUnits: 12_345 },
            transactionTime: '2026-11-10T12:00:00Z',
            counterPartyName: 'Alex Morgan',
            reference: 'Loan',
          }]),
        },
      },
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Take a look around' }).click();
  await expect(page.getByText('Demo workspace.')).toBeVisible();
  await page.getByRole('button', { name: 'Skip the tour' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

const pence = (text: string) => Math.round(Number(text.replace(/[^0-9.-]/g, '')) * 100);

test('a Starling name rule sends a person’s payment to their account', async ({ page }) => {
  // The balance stops at the recorded As-Of date. Move it to the demo's newest
  // ledger row first, so the imported row does not also bring later demo rows in.
  await page.keyboard.press('Control+k');
  await page.locator('.palette-item').filter({ hasText: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'Budget', exact: true }).click();
  await page.getByLabel('As-of date').fill('2026-11-25');
  await page.getByRole('button', { name: /Dashboard/ }).click();

  const balanceValue = page.locator('.card').filter({ hasText: 'Everyday Current balance' }).locator('.kpi-value');
  const balanceBefore = pence(await balanceValue.innerText());
  await expect(page.locator('.people-owed-item[title="Alex Morgan"]')).toContainText('£60.00');

  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByLabel('Comment for Alex Morgan — Loan')).toHaveValue('Alex Morgan — Loan');

  const starling = page.locator('section').filter({ hasText: 'Starling personal feed' });
  const alexRow = starling.getByRole('row').filter({ hasText: 'Alex Morgan' });
  await expect(starling.getByLabel('Names for Alex')).toHaveValue(/Alex Morgan/);
  await expect(starling.getByLabel('Category for Alex')).toHaveValue('Loan');

  // The rule is built from the name forms in the log and this pull.
  await alexRow.getByRole('button', { name: 'Create rule' }).click();
  await expect(starling.getByText('Rule saved')).toBeVisible();
  await expect(starling.getByLabel('Names for Alex')).toHaveValue(/Alex/);
  await expect(page.getByLabel('Account for Alex Morgan — Loan')).toHaveValue('Alex');
  await expect(page.getByLabel('Category for Alex Morgan — Loan')).toHaveValue('Loan');

  // Updating, removing and recreating the pair keeps the staged row honest;
  // a category the owner typed is not wiped when the rule is removed.
  await starling.getByLabel('Names for Alex').fill('Alex, Alex Morgan');
  await starling.getByRole('button', { name: 'Update rule' }).click();
  await expect(starling.getByText('Rule saved')).toBeVisible();
  await page.getByLabel('Category for Alex Morgan — Loan').fill('Food');
  await starling.getByRole('button', { name: 'Remove rule for Alex' }).click();
  await expect(alexRow.getByRole('button', { name: 'Create rule' })).toBeVisible();
  await expect(page.getByLabel('Account for Alex Morgan — Loan')).toHaveValue('Everyday Current');
  await expect(page.getByLabel('Category for Alex Morgan — Loan')).toHaveValue('Food');
  await alexRow.getByRole('button', { name: 'Create rule' }).click();
  await expect(starling.getByText('Rule saved')).toBeVisible();
  await expect(page.getByLabel('Account for Alex Morgan — Loan')).toHaveValue('Alex');
  await expect(page.getByLabel('Category for Alex Morgan — Loan')).toHaveValue('Loan');

  await page.getByRole('button', { name: 'Add 1 to log' }).click();
  await expect(page.getByText(/1 transactions appended/)).toBeVisible();

  // Saving the rule moved no money. Once the reviewed row is added (the normal
  // sorting step), Alex owes more and the running Starling balance includes the
  // £123.45 exactly once.
  await page.getByRole('button', { name: /Dashboard/ }).click();
  await expect(page.locator('.people-owed-item[title="Alex Morgan"]')).toContainText('£183.45');
  const balanceAfter = pence(await balanceValue.innerText());
  expect(balanceAfter).toBe(balanceBefore - 12_345);

  await page.getByRole('button', { name: /Transactions/ }).click();
  await page.getByLabel('Month filter').selectOption('All');
  await page.getByLabel('Account filter').selectOption('Alex');
  await expect(page.getByRole('row').filter({ hasText: 'Alex Morgan — Loan' })).toBeVisible();
});

test('a person target is only offered and used on a Starling import', async ({ page }) => {
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByLabel('Comment for Alex Morgan — Loan')).toHaveValue('Alex Morgan — Loan');

  const starling = page.locator('section').filter({ hasText: 'Starling personal feed' });
  await starling.getByRole('row').filter({ hasText: 'Alex Morgan' }).getByRole('button', { name: 'Create rule' }).click();
  await expect(starling.getByText('Rule saved')).toBeVisible();

  // A CSV row with the same description gets the category but stays on the
  // account chosen at the top; People are not offered outside a Starling pull.
  await page.locator('input[type="file"]').setInputFiles('tests/e2e/fixtures/person.csv');
  const account = page.getByLabel('Account for Alex Morgan — Loan');
  await expect(account).toHaveValue('Everyday Current');
  await expect(account.locator('optgroup[label="People"]')).toHaveCount(0);
  await expect(page.getByLabel('Category for Alex Morgan — Loan')).toHaveValue('Loan');
});
