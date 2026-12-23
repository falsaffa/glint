import { expect, type Locator } from '@playwright/test';

/**
 * Opens a menu and chooses an item, once the menu has stopped moving, as a
 * person would. Playwright scrolls the page if what it's clicking still moves,
 * and a menu closes when its button is scrolled out of view.
 */
export async function chooseFromMenu(button: Locator, name: string) {
  await button.click();
  const item = button.page().getByRole('menuitem', { name });
  await expect(item).toBeVisible();
  await button.evaluate(async (element) => {
    const menu = document.querySelector('[role="menu"]');
    const moving = [element, menu].flatMap((part) => part?.getAnimations() ?? []);
    await Promise.allSettled(moving.map((animation) => animation.finished));
    // The menu follows its button a frame later.
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await item.click();
}
