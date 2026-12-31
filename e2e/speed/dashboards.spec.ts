import type { Page, TestInfo } from '@playwright/test';

import { expect, samples, test } from '../support/test.ts';

/** The most a dashboard holds. */
const most = 50;

/**
 * The longest the screen may take to catch up with the mouse, in milliseconds.
 * Up to 100 feels instant. When these were set, in December 2026, moving took
 * about 25, resizing up to 40, and picking a chart up 150. Typical was 50 until
 * GitHub ran these too, on a slower computer, where resizing took about 70.
 */
const limits = { typical: 100, slow: 100, slowest: 300 };

/** Times how long after each movement of the mouse the dragged item has followed it on the screen. */
async function watchDrag(page: Page, label: string) {
  await page.evaluate((name) => {
    const item = document.querySelector(`[aria-label="${name}"]`)!.closest('[data-grid-item]')!;
    const delays: number[] = [];
    let movedAt: number | null = null;
    window.addEventListener('pointermove', (event) => (movedAt ??= event.timeStamp), { capture: true });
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
    }).observe(item, { attributes: true, attributeFilter: ['style'] });
    Object.assign(window, { delays });
  }, label);
}

/** The times, which the report shows too. */
async function dragDelays(page: Page, info: TestInfo) {
  const delays = await page.evaluate(() => (window as unknown as { delays: number[] }).delays);
  const sorted = [...delays].sort((a, b) => a - b);
  const at = (share: number) => Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))]!);
  const result = { count: sorted.length, typical: at(0.5), slow: at(0.95), slowest: at(1) };
  info.annotations.push({ type: 'delays in milliseconds', description: JSON.stringify(result) });
  return result;
}

for (const kind of ['Move', 'Resize'] as const) {
  test(`${kind} keeps up with the mouse on the busiest dashboard`, async ({ page, data }, info) => {
    const kinds = [samples.bars, samples.line, samples.table];
    const charts = Object.fromEntries(Array.from({ length: most }, (_, i) => [`Chart ${i + 1}`, kinds[i % 3]!]));
    const texts = Array.from({ length: most }, (_, i) => `## Text ${i + 1}\n\nSome **notes**:\n\n- one\n- two`);
    const dashboard = await data.dashboard('Busy', charts, texts);
    await page.goto(`/dashboards/${dashboard.id}`);
    await expect(page.getByRole('region', { name: /^Chart/ })).toHaveCount(most);
    await expect(page.getByRole('group', { name: /^Text/ })).toHaveCount(most);
    await expect(page.getByLabel(/^Loading/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();

    const handle = page.getByRole('button', { name: `${kind} Chart 1`, exact: true });
    const box = (await handle.boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await watchDrag(page, 'Chart 1');
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Across and down, there and back, so that everything below is pushed around.
    const steps = 120;
    for (let i = 1; i <= steps; i++) {
      const turn = Math.sin((i / steps) * Math.PI * 3);
      await page.mouse.move(x + turn * 260, y + Math.abs(turn) * 160);
    }
    await page.mouse.move(x + 200, y + 100);
    await page.mouse.up();
    await expect(page.getByTestId('landing-shadow')).toHaveCount(0);
    const delays = await dragDelays(page, info);
    expect(delays.count, 'most movements should be seen on the screen').toBeGreaterThan(steps / 2);
    expect(delays.typical, 'half of the movements').toBeLessThanOrEqual(limits.typical);
    expect(delays.slow, '95 in 100 movements').toBeLessThanOrEqual(limits.slow);
    expect(delays.slowest, 'every movement, and picking it up').toBeLessThanOrEqual(limits.slowest);
  });
}
