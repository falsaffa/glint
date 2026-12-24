import type { Page } from '@playwright/test';

/** Clicks a switch that has no text beside it where a person would: on what's drawn, which covers the input itself. */
export async function clickSwitch(page: Page, name: string) {
  await page
    .locator('label')
    .filter({ has: page.getByRole('switch', { name, exact: true }) })
    .click();
}
