import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import fs from "node:fs";
import { clipsFor, shareSeconds, type Moment } from "../lib/reel/reel";

const VIDEO = path.join(__dirname, "fixtures/reel.mp4");

async function open(page: Page, video = VIDEO) {
  await page.goto("/reel");
  await page.getByLabel("Match video").setInputFiles(video);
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
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "1"]);
  await page.getByLabel(/Player for Goal at 0:30/).fill("Sipho");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

  // 1–15 s and 21–35 s, two slow replays and the cards.
  await page.getByRole("button", { name: "Make highlights (0:50)" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 90_000 });
  const made = page.getByLabel("Your highlights");
  // The clips, plus a card at each end and a slow replay of each goal.
  const goal = (t: number): Moment => ({ id: String(t), kind: "goal", side: 0, t, player: "" });
  const planned = shareSeconds(clipsFor([goal(10), goal(30)], 40));
  expect(planned).toBeCloseTo(1.6 + 28 + 2 * 9 + 3, 5);
  await expect.poll(() => made.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(0);
  expect(Math.abs((await made.evaluate((v: HTMLVideoElement) => v.duration)) - planned)).toBeLessThan(0.3);
  // Sound packets play back to back: only sound as long as the picture keeps the two together.
  const heard = await made.evaluate(async (v: HTMLVideoElement) => {
    const bytes = await (await fetch(v.src)).arrayBuffer();
    const sound = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(bytes);
    const data = sound.getChannelData(0);
    const loudest = (from: number, to: number) => {
      let top = 0;
      for (let i = Math.round(from * sound.sampleRate); i < to * sound.sampleRate; i++) top = Math.max(top, Math.abs(data[i]));
      return top;
    };
    return { seconds: sound.duration, card: loudest(0.1, 1.5), clip: loudest(2, 15), replay: loudest(15.7, 24.5), next: loudest(25, 38) };
  });
  expect(Math.abs(heard.seconds - planned)).toBeLessThan(0.1);
  expect(heard.card).toBeLessThan(0.001);
  expect(heard.replay).toBeLessThan(0.001);
  expect(heard.clip).toBeGreaterThan(0.01);
  expect(heard.next).toBeGreaterThan(0.01);
  await expect(page.getByText(/No sound/)).toHaveCount(0);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: /Save/ }).click()]);
  expect(download.suggestedFilename()).toBe("Reds-vs-Mint-highlights.mp4");
  expect(fs.statSync(await download.path()).size).toBeGreaterThan(50_000);
  if (process.env.REEL_OUT) await download.saveAs(process.env.REEL_OUT);
  expect(sent).toEqual([]);

  // The video on screen no longer matches once a tag goes.
  await page.getByRole("button", { name: "Remove Goal at 0:10" }).click();
  await expect(page.getByText(/from before your last changes/)).toBeVisible();
});

/** The finished video's length, how long its sound is, and how loud that is per half second. */
async function listen(page: Page) {
  const made = page.getByLabel("Your highlights");
  await expect(made).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => made.evaluate((v: HTMLVideoElement) => v.duration)).toBeGreaterThan(0);
  return made.evaluate(async (v: HTMLVideoElement) => {
    const bytes = await (await fetch(v.src)).arrayBuffer();
    const sound = await new OfflineAudioContext(1, 48000, 48000).decodeAudioData(bytes);
    const data = sound.getChannelData(0);
    const half = sound.sampleRate / 2;
    const loud = Array.from({ length: Math.floor(data.length / half) }, (_, i) =>
      data.subarray(i * half, (i + 1) * half).reduce((top, x) => Math.max(top, Math.abs(x)), 0));
    return { seconds: v.duration, sound: sound.duration, channels: sound.numberOfChannels, loud };
  });
}

test("surround sound is kept, and is silent under the cards and the replay", async ({ page }) => {
  await open(page, path.join(__dirname, "fixtures/reel-surround.mp4"));
  await goTo(page, 4);
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  // 8 s of match, a replay of 1–5.5 s and the cards.
  await page.getByRole("button", { name: "Make highlights (0:21)" }).click();
  const { seconds, sound, channels, loud } = await listen(page);
  expect(channels).toBe(6);
  expect(Math.abs(seconds - 21.6)).toBeLessThan(0.3);
  expect(Math.abs(sound - 21.6)).toBeLessThan(0.1);
  expect(Math.max(...loud.slice(0, 3), ...loud.slice(20))).toBeLessThan(0.001);
  expect(Math.min(...loud.slice(4, 19))).toBeGreaterThan(0.01);
  await expect(page.getByText(/No sound/)).toHaveCount(0);
});

