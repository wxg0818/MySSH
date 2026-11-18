import type { Locator, Page } from '@playwright/test';

export async function openHostActions(page: Page, name: string): Promise<Locator> {
  const card = page.locator('[data-card]').filter({ has: page.getByTitle(name, { exact: true }) });
  await card.getByRole('button', { name: '主机操作' }).click();
  return card;
}

export async function selectHostAction(page: Page, name: string, action: string): Promise<void> {
  const card = await openHostActions(page, name);
  await card.getByRole('menuitem', { name: action, exact: true }).click();
}

/** Open the standalone file manager from the host's action menu. */
export async function openHostFiles(page: Page, name: string): Promise<void> {
  const card = await openHostActions(page, name);
  await card.getByRole('menuitem', { name: `文件管理 ${name}` }).click();
}
