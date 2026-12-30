import { test, expect, type Locator, type Page } from '@playwright/test';

/**
 * The holiday tracker's forms open at the top of the section. A trip far down a
 * phone-sized list pushed the form off-screen, so tapping Edit or Add cost line
 * looked like it did nothing; saving then closed the form and left the changed
 * row off-screen again. These checks walk the real flow at 390x844.
 *
 * `inPane` measures against the scrolling `.content` box, not the browser
 * viewport: `toBeInViewport` passed while the form sat clipped under the phone
 * toolbar, because the element was technically inside the window.
 */
test.use({ viewport: { width: 390, height: 844 } });

async function inPane(locator: Locator, ratio = 1): Promise<boolean> {
  return locator.evaluate((el, wanted) => {
    const pane = document.querySelector('.content')?.getBoundingClientRect();
    if (!pane) return false;
    const box = el.getBoundingClientRect();
    const visible = Math.max(0, Math.min(box.bottom, pane.bottom) - Math.max(box.top, pane.top));
    return box.height > 0 && visible / box.height >= wanted;
  }, ratio);
}

async function expectInPane(locator: Locator, ratio = 1) {
  await expect
    .poll(() => inPane(locator, ratio), { timeout: 5000, message: 'element is clipped by the content pane' })
    .toBe(true);
}

async function openHolidayDemo(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Take a look around' }).click();
  // The tour opens with the demo; wait for it instead of racing isVisible().
  const skip = page.getByRole('button', { name: 'Skip the tour' });
  await skip.click({ timeout: 10_000 }).catch(() => { /* no tour on this run */ });
  await expect(page.getByText('Demo workspace.')).toBeVisible();
  await page.keyboard.press('Control+k');
  const item = page.locator('.palette-item').filter({ hasText: 'Holidays' }).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(page.locator('.view-title')).toHaveText('Holidays');
}

async function addTrip(page: Page, name: string, start: string, end: string) {
  await page.locator('.panel-head button').click();
  await page.locator('input[placeholder="e.g. Unity - Mum"]').fill(name);
  const dates = page.locator('.view input[type="date"]');
  await dates.nth(0).fill(start);
  await dates.nth(1).fill(end);
  await page.locator('.view .btn.primary').filter({ hasText: 'Add holiday' }).click();
  await expect(page.locator('.panel-head button')).toHaveText('Add holiday');
}

async function addTrips(page: Page, count: number) {
  const months = ['03', '04', '05', '06', '07', '08', '09', '10'];
  for (let i = 1; i <= count; i += 1) {
    await addTrip(page, `Trip ${i}`, `2026-${months[i - 1]}-05`, `2026-${months[i - 1]}-12`);
  }
}

test('a phone opens a holiday form at its fields and comes back to its row', async ({ page }) => {
  test.setTimeout(120_000);
  await openHolidayDemo(page);
  await addTrips(page, 6);

  await page.locator('.content').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.getByRole('button', { name: 'Edit' }).last().click();

  const name = page.locator('input[placeholder="e.g. Unity - Mum"]');
  await expect(name).toHaveValue('Trip 6');
  await expectInPane(name);
  await expectInPane(page.locator('.view input[type="date"]').first());

  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('button', { name: 'Save changes' })).toHaveCount(0);
  const editedRow = page.locator('.table-wrap tr').filter({ hasText: 'Trip 6' }).first();
  await expectInPane(editedRow, 0.9);

  // A new trip lands where the sort puts it, not where the form was.
  await addTrip(page, 'October break', '2026-10-20', '2026-10-27');
  const addedRow = page.locator('.table-wrap tr').filter({ hasText: 'October break' }).first();
  await expectInPane(addedRow, 0.9);
});

test('a phone can switch to another trip while a form is already open', async ({ page }) => {
  test.setTimeout(120_000);
  await openHolidayDemo(page);
  await addTrips(page, 6);

  await page.locator('.content').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.getByRole('button', { name: 'Edit' }).last().click();
  await expectInPane(page.locator('input[placeholder="e.g. Unity - Mum"]'));

  // A form is already open: tapping Edit on another row must still bring it back.
  await page.locator('.content').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.getByRole('button', { name: 'Edit' }).first().click();
  const name = page.locator('input[placeholder="e.g. Unity - Mum"]');
  await expect(name).toHaveValue('Trip 1');
  await expectInPane(name);
});

test('a phone sees the cost line it just added to the trip', async ({ page }) => {
  test.setTimeout(120_000);
  await openHolidayDemo(page);
  await addTrips(page, 6);

  await page.locator('.content').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await page.getByRole('button', { name: 'Add cost line' }).last().click();
  const label = page.locator('input[placeholder="e.g. Travel insurance"]');
  await expectInPane(label);
  await label.fill('Airport parking');
  await page.locator('input[placeholder="0.00"]').fill('48.50');
  await page.locator('.view .btn.primary').filter({ hasText: 'Add cost line' }).click();

  await expect(page.getByText('Airport parking added to Trip 6')).toBeVisible();
  const costRow = page.locator('.table-wrap tr').filter({ hasText: 'Airport parking' });
  await expectInPane(costRow, 0.9);
});