test("sound that cannot pause is kept, without cards or replays, and the page says so", async ({ page }) => {
  await open(page, path.join(__dirname, "fixtures/reel-vorbis.webm"));
  await goTo(page, 4);
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await expect(page.getByText(/no opening or closing card and no replays/)).toBeVisible();
  await expect(page.getByLabel("Slow-motion replays of goals")).toHaveCount(0);
  await page.getByRole("button", { name: "Make highlights (0:08)" }).click();
  const { seconds, sound, loud } = await listen(page);
  expect(Math.abs(seconds - 8)).toBeLessThan(0.3);
  expect(Math.abs(sound - 8)).toBeLessThan(0.3);
  expect(Math.min(...loud.slice(1, 15))).toBeGreaterThan(0.01);
  await expect(page.getByText(/No sound/)).toHaveCount(0);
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

test("a team's colour comes back with the same file", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole("button", { name: "Colour for Home, now Red" }).click();
  const palette = page.getByRole("group", { name: "Colours for Home" });
  await expect(palette.getByRole("button", { name: "Red" })).toHaveAttribute("aria-pressed", "true");
  for (const box of await palette.getByRole("button").evaluateAll((all) => all.map((b) => b.getBoundingClientRect().toJSON()))) {
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  // Opened with the mouse, nothing in it has the focus: Escape closes it all the same.
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await page.getByRole("button", { name: "Colour for Home, now Red" }).press("Enter");
  await palette.getByRole("button", { name: "Red" }).focus();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Colour for Home, now Red" })).toBeFocused();
  await page.getByRole("button", { name: "Colour for Home, now Red" }).click();
  await palette.getByRole("button", { name: "Yellow" }).click();
  await expect(palette).toHaveCount(0);

  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByRole("button", { name: "Colour for Home, now Yellow" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Colour for Away, now Blue" })).toBeVisible();
});

test("dots on the timeline go to the build-up, and leave the slider free to drag", async ({ page }) => {
  await open(page);
  const time = () => page.locator("video").first().evaluate((v: HTMLVideoElement) => v.currentTime);
  await goTo(page, 20);
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await goTo(page, 21);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await goTo(page, 35);
  await page.getByRole("button", { name: "Go to Save at 0:21" }).click();
  await expect.poll(time).toBeCloseTo(12, 1);
  await page.getByRole("button", { name: "Go to Goal at 0:20" }).click();
  await expect.poll(time).toBeCloseTo(11, 1);

  // The dot stands over the slider's thumb, and a drag along the line passes under it.
  await goTo(page, 20);
  const slider = (await page.getByLabel("Position in the match").boundingBox())!;
  const dot = (await page.getByRole("button", { name: "Go to Goal at 0:20" }).boundingBox())!;
  const middle = slider.y + slider.height / 2;
  expect(Math.abs(dot.x + dot.width / 2 - (slider.x + slider.width / 2))).toBeLessThan(2);
  await page.mouse.move(slider.x + slider.width / 2, middle);
  await page.mouse.down();
  await page.mouse.move(slider.x + slider.width * 0.75, middle, { steps: 5 });
  await page.mouse.up();
  await expect.poll(time).toBeGreaterThan(28);
});

test("a laptop's keys tag, skip and play, but not while typing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const time = () => page.locator("video").first().evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect(page.getByText(/^Keys: Space plays/)).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect.poll(time).toBeCloseTo(30, 1);
  await page.keyboard.press("ArrowLeft");
  await expect.poll(time).toBeCloseTo(20, 1);
  await page.keyboard.press("2");
  await page.keyboard.press("g");
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
  await expect(page.getByRole("status").filter({ hasText: "Goal for Away at 0:20" })).toBeVisible();

  const player = page.getByLabel("Player for Goal at 0:20");
  await player.click();
  await page.keyboard.type("Gogo S 1");
  await expect(player).toHaveValue("Gogo S 1");
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);

  // Space after a mouse click plays; it does not press the clicked button again.
  await page.getByRole("button", { name: "Chance", exact: true }).click();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Tagged moments" }).getByRole("listitem")).toHaveCount(2);
  // Reached with Tab, a button still answers to Space itself.
  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Skill", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("list", { name: "Tagged moments" }).getByRole("listitem")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
});

test("a goal tagged when the video has played to its end is not after that end", async ({ page }) => {
  await open(page);
  // Some files end between two hundredths of a second.
  await page.locator("video").first().evaluate((v: HTMLVideoElement) => Object.defineProperty(v, "currentTime", { get: () => 39.986653, set() {} }));
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await expect.poll(() => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("pitchlens-reels")!) as Record<string, { moments: Moment[] }>)[0].moments[0]?.t)).toBe(39.98);
});

test("a poster to save once there is a goal, and a shorter reel without replays", async ({ page }) => {
  await open(page);
  await goTo(page, 20);
  await page.getByRole("button", { name: "Chance", exact: true }).click();
  await expect(page.getByRole("button", { name: "Make highlights (0:18)" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save match poster" })).toHaveCount(0);
  await page.getByRole("button", { name: "Goal", exact: true }).click();
  await expect(page.getByRole("button", { name: "Make highlights (0:27)" })).toBeVisible();
  await page.getByLabel("Slow-motion replays of goals").uncheck();
  await expect(page.getByRole("button", { name: "Make highlights (0:18)" })).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Save match poster" }).click()]);
  expect(download.suggestedFilename()).toBe("Home-vs-Away-poster.png");
  const png = fs.readFileSync(await download.path());
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect(png.length).toBeGreaterThan(20_000);

  // Without replays the video really is that short.
  await page.getByRole("button", { name: "Make highlights (0:18)" }).click();
  const made = page.getByLabel("Your highlights");
  await expect(made).toBeVisible({ timeout: 45_000 });
  await expect.poll(() => made.evaluate((v: HTMLVideoElement) => v.duration)).toBeCloseTo(18.6, 0);
});

test("goal minutes count from the kick-off, which comes back with the same file", async ({ page }) => {
  await open(page);
  // At the very start there is nothing to move.
  await page.getByRole("button", { name: "Kick-off is here" }).click();
  await expect(page.getByText(/already count from the start/)).toBeVisible();
  await goTo(page, 12);
  await page.getByRole("button", { name: "Kick-off is here" }).click();
  await expect(page.getByRole("button", { name: "Kick-off at 0:12" })).toBeVisible();
  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await page.getByRole("button", { name: "Kick-off at 0:12" }).click();
  await expect.poll(() => page.locator("video").first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(12, 0);
  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.getByRole("button", { name: "Kick-off is here" })).toBeVisible();
});
