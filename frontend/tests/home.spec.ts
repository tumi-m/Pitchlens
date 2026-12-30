import path from "node:path";
import { test, expect } from "@playwright/test";

const VIDEO = path.join(__dirname, "fixtures/reel.mp4");

test("the front page is where a match starts: choose the video, tap once", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: true, needs: null } }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
  const choose = (await page.getByText("Choose match video").boundingBox())!;
  expect(choose.y + choose.height).toBeLessThan(664);
  await expect(page.getByText("Example of what you get")).toBeVisible();
  await expect(page.getByText(/^Updated \d+ \w+ 20\d\d$/)).toBeVisible();

  await page.getByLabel("Match video").setInputFiles(VIDEO);
  const watch = page.getByRole("button", { name: "Watch the match for me" });
  await expect(watch).toBeInViewport({ ratio: 1 });
  // One thing to do. Nothing else looks like work, and the front page is out of the way.
  for (const name of ["Goal", "Make highlights"]) await expect(page.getByRole("button", { name, exact: true })).toBeHidden();
  await expect(page.getByLabel("Team 1")).toBeHidden();
  await expect(page.getByText("Example of what you get")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
});

test("on a laptop the one button is in sight beside the video", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 620 });
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: true, needs: null } }));
  await page.goto("/");
  await expect(page.getByText("Choose match video")).toBeInViewport({ ratio: 1 });
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByRole("button", { name: "Watch the match for me" })).toBeInViewport({ ratio: 1 });
});

test("a site that cannot be asked about its AI says so instead of only offering tagging", async ({ page }) => {
  let blocked = true;
  await page.route("**/api/watch", (r) => (blocked ? r.fulfill({ status: 403, headers: { "x-vercel-mitigated": "challenge" }, body: "<html>" }) : r.fulfill({ json: { available: true, needs: null } })));
  await page.goto("/");
  const said = page.getByRole("alert").filter({ hasText: "could not reach the AI" });
  await expect(said).toBeVisible();
  blocked = false;
  await said.getByRole("button", { name: "Load again" }).click();
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
  await expect(said).toHaveCount(0);
});

test("switching the AI on in another tab reaches a page that is already open", async ({ page }) => {
  let on = false;
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: on, needs: on ? null : "ANTHROPIC_API_KEY" } }));
  await page.goto("/");
  await expect(page.getByText(/For the owner: set ANTHROPIC_API_KEY/)).toBeVisible();
  on = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
});

test("the tracking page points whoever wants the score to the AI", async ({ page }) => {
  await page.goto("/upload");
  await page.getByRole("link", { name: /Want the score, stats and highlights/ }).click();
  await expect(page).toHaveURL(/\/reel$/);
});
