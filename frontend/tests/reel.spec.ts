import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";

const VIDEO = path.join(__dirname, "fixtures/reel.mp4");

async function open(page: Page) {
  await page.goto("/reel");
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeEnabled();
}
async function goTo(page: Page, t: number) {
  await page.getByLabel("Position in the match").fill(String(t));
  await expect.poll(() => page.locator("video").first().evaluate((v: HTMLVideoElement) => !v.seeking && v.currentTime)).toBeCloseTo(t, 0);
}

test("tag goals on a phone and get a highlights video with sound, without any upload", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 780 });
  const sent: string[] = [];
  page.on("request", (r) => { if (r.method() !== "GET") sent.push(r.url()); });
  await open(page);
  await page.getByLabel("Team 1").fill("Reds");
  await page.getByLabel("Team 2").fill("Mint");
  await goTo(page, 10);
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await goTo(page, 30);
  await page.getByRole("button", { name: "Mint", exact: true }).click();
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("reel-score")).toHaveText("1–1");
  await page.getByLabel(/Player for Goal at 0:30/).fill("Sipho");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

  // 1–15 s and 21–35 s.
  await page.getByRole("button", { name: /Make highlights \(0:28\)/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 90_000 });
  const made = page.getByLabel("Your highlights");
  await expect.poll(() => made.evaluate((v: HTMLVideoElement) => v.duration)).toBeCloseTo(28, 0);
  await expect(page.getByText(/No sound/)).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Save/ }).click()]);
  expect(download.suggestedFilename()).toBe("Reds-vs-Mint-highlights.mp4");
  expect(fs.statSync(await download.path()).size).toBeGreaterThan(50_000);
  if (process.env.REEL_OUT) await download.saveAs(process.env.REEL_OUT);
  expect(sent).toEqual([]);

  // The video on screen no longer matches once a tag goes.
  await page.getByRole("button", { name: "Remove Goal at 0:10" }).click();
  await expect(page.getByText(/You changed the tags/)).toBeVisible();
});

test("the original-quality version, and tags that come back with the same file", async ({ page }) => {
  await open(page);
  await goTo(page, 20);
  await page.getByRole("button", { name: "Skill", exact: true }).click();
  await page.getByRole("button", { name: /Original quality/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible();
  // Starts on the whole picture at or before 11 s, so it may be a little longer than 14 s.
  const seconds = await page.getByLabel("Your highlights").evaluate(async (v: HTMLVideoElement) => {
    if (!v.duration) await new Promise((done) => v.addEventListener("loadedmetadata", done, { once: true }));
    return v.duration;
  });
  expect(seconds).toBeGreaterThanOrEqual(13.8);
  expect(seconds).toBeLessThan(18.5);

  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByText("Skill 0:20")).toBeVisible();
});

test("a file that is not a video says so", async ({ page }) => {
  await page.goto("/reel");
  await page.getByLabel("Match video").setInputFiles({ name: "notes.mp4", mimeType: "video/mp4", buffer: Buffer.from("not a video") });
  await expect(page.getByRole("alert").filter({ hasText: "cannot play this video" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeDisabled();
});

test("choosing another video while one plays leaves a working play button", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await page.getByLabel("Match video").setInputFiles({ name: "second.mp4", mimeType: "video/mp4", buffer: fs.readFileSync(VIDEO) });
  await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(() => page.locator("video").first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.2);
});
