import { test, expect } from "@playwright/test";

test("home page detection boxes stay on their players", async ({ page }) => {
  await page.goto("/");
  const pitch = page.locator('svg:has(rect[stroke="#4ade80"])');
  await expect(pitch.locator('rect[stroke="#4ade80"]')).toHaveCount(3);

  // Players drift on 6 to 9 second loops, so sample across one of them.
  for (let i = 0; i < 6; i++) {
    await page.waitForTimeout(900);
    const gaps = await pitch.evaluate((svg) => {
      const centre = (el: Element) => {
        const b = el.getBoundingClientRect();
        return [b.x + b.width / 2, b.y + b.height / 2];
      };
      const players = Array.from(svg.querySelectorAll('circle[fill="#f87171"]')).map(centre);
      return Array.from(svg.querySelectorAll('rect[stroke="#4ade80"]')).map((box) => {
        const [x, y] = centre(box);
        return Math.min(...players.map(([px, py]) => Math.hypot(px - x, py - y)));
      });
    });
    for (const gap of gaps) expect(gap).toBeLessThan(1);
  }
});
