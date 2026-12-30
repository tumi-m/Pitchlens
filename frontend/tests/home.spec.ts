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
  const watch = page.getByRole("button", { name: "Watch the match for me" });
  await expect(watch).toBeInViewport({ ratio: 1 });
  // What follows the tap is said in the same place, not below the screen.
  await watch.click();
  await expect(page.getByText("Enter the access code first.")).toBeInViewport({ ratio: 1 });
  await page.route("**/api/watch?step=*", (r) => (r.request().url().includes("kits")
    ? r.fulfill({ json: { football: true, a: { kit: "yellow", colour: "Yellow" }, b: { kit: "black", colour: "Black" } } })
    : undefined)); // the rest keeps the page waiting
  await page.getByLabel("Access code").fill("let-me-in");
  await watch.click();
  await expect(page.getByRole("progressbar", { name: "Watching" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Stop" })).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(/To tag a moment yourself/)).toHaveCount(0);
  expect(await page.evaluate(() => scrollY)).toBe(0);
});

test("on a phone the video stays in sight above the tagging buttons, which never move under a finger", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: true, needs: null } }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await page.getByText("Name the teams or add a moment yourself").click();
  const goal = page.getByRole("button", { name: "Goal", exact: true });
  await goal.scrollIntoViewIfNeeded();
  await expect(page.locator("video").first()).toBeInViewport({ ratio: 0.9 });
  const at = (await goal.boundingBox())!;
  // As a finger does it: `click()` may scroll the page itself first, which would look like the button moving.
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  expect((await goal.boundingBox())!.y).toBe(at.y);
});

test("a name being typed is never cut off, and its letters never tag anything", async ({ page }) => {
  let on = false;
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: on, needs: null } }));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Turn your match video into highlights" })).toBeVisible();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await page.getByLabel("Team 1").fill("Ro");
  on = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByRole("button", { name: "Watch the match for me" })).toBeVisible();
  await page.keyboard.type("ckets");
  await expect(page.getByLabel("Team 1")).toHaveValue("Rockets");
  await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove (Chance|Save|Skill|Goal)/ })).toHaveCount(0);
});

test("New match in the menu starts again when a match is already open", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reel");
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await page.getByRole("button", { name: "Toggle mobile menu" }).click();
  await page.getByRole("link", { name: "New match", exact: true }).click();
  await expect(page.getByText("Choose match video")).toBeVisible();
  // Nothing is lost: it is listed, and the same video brings it back.
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  await page.goto("/dashboard");
  await expect(page.getByRole("region", { name: "Scores and stats" })).toContainText(/Home1Away0/);
  await expect(page.getByText("No matches yet")).toHaveCount(0);
});

test("a connection that died without a word is noticed", async ({ page }) => {
  test.setTimeout(60_000);
  await page.route("**/api/watch", () => {});
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "could not reach the AI" })).toBeVisible({ timeout: 40_000 });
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

test("an AI account that refuses is named before anyone chooses a video", async ({ page }) => {
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: true, needs: null } }));
  await page.route("**/api/watch/test", (r) => r.fulfill({ json: { works: false, detail: "This site's AI account has no credit left." } }));
  await page.goto("/");
  await expect(page.getByRole("alert").filter({ hasText: "cannot watch matches on this site right now. This site's AI account has no credit left." })).toBeVisible();
});
