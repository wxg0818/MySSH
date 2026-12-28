import { expect, test } from '@playwright/test';

// Collapse is manual and sticky across a reload (tech-gui.md §2, Stage 1.1). Off
// Tauri the choice rides the localStorage mirror the ui store keeps, so a plain
// browser reload is a faithful stand-in for an app restart.
test('sidebar collapse persists across reload', async ({ page }) => {
  await page.goto('/');

  const collapse = page.getByRole('button', { name: 'Collapse sidebar' });
  await expect(collapse).toBeVisible();
  await collapse.click();

  // Collapsing swaps the header affordance to Expand.
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toHaveCount(0);
  const logo = page.locator('aside').getByRole('img', { name: 'MySSH', exact: true });
  await expect(logo).toBeInViewport();

  await page.reload();

  // Sticky: still collapsed after the reload.
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toHaveCount(0);
  await expect(logo).toBeInViewport();
});

// The chord is a first-class collapse path (tech-gui.md §2), so prove it is wired,
// not just the header button.
test('the ⌘B / Ctrl+B chord toggles collapse', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

  await page.keyboard.press('Control+b');
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();

  await page.keyboard.press('Control+b');
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
});

test('sidebar navigation glides a fluid highlight pill between entries and hides it on Settings', async ({ page }) => {
  await page.goto('/');

  const pill = page.locator('[data-sidebar-fluid-pill]');
  await expect(pill).toBeVisible();
  const initialTransform = await pill.evaluate((el) => getComputedStyle(el).transform);

  await page.getByRole('button', { name: 'Snippets', exact: true }).click();
  await expect
    .poll(() => pill.evaluate((el) => getComputedStyle(el).transform))
    .not.toBe(initialTransform);

  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect
    .poll(() => pill.evaluate((el) => getComputedStyle(el).opacity))
    .toBe('0');

  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await expect
    .poll(() => pill.evaluate((el) => getComputedStyle(el).opacity))
    .toBe('1');
});
