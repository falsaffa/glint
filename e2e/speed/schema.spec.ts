import { relatedConnection } from '../support/schema.ts';
import { largeDatabase } from '../support/settings.ts';
import { expect, madeUpWord, test } from '../support/test.ts';

/**
 * The longest the screen may take to catch up with the mouse, in milliseconds,
 * as for a dashboard: up to 100 feels instant.
 */
const limits = { typical: 50, slow: 100, slowest: 300 };

/** The most tables a diagram draws, which are those of the large database's shop. */
const most = 150;

for (const how of ['Moving', 'Zooming'] as const) {
  test(`${how} keeps up with the mouse on the largest diagram`, async ({ page, request }, info) => {
    const id = await relatedConnection(request, `Shop records ${madeUpWord()}`, largeDatabase);
    await page.goto(`/schema/${id}`);
    await page.getByRole('combobox', { name: 'Only these schemas' }).click();
    await page.getByRole('option', { name: 'shop' }).click();
    await expect(page.locator('.glint-diagram-table')).toHaveCount(most);
    await page.keyboard.press('Escape');

    const area = (await page.locator('.glint-diagram').boundingBox())!;
    const [x, y] = [area.x + area.width / 2, area.y + 12];
    await page.mouse.move(x, y);
    await page.evaluate((event) => {
      const delays: number[] = [];
      let movedAt: number | null = null;
      window.addEventListener(event, ({ timeStamp }) => (movedAt ??= timeStamp), { capture: true, passive: true });
      new MutationObserver(() => {
        const from = movedAt;
        movedAt = null;
        if (from === null) {
          return;
        }
        // A message sent in a frame arrives once that frame has been laid out and drawn.
        requestAnimationFrame(() => {
          const { port1, port2 } = new MessageChannel();
          port1.onmessage = () => delays.push(performance.now() - from);
          port2.postMessage(null);
        });
      }).observe(document.querySelector('.react-flow__viewport')!, { attributes: true, attributeFilter: ['style'] });
      Object.assign(window, { delays });
    }, how === 'Moving' ? 'pointermove' : 'wheel');

    const steps = 120;
    if (how === 'Moving') {
      await page.mouse.down();
      for (let i = 1; i <= steps; i++) {
        const turn = Math.sin((i / steps) * Math.PI * 3);
        await page.mouse.move(x + turn * 260, y + Math.abs(turn) * 160);
      }
      await page.mouse.up();
    } else {
      await page.keyboard.down('Control');
      for (let i = 1; i <= steps; i++) {
        // In and out, past where boxes change between their names and their columns.
        await page.mouse.wheel(0, i % 60 < 30 ? -60 : 60);
      }
      await page.keyboard.up('Control');
    }

    const delays = await page.evaluate(() => (window as unknown as { delays: number[] }).delays);
    const sorted = [...delays].sort((a, b) => a - b);
    const at = (share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!);
    const result = { count: sorted.length, typical: at(0.5), slow: at(0.95), slowest: at(1) };
    info.annotations.push({ type: 'delays in milliseconds', description: JSON.stringify(result) });
    expect(result.count, 'most movements should be seen on the screen').toBeGreaterThan(steps / 4);
    expect(result.typical, 'half of the movements').toBeLessThanOrEqual(limits.typical);
    expect(result.slow, '95 in 100 movements').toBeLessThanOrEqual(limits.slow);
    expect(result.slowest, 'every movement').toBeLessThanOrEqual(limits.slowest);
  });
}
