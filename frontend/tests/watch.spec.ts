import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const VIDEO = path.join(__dirname, "fixtures/reel.mp4");
/** 400 seconds of nothing: long enough for more than one stretch. */
const LONG = path.join(__dirname, "fixtures/long.mp4");
type Answers = { stretch?: unknown | ((from: number) => unknown); look?: (hint: string) => unknown; fail?: (step: string, n: number, from: number) => { status: number; code: string; detail?: string; wait?: number } | null };

/** The site's AI route, answered here. Returns what was asked, in order. */
async function ai(page: Page, answers: Answers = {}) {
  const asked: { step: string; from: number; code: string | null; pictures: number }[] = [];
  await page.route("**/api/watch*", async (route) => {
    const request = route.request();
    if (request.url().includes("?answer=")) return route.fulfill({ status: 404, json: { detail: "This question has not been asked.", code: "unknown" } });
    if (request.method() === "GET") return route.fulfill({ json: { available: true } });
    const step = new URL(request.url()).searchParams.get("step")!;
    const body = request.postDataBuffer()!.toString("latin1");
    const from = Number(/name="times"\r\n\r\n\[([\d.]+)/.exec(body)?.[1]);
    asked.push({ step, from, code: await request.headerValue("x-pitchlens-access"), pictures: body.split('name="picture"').length - 1 });
    const failure = answers.fail?.(step, asked.filter((a) => a.step === step).length, from);
    if (failure) return route.fulfill({ status: failure.status, json: { detail: failure.detail ?? "The AI is busy.", code: failure.code, wait: failure.wait } });
    const hint = /name="hint"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? "";
    if (step === "kits") return route.fulfill({ json: { football: true, a: { kit: "yellow shirts", colour: "Yellow" }, b: { kit: "black shirts", colour: "Black" } } });
    if (step === "stretch")
      return route.fulfill({ json: (typeof answers.stretch === "function" ? await answers.stretch(from) : answers.stretch) ?? {
        events: [{ t: 20, kind: "goal", team: "B", note: "ball in the net" }, { t: 5, kind: "corner", team: "A", note: "taken from the flag" }],
        ball: [{ from: 0, to: 24, team: "A" }, { from: 24, to: 500, team: "B" }],
      } });
    return route.fulfill({ json: (await answers.look?.(hint)) ?? { what: "goal", t: 20, team: "B", sure: true } });
  });
  return asked;
}
async function start(page: Page, before?: () => Promise<void>, video: string | { name: string; mimeType: string; buffer: Buffer } = VIDEO) {
  await page.goto("/reel");
  await expect(page.getByText(/AI watches the match/)).toBeVisible();
  await page.getByLabel("Match video").setInputFiles(video);
  await before?.();
  await page.getByLabel("Access code").fill("let-me-in");
  await page.getByRole("button", { name: "Watch the match for me" }).click();
}

/** Names and tags can be given before the AI watches, but wait folded away. */
const unfold = (page: Page) => page.getByText("Name the teams or add a moment yourself").click();

test("one tap: score, stats and highlights arrive without tagging anything", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const asked = await ai(page);
  await start(page);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
  // Named after what they wear: who is at home cannot be seen.
  await expect(page.getByLabel("Team 1")).toHaveValue("Yellow");
  await expect(page.getByLabel("Team 2")).toHaveValue("Black");
  const stats = page.getByRole("region", { name: "Match stats" });
  await expect(stats).toContainText("1Corners0");
  await expect(stats).toContainText("0Shots1");
  await expect(stats).toContainText(/Counted by AI/);
  expect(asked.map((a) => a.step)).toEqual(expect.arrayContaining(["kits", "stretch", "look"]));
  expect(asked.every((a) => a.code === "let-me-in" && a.pictures > 0 && a.pictures <= 60)).toBe(true);
  // The tagging buttons are out of the way, and the page fits the phone.
  await expect(page.getByRole("button", { name: "Skill", exact: true })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  // Correcting the list corrects the numbers, and all of it survives a reload without paying again.
  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(stats).toContainText("0Shots1");
  await expect(page.getByRole("button", { name: "Watch the match for me" })).toHaveCount(0);
  // The highlights are made again too: a video does not survive a reload.
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  const before = asked.length;
  await page.getByRole("button", { name: /Remove Goal/ }).click();
  await expect(stats).toContainText("0Shots0");
  expect(asked).toHaveLength(before);
});

test("with the code on this device, choosing the video is all there is to do", async ({ page }) => {
  await ai(page);
  await page.addInitScript(() => localStorage.setItem("pitchlens-vision-access", "let-me-in"));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
});

for (const from of ["/", "/upload"])
  test(`a video chosen on ${from} before the page's code has arrived is not lost`, async ({ page }) => {
    await ai(page);
    // A slow line: the page can be seen and tapped, and its code comes later.
    let arrive = () => {};
    const code = new Promise<void>((done) => { arrive = done; });
    await page.route("**/_next/static/chunks/**", async (route) => { await code; await route.continue(); });
    await page.goto(from, { waitUntil: "commit" });
    await page.getByLabel("Match video").first().setInputFiles(VIDEO);
    arrive();
    if (from === "/") await expect(page.getByRole("button", { name: "Watch the match for me" })).toBeVisible({ timeout: 15_000 });
    else await expect(page.getByText("reel.mp4").first()).toBeVisible({ timeout: 15_000 });
  });

/** The part that reads videos: the only files that come after the page's own, named by a number and a dot. */
const READER = /_next\/static\/chunks\/\w+\.[0-9a-f]+\.js/;
const GONE = { status: 403, contentType: "text/html", body: "<html>" };
const noReader = (page: Page) => page.getByRole("alert").filter({ hasText: "The part of this page that reads videos has not arrived." });

test("the part that reads videos comes before a video is chosen, so a line that breaks then does no harm", async ({ page }) => {
  await ai(page);
  const read = page.waitForResponse(READER);
  await page.goto("/reel");
  await read;
  await page.waitForLoadState("networkidle");
  await page.route(READER, (r) => r.abort());
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await page.getByLabel("Access code").fill("let-me-in");
  await page.getByRole("button", { name: "Watch the match for me" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 40_000 });
});

test("the part that reads videos is asked for again when it is lost on the way", async ({ page }) => {
  await ai(page);
  let left = 6;
  await page.route(READER, (r) => (left-- > 0 ? r.fulfill(GONE) : r.continue()));
  await start(page);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 40_000 });
  expect(left).toBeLessThan(0);
});

test("the part that reads videos is named when it never arrives, and another tap works once the line is back", async ({ page }) => {
  const asked = await ai(page);
  let gone = true;
  await page.route(READER, (r) => (gone ? r.fulfill(GONE) : r.continue()));
  await start(page);
  await expect(noReader(page)).toBeVisible({ timeout: 40_000 });
  expect(asked).toHaveLength(0);
  gone = false;
  await page.getByRole("button", { name: "Watch the match for me" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 40_000 });
  await expect(noReader(page)).toHaveCount(0);
});

test("when the part that reads videos goes silent on the way, the page does not wait for ever", async ({ page }) => {
  await page.clock.install();
  await ai(page);
  await page.route(READER, () => {});
  await start(page);
  await expect(page.getByText("Getting ready").first()).toBeVisible();
  await page.clock.fastForward(46_000);
  await expect(noReader(page)).toBeVisible();
});

test("Cancel works while the part that reads videos is still on its way", async ({ page }) => {
  await ai(page);
  await page.route(READER, () => {});
  await page.goto("/reel");
  await expect(page.getByText(/AI watches the match/)).toBeVisible();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await unfold(page);
  await page.getByRole("button", { name: /^Goal/ }).first().click();
  await page.getByRole("button", { name: /^Make highlights/ }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("button", { name: /^Make highlights/ })).toBeVisible({ timeout: 2000 });
  await expect(page.getByText(/Making your highlights/)).toHaveCount(0);
});

test("without the AI, a lost reader is said out loud, and forgotten once it works", async ({ page }) => {
  let gone = true;
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: false, needs: null } }));
  await page.route(READER, (r) => (gone ? r.fulfill(GONE) : r.continue()));
  await page.goto("/reel");
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(noReader(page)).toBeVisible({ timeout: 40_000 });
  gone = false;
  await page.getByRole("button", { name: /loud moments/ }).click();
  await expect(noReader(page)).toHaveCount(0);
  await expect(page.getByText(/Found \d+ loud moment|No moment was much louder/)).toBeVisible({ timeout: 20_000 });
});

test("an answer that takes long, or whose connection breaks, is fetched and not asked for again", async ({ page }) => {
  const asked = await ai(page);
  const names: string[] = [];
  let slow = true;
  await page.route("**/api/watch?step=*", async (route) => {
    const step = new URL(route.request().url()).searchParams.get("step");
    asked.push({ step: step!, from: 0, code: null, pictures: 0 });
    // The first question is taken and answered later; from the second on the line breaks once the pictures are there.
    return step === "kits" ? route.fulfill({ status: 202, json: { working: true } }) : route.abort("connectionreset");
  });
  await page.route("**/api/watch?answer=*", async (route) => {
    const name = new URL(route.request().url()).searchParams.get("answer")!;
    if (slow && !names.length) {
      slow = false;
      return route.fulfill({ status: 202, json: { working: true } });
    }
    if (!names.includes(name)) names.push(name);
    const n = names.indexOf(name);
    return route.fulfill({ json: [
      { football: true, a: { kit: "yellow shirts", colour: "Yellow" }, b: { kit: "black shirts", colour: "Black" } },
      { events: [{ t: 20, kind: "goal", team: "B", note: "ball in the net" }], ball: [] },
      { what: "goal", t: 20, team: "B", sure: true },
    ][n] });
  });
  await start(page);
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"], { timeout: 45_000 });
  expect(asked.map((a) => a.step)).toEqual(["kits", "stretch", "look"]);
  expect(names.every((n) => /^[0-9a-f]{64}$/.test(n))).toBe(true);
});

test("a goal the AI is not sure of holds nothing up: the highlights come at once, and again with the score", async ({ page }) => {
  await ai(page, { look: () => ({ what: "goal", t: 20, team: "A", sure: false }) });
  await start(page);
  const check = page.getByRole("region", { name: "Check the clips" });
  await expect(check).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(check).toBeVisible();
  await expect(page.getByRole("button", { name: /poster/i })).toHaveCount(0);
  await check.getByRole("button", { name: "Goal Yellow" }).click();
  await expect(page.getByText("Making your highlights…")).toBeVisible();
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

const UNSURE = { stretch: { events: [{ t: 5, kind: "goal", team: "A", note: "x" }, { t: 20, kind: "goal", team: "B", note: "x" }], ball: [] }, look: (hint: string) => ({ what: "goal", t: /^5 s/.test(hint) ? 5 : 20, team: /^5 s/.test(hint) ? "A" : "B", sure: /^5 s/.test(hint) }) };

for (const how of ["in the list", "by removing it"])
  test(`the highlights get the score too when the last question is settled ${how}`, async ({ page }) => {
    await ai(page, UNSURE);
    await start(page);
    await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/Answer the question and they get the score too/)).toBeVisible();
    if (how === "in the list") {
      await page.getByRole("button", { name: /^Found 0:20/ }).click();
      const row = page.getByRole("group", { name: /Change Found/ });
      await row.getByRole("button", { name: "Goal" }).click();
      await row.getByRole("button", { name: "Black" }).click();
    } else await page.getByRole("button", { name: /Remove/ }).last().click();
    await expect(page.getByText("Your highlights are ready.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/from before your last changes/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: /poster/i })).toBeVisible();
  });

test("an answer while the highlights are being made starts them again at once, and the old video stays until the new one is there", async ({ page }) => {
  await ai(page, UNSURE);
  await start(page);
  const check = page.getByRole("region", { name: "Check the clips" });
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  const old = await page.getByLabel("Your highlights").getAttribute("src");
  await check.getByRole("button", { name: "Goal Black" }).click();
  await expect(page.getByText("The new one is on its way.")).toBeVisible();
  await expect(page.getByLabel("Your highlights")).toHaveAttribute("src", old!);
  await page.getByLabel("Team 1").fill("Reds"); // meanwhile
  await expect(page.getByLabel("Your highlights")).not.toHaveAttribute("src", old!, { timeout: 30_000 });
});

test("mobile data is not spent without a tap", async ({ page }) => {
  const asked = await ai(page);
  await page.addInitScript(() => {
    localStorage.setItem("pitchlens-vision-access", "let-me-in");
    Object.defineProperty(navigator, "connection", { value: { type: "cellular" } });
  });
  await page.goto("/");
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(page.getByText(/you are on mobile data/)).toBeVisible();
  await page.waitForTimeout(500);
  expect(asked).toHaveLength(0);
  await page.getByRole("button", { name: "Watch the match for me" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

test("a second tab does not watch the same video at the same time", async ({ page, context }) => {
  await context.addInitScript(() => localStorage.setItem("pitchlens-vision-access", "let-me-in"));
  await ai(page, { stretch: () => new Promise(() => {}) });
  await page.goto("/");
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(page.getByLabel("Watching")).toBeVisible();
  const other = await context.newPage();
  const asked = await ai(other);
  await other.goto("/");
  await other.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(other.getByRole("alert").filter({ hasText: "Another tab of this browser is already watching" })).toBeVisible();
  expect(asked).toHaveLength(0);
  await page.close();
  await other.getByRole("button", { name: "Watch the match for me" }).click();
  await expect(other.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

test("a match that was not finished is named, and choosing it again is enough", async ({ page }) => {
  let hang = true;
  const asked = await ai(page, { stretch: { events: [{ t: 20, kind: "goal", team: "B", note: "x" }], ball: [] }, look: () => (hang ? new Promise(() => {}) : undefined) });
  await start(page);
  await expect.poll(() => asked.filter((a) => a.step === "look").length).toBe(1);
  hang = false;
  await page.reload();
  await expect(page.getByText(/The AI has not finished reel.mp4/)).toBeVisible();
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  expect(asked.map((a) => a.step)).toEqual(["kits", "stretch", "look", "look"]);
  await page.reload();
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
  await expect(page.getByText(/The AI has not finished/)).toHaveCount(0);
});

test("what the AI cannot answer costs nothing more on the next visit, and does not hold the highlights back", async ({ page }) => {
  const asked = await ai(page, { stretch: (from: number) => (from ? { events: [], ball: [] } : undefined), fail: (step, _n, from) => (step === "stretch" && from > 290 ? { status: 502, code: "unusable" } : null) });
  await start(page, undefined, LONG);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText(/The AI has not seen 5:00–6:40 yet/)).toBeVisible();
  const before = asked.length;
  await page.reload();
  await page.getByLabel("Match video").first().setInputFiles(LONG);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 45_000 });
  expect(asked).toHaveLength(before);
  // A person who asks for it gets another try.
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(before);
});

/** A goal at 1:00, and a kick-off at 3:20 it does not explain: what came before that is looked for. */
const LATE = {
  stretch: (from: number) => ({ events: [{ t: 60, kind: "goal", team: "B", note: "x" }, { t: 200, kind: "kick_off", team: "A", note: "x" }].filter((e) => e.t >= from && e.t < from + 150), ball: [] }),
  look: () => ({ what: "goal", t: 60, team: "B", sure: true }),
};

for (const how of ["stopped", "refused again"])
  test(`the last answer given while the rest is watched still brings the highlights, also when that is ${how}`, async ({ page }) => {
    let letGo = () => {};
    let gate = Promise.resolve();
    await ai(page, LATE);
    await page.route("**/api/watch?step=look*", async (route) => {
      if (/name="hint"\r\n\r\n60 s/.test(route.request().postDataBuffer()!.toString("latin1"))) return route.fallback();
      await gate;
      await route.fulfill({ status: 503, json: { detail: "No credit left.", code: "off" } }).catch(() => {});
    });
    await start(page, undefined, LONG);
    await expect(page.getByText("The AI has watched most of your match.")).toBeVisible({ timeout: 45_000 });
    gate = new Promise((done) => { letGo = done; });
    await page.getByRole("button", { name: "Watch the rest" }).click();
    await expect(page.getByLabel("Watching")).toBeVisible();
    await page.getByRole("region", { name: "Check the clips" }).getByRole("button", { name: "Nothing" }).click();
    await expect(page.getByText("All checked. Your highlights with the score follow when the AI has finished.")).toBeVisible();
    if (how === "stopped") await page.getByRole("button", { name: "Stop" }).click();
    letGo();
    await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
  });

test("whose kit is whose is asked once, also when the page is loaded again in the middle", async ({ page }) => {
  let hang = true;
  await ai(page, { stretch: { events: [{ t: 20, kind: "goal", team: "B", note: "x" }], ball: [] }, look: () => (hang ? new Promise(() => {}) : undefined) });
  await start(page, async () => {
    await unfold(page);
    await page.getByLabel("Team 1").fill("Lions");
  });
  const kit = page.getByRole("region", { name: "Which kit" });
  await kit.getByRole("button", { name: /Black/ }).click();
  await expect(kit).toHaveCount(0);
  hang = false;
  await page.reload();
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(kit).toHaveCount(0);
  await expect(page.getByLabel("Team 1")).toHaveValue("Lions");
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
});

test("what was put right in one tab is not undone by another", async ({ page, context }) => {
  await context.addInitScript(() => localStorage.setItem("pitchlens-vision-access", "let-me-in"));
  let finish = () => {};
  const gate = new Promise<void>((done) => { finish = done; });
  await ai(page, { stretch: async () => { await gate; return undefined; } });
  await page.goto("/");
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(page.getByLabel("Watching")).toBeVisible();
  const other = await context.newPage();
  const asked = await ai(other);
  await other.goto("/");
  await other.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(other.getByRole("alert").filter({ hasText: "Another tab" })).toBeVisible();
  finish();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await page.getByLabel(/Player for Goal at 0:20/).fill("Rita");
  await page.waitForTimeout(300);
  await page.close();
  await other.getByRole("button", { name: "Watch the match for me" }).click();
  await expect(other.getByLabel(/Player for Goal at 0:20/)).toHaveValue("Rita");
  await expect(other.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  expect(asked).toHaveLength(0);
});

test("a second try that brings nothing new leaves the video as it is, and the page promises no score it cannot give", async ({ page }) => {
  await ai(page, { ...LATE, fail: (step, _n, from) => (step === "look" && from > 100 ? { status: 503, code: "off", detail: "No credit left." } : null) });
  await start(page, undefined, LONG);
  await expect(page.getByText("The AI has watched most of your match.")).toBeVisible({ timeout: 45_000 });
  await page.getByRole("button", { name: /^Make highlights/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByText("No credit left.").first()).toBeVisible();
  await expect(page.getByLabel("Watching")).toHaveCount(0);
  await expect(page.getByText(/from before your last changes/)).toHaveCount(0);
});

test("a video that cannot be made is not called on its way", async ({ page }) => {
  await ai(page);
  await page.addInitScript(() => { VideoEncoder.prototype.encode = () => { throw new Error("no"); }; });
  await start(page);
  await expect(page.getByRole("alert").filter({ hasText: "could not be made in this browser" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/is making your highlights|Making your highlights/)).toHaveCount(0);
});

test("minutes count from the kick-off also when only the second try saw it, unless it was cleared by hand", async ({ page }) => {
  let broken = true;
  await ai(page, {
    stretch: (from: number) => ({ events: [{ t: 90, kind: "kick_off", team: "A", note: "x" }, { t: 330, kind: "goal", team: "B", note: "x" }].filter((e) => e.t >= from && e.t < from + 150), ball: [] }),
    look: () => ({ what: "goal", t: 330, team: "B", sure: true }),
    fail: (step, _n, from) => (broken && step === "stretch" && (from < 100 || from > 290) ? { status: 422, code: "" } : null),
  });
  await start(page, undefined, LONG);
  await expect(page.getByRole("button", { name: "Watch the rest" }).or(page.getByRole("button", { name: "Watch the match for me" })).first()).toBeVisible({ timeout: 45_000 });
  broken = false;
  await page.getByRole("button", { name: /Watch the (rest|match for me)/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 45_000 });
  await expect(page.getByRole("button", { name: /^Goal 5:30/ })).toContainText("5′");
});

test("a refused code asks again, and nothing more is sent", async ({ page }) => {
  const asked = await ai(page, { fail: () => ({ status: 401, code: "access" }) });
  await start(page);
  await expect(page.getByRole("alert").filter({ hasText: "The AI is busy." })).toBeVisible();
  await expect(page.getByLabel("Access code")).toHaveValue("");
  await expect(page.getByRole("button", { name: "Watch the match for me" })).toBeEnabled();
  expect(asked).toHaveLength(1);
});

test("a busy AI is asked again by itself", async ({ page }) => {
  const asked = await ai(page, { fail: (step, n) => (step === "stretch" && n === 1 ? { status: 429, code: "retry" } : null) });
  await start(page);
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"], { timeout: 30_000 });
  expect(asked.filter((a) => a.step === "stretch")).toHaveLength(2);
});

test("stopping sends nothing more and leaves tagging as it was", async ({ page }) => {
  await ai(page, { fail: () => ({ status: 429, code: "retry" }) });
  await start(page);
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Watch the match for me" })).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: /AI/ })).toHaveCount(0);
  await unfold(page);
  await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeEnabled();
});

test("a typed team name leads to one question, and the goal goes to the right side", async ({ page }) => {
  await ai(page);
  await start(page, async () => {
    await unfold(page);
    await page.getByLabel("Team 1").fill("Lions");
  });
  const question = page.getByRole("region", { name: "Which kit" });
  await expect(question).toContainText("Which kit is Lions?");
  await expect(page.getByTestId("reel-ready")).toHaveCount(0);
  await question.getByRole("button", { name: /Black/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  await expect(page.getByLabel("Team 1")).toHaveValue("Lions");
  await expect(page.getByLabel("Team 2")).toHaveValue("Yellow");
  await expect(page.getByRole("region", { name: "Match stats" })).toContainText("0Corners1");
});

test("a goal already tagged by hand is not counted twice", async ({ page }) => {
  await ai(page);
  await start(page, async () => {
    await unfold(page);
    // People tap after they have seen it: the goal is at 20 s.
    await page.locator("video").first().evaluate((v: HTMLVideoElement) => { v.currentTime = 28; });
    await expect(page.getByText("0:28 /")).toBeVisible();
    await page.getByRole("button", { name: "Goal", exact: true }).click();
  });
  await page.getByRole("region", { name: "Which kit" }).getByRole("button", { name: /Black/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
});

test("what could not be watched is named, holds back the final score, and only that is watched again", async ({ page }) => {
  test.setTimeout(90_000);
  let broken = true;
  const asked = await ai(page, { fail: (step, _n, from) => (broken && step === "stretch" && from > 100 && from < 300 ? { status: 422, code: "" } : null) });
  await start(page, undefined, LONG);
  await expect(page.getByText(/The AI has not seen 2:30–5:00 yet/)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("reel-ready")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /poster/i })).toHaveCount(0);
  broken = false;
  const before = asked.length;
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/has not seen/)).toHaveCount(0);
  const again = asked.slice(before);
  expect(again.map((a) => a.step)).not.toContain("kits");
  expect(again.filter((a) => a.step === "stretch")).toHaveLength(1);
});

test("the AI giving out near the end keeps what was already paid for", async ({ page }) => {
  await ai(page, { fail: (step) => (step === "look" ? { status: 503, code: "off" } : null) });
  await start(page);
  // Nobody looked closely at the goal: the page says why, and a person decides.
  await expect(page.getByRole("alert").filter({ hasText: "The AI is busy." })).toBeVisible({ timeout: 30_000 });
  const check = page.getByRole("region", { name: "Check the clips" });
  await expect(check).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Match stats" })).toContainText("1Corners0");
  await check.getByRole("button", { name: "Goal Black" }).click();
  // Nobody has looked at what came of the corner either, so the score is not called final without a word.
  await expect(page.getByText(/still has to look closely at one moment/)).toBeVisible();
  await expect(page.getByTestId("reel-ready")).toHaveCount(0);
  await page.getByRole("button", { name: "The score is right as it is" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

test("after Stop or a reload it carries on instead of paying again", async ({ page }) => {
  let hang = true;
  const asked = await ai(page, { fail: (step) => (hang && step === "look" ? { status: 429, code: "retry" } : null) });
  await start(page);
  await expect.poll(() => asked.filter((a) => a.step === "look").length).toBeGreaterThan(0);
  hang = false;
  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"], { timeout: 30_000 });
  expect(asked.filter((a) => a.step === "kits")).toHaveLength(1);
  expect(asked.filter((a) => a.step === "stretch")).toHaveLength(1);
});

test("a wrong team or kind is put right in the list, and the numbers follow", async ({ page }) => {
  await ai(page);
  await start(page);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /^Goal 0:20/ }).click();
  const row = page.getByRole("group", { name: /Change Goal/ });
  await row.getByRole("button", { name: "Yellow" }).click();
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  await row.getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "0"]);
  const stats = page.getByRole("region", { name: "Match stats" });
  await expect(stats).toContainText("1Shots0");
  await expect(stats).toContainText("0Saves1");
});

test("a lost connection at the start does not hide the AI", async ({ page }) => {
  await ai(page);
  let first = true;
  await page.route("**/api/watch", async (route) => {
    if (route.request().method() !== "GET" || !first) return route.fallback();
    first = false;
    return route.abort();
  });
  await page.goto("/reel");
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByRole("button", { name: "Watch the match for me" })).toBeVisible();
});

test("making the highlights again from below the list ends at the new video", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ai(page);
  await start(page);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  const again = page.getByRole("button", { name: /Make highlights again/ });
  await again.scrollIntoViewIfNeeded();
  await again.click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Your highlights")).toBeInViewport({ ratio: 0.9 });
});

const SHOTS = { events: [{ t: 8, kind: "shot", team: "A", note: "over the bar" }, { t: 25, kind: "goal", team: "B", note: "in the net" }], ball: [] };

test("the hourly limit during the close looks is said, and the rest comes later without paying twice", async ({ page }) => {
  let full = true;
  const asked = await ai(page, {
    stretch: SHOTS,
    look: (hint) => (hint.includes("shot") ? { what: "shot", t: 8, team: "A", sure: true } : { what: "goal", t: 25, team: "B", sure: true }),
    fail: (step) => (full && step === "look" ? { status: 429, code: "full" } : null),
  });
  await start(page);
  await expect(page.getByText(/still has to look closely at 2 moments/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("alert").filter({ hasText: "The AI is busy." })).toBeVisible();
  await expect(page.getByText(/saw no goals/)).toHaveCount(0);
  await expect(page.getByTestId("reel-ready")).toHaveCount(0);
  full = false;
  // Also after a reload, by itself. So does the open question.
  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
  await expect(page.getByRole("region", { name: "Match stats" })).toContainText("1Shots1");
  await expect(page.getByRole("region", { name: "Check the clips" })).toHaveCount(0);
  expect(asked.filter((a) => a.step !== "look")).toHaveLength(2);
});

test("a wrong code while watching the rest asks for the code again", async ({ page }) => {
  let code: { status: number; code: string } | null = { status: 429, code: "full" };
  await ai(page, { stretch: SHOTS, fail: (step) => (step === "look" ? code : null) });
  await start(page);
  await expect(page.getByRole("button", { name: "Watch the rest" })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByLabel("Access code")).toHaveCount(0);
  code = { status: 401, code: "access" };
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByLabel("Access code")).toHaveValue("");
  code = null;
  await page.getByLabel("Access code").fill("the-new-one");
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

test("picking only your own colour is enough: the other team gets the kit it wears", async ({ page }) => {
  await ai(page);
  await start(page, async () => {
    await unfold(page);
    await page.getByRole("button", { name: /^Colour for Home/ }).click();
    await page.getByRole("button", { name: "Black" }).click();
  });
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  await expect(page.getByLabel("Team 1")).toHaveValue("Black");
  await expect(page.getByLabel("Team 2")).toHaveValue("Yellow");
});

test("a moment without a team counts once its team is tapped, not before", async ({ page }) => {
  await ai(page, { look: () => ({ what: "goal", t: 20, team: "A", sure: false }) });
  await start(page);
  await page.getByRole("button", { name: /^Found 0:20/ }).click({ timeout: 30_000 });
  const row = page.getByRole("group", { name: /Change Found/ });
  await row.getByRole("button", { name: "Goal" }).click();
  await expect(row).toContainText("Now tap the team");
  await expect(page.getByRole("region", { name: "Check the clips" })).toBeVisible();
  await row.getByRole("button", { name: "Black" }).click();
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

test("a goal nobody noticed is found through the kick-off after it", async ({ page }) => {
  let meanwhile = "";
  await ai(page, {
    stretch: { events: [{ t: 2, kind: "kick_off", team: "A", note: "" }, { t: 300, kind: "kick_off", team: "A", note: "" }], ball: [] },
    look: async (hint) => {
      if (!hint.includes("a kick-off was seen at 300 s")) return { what: "nothing", t: 0, team: "A", sure: true };
      meanwhile = (await page.getByText(/Looking for goals that were missed/).locator("..").first().textContent()) ?? "";
      return { what: "goal", t: 262, team: "B", sure: true };
    },
  });
  await start(page, undefined, LONG);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"]);
  await expect(page.getByRole("button", { name: /^Goal 4:22/ })).toBeVisible();
  expect(meanwhile).toMatch(/\d/);
  expect(meanwhile).not.toContain("100");
});

const NOTHING = { events: [], ball: [] };

test("a goal found before stays when the rest of the match brings more to look at", async ({ page }) => {
  test.setTimeout(90_000);
  let broken = true;
  const every = (kind: string, times: number[]) => times.map((t, i) => ({ t, kind, team: "AB"[i % 2], note: "" }));
  await ai(page, {
    stretch: (from: number) => ({
      events: from < 100 ? every("corner", [15, 32, 49, 66, 83, 100, 117, 134, 151, 168]) : from < 300 ? every("shot", [185, 200, 215, 230, 245, 260, 275, 290]) : [],
      ball: [],
    }),
    look: (hint) => (hint.includes("about 117 s") ? { what: "goal", t: 121, team: "A", sure: true } : { what: "nothing", t: 0, team: "A", sure: true }),
    fail: (step, _n, from) => (broken && step === "stretch" && from > 100 && from < 300 ? { status: 422, code: "" } : null),
  });
  await start(page, undefined, LONG);
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"], { timeout: 60_000 });
  broken = false;
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
});

test("a file that ends early is not called watched, and no picture is paid for twice", async ({ page }) => {
  const whole = fs.readFileSync(LONG);
  const asked = await ai(page, { stretch: NOTHING });
  await start(page, undefined, { name: "half.mp4", mimeType: "video/mp4", buffer: whole.subarray(0, Math.round(whole.length * 0.6)) });
  await expect(page.getByText(/The video cannot be read at \d:\d\d–6:40/)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/saw no goals/)).toHaveCount(0);
  await expect(page.getByText("The AI has watched most of your match.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Watch the rest" })).toHaveCount(0);
  const stretches = asked.filter((a) => a.step === "stretch");
  expect(stretches.length).toBeLessThan(3);
  expect(stretches.reduce((sum, a) => sum + a.pictures, 0)).toBeLessThan(180);
  await page.getByRole("button", { name: "The score is right as it is" }).click();
  await expect(page.getByText(/cannot be read/)).toHaveCount(0);
});

test("a connection that dies without a word is given up and tried again", async ({ page }) => {
  await page.clock.install();
  let silent = true;
  const asked = await ai(page, { look: () => ({ what: "goal", t: 20, team: "B", sure: true }), stretch: () => (silent ? new Promise(() => {}) : undefined) });
  await start(page);
  await expect.poll(() => asked.filter((a) => a.step === "stretch").length).toBe(1);
  silent = false;
  await page.clock.fastForward(239_000);
  expect(asked.filter((a) => a.step === "stretch")).toHaveLength(1);
  await page.clock.fastForward(5_000);
  await page.clock.fastForward(5_000);
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"], { timeout: 30_000 });
});

test("the hourly limit lets the questions already taken finish", async ({ page }) => {
  let full = true;
  const asked = await ai(page, {
    stretch: async (from: number) => {
      await new Promise((done) => setTimeout(done, from ? 3000 : 1000));
      return NOTHING;
    },
    fail: (step, _n, from) => (full && step === "stretch" && from > 290 ? { status: 429, code: "full" } : null),
  });
  await start(page, undefined, LONG);
  await expect(page.getByText(/The AI has not seen 5:00–6:40 yet/)).toBeVisible({ timeout: 30_000 });
  full = false;
  const before = asked.length;
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByText(/saw no goals/)).toBeVisible({ timeout: 30_000 });
  expect(asked.slice(before).filter((a) => a.step === "stretch").every((a) => a.from >= 290)).toBe(true);
});

test("heavy pictures go in several parts, and a part already answered is not asked again", async ({ page }) => {
  // As from a grainy camera: every picture weighs 80 KB.
  await page.addInitScript(() => {
    const heavier = (b: Blob | null) => b && new Blob([b, new Uint8Array(80_000)], { type: "image/jpeg" });
    const cut = OffscreenCanvas.prototype.convertToBlob;
    OffscreenCanvas.prototype.convertToBlob = async function (o) { return heavier(await cut.call(this, o))!; };
    const toBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (done, ...rest) { toBlob.call(this, (b) => done(heavier(b)), ...rest); };
  });
  let broken = true;
  const asked = await ai(page, { stretch: NOTHING, fail: (step, _n, from) => (broken && step === "stretch" && from > 60 && from < 145 ? { status: 422, code: "" } : null) });
  await start(page, undefined, LONG);
  await expect(page.getByText(/The AI has not seen 0:00–2:30 yet/)).toBeVisible({ timeout: 60_000 });
  broken = false;
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByText(/saw no goals/)).toBeVisible({ timeout: 30_000 });
  const parts = asked.filter((a) => a.step === "stretch");
  expect(parts.every((a) => a.pictures <= 40)).toBe(true);
  expect(parts.filter((a) => a.from < 60)).toHaveLength(2);
});

test("a busy AI is waited for as long as it asks, and nothing is lost", async ({ page }) => {
  await page.clock.install();
  let busy = true;
  const asked = await ai(page, { fail: (step) => (busy && step === "stretch" ? { status: 429, code: "retry", wait: 40 } : null) });
  await start(page);
  const stretches = () => asked.filter((a) => a.step === "stretch").length;
  // Far more often than a broken connection is tried.
  for (let n = 1; n <= 6; n++) {
    await expect.poll(stretches).toBe(n);
    await expect(page.getByText(/The AI is busy, waiting for its turn/)).toBeVisible();
    if (n === 1) {
      await page.clock.fastForward(38_000);
      expect(stretches()).toBe(1);
    }
    if (n === 6) busy = false;
    await page.clock.fastForward(61_000);
  }
  await expect(page.getByTestId("reel-score")).toHaveText(["0", "1"], { timeout: 30_000 });
});

test("what is wrong with the AI account is said, for the owner to put right", async ({ page }) => {
  let credit = false;
  await ai(page, { fail: () => (credit ? null : { status: 503, code: "off", detail: "This site's AI account has no credit left." }) });
  await start(page);
  await expect(page.getByRole("alert").filter({ hasText: "no credit left" })).toBeVisible();
  // Once it is, the same page goes on.
  credit = true;
  await page.getByRole("button", { name: "Watch the match for me" }).click();
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
});

test("a site without the AI says which setting its owner has to add", async ({ page }) => {
  await page.route("**/api/watch", (r) => r.fulfill({ json: { available: false, needs: "ANTHROPIC_API_KEY" } }));
  await page.goto("/reel");
  await expect(page.getByText(/For the owner: set ANTHROPIC_API_KEY in Vercel/)).toBeVisible();
});

test("an AI that stays busy is not waited for all night, and what it has seen is shown", async ({ page }) => {
  await page.clock.install();
  let busy = true;
  const asked = await ai(page, { stretch: SHOTS, fail: (step) => (busy && step === "look" ? { status: 429, code: "retry", wait: 60 } : null) });
  await start(page);
  const ended = page.getByRole("alert").filter({ hasText: "busy for a long time" });
  for (let minute = 0; minute < 20 && !(await ended.isVisible()); minute++) {
    await page.waitForTimeout(150);
    await page.clock.fastForward(76_000);
  }
  await expect(ended).toBeVisible();
  await expect(page.getByText(/still has to look closely at 2 moments/)).toBeVisible();
  expect(asked.filter((a) => a.step === "look").length).toBeLessThan(35);
  busy = false;
  await page.getByRole("button", { name: "Watch the rest" }).click();
  await expect(page.getByText(/still has to look closely/)).toHaveCount(0, { timeout: 30_000 });
});

test("a security check in the middle of a match is explained, and nothing is paid for twice", async ({ page }) => {
  let blocked = false;
  const asked = await ai(page, { stretch: SHOTS });
  await page.route("**/api/watch?step=look", (r) => (blocked ? r.fulfill({ status: 403, headers: { "x-vercel-mitigated": "challenge" }, body: "<html>" }) : r.fallback()));
  blocked = true;
  await start(page);
  await expect(page.getByRole("alert").filter({ hasText: "security check stopped this page" })).toBeVisible({ timeout: 30_000 });
  const before = asked.filter((a) => a.step !== "look").length;
  blocked = false;
  await page.reload();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/still has to look closely/)).toHaveCount(0);
  expect(asked.filter((a) => a.step !== "look").length).toBe(before);
});

test("a watched match is kept under Your matches", async ({ page }) => {
  await ai(page);
  await start(page);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
  await page.goto("/dashboard");
  const kept = page.getByRole("region", { name: "Scores and stats" });
  await expect(kept).toContainText(/Yellow0Black1/);
  await expect(kept).not.toContainText("Not finished");
  await kept.getByText("Stats", { exact: true }).click();
  await expect(kept).toContainText("0Shots1");
});

test("a question is brought into sight for whoever has scrolled on, once they stop typing", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  let go = () => {};
  const held = new Promise<void>((done) => { go = done; });
  await ai(page, { stretch: async () => { await held; return { events: [{ t: 20, kind: "goal", team: "B", note: "" }], ball: [] }; } });
  await start(page);
  await page.getByLabel("Team 1").fill("Lio");
  await page.evaluate(() => window.scrollTo(0, 400));
  go();
  await page.waitForTimeout(300);
  await page.getByLabel("Team 1").pressSequentially("ns", { delay: 100 });
  await expect(page.getByLabel("Team 1")).toHaveValue("Lions");
  const question = page.getByRole("region", { name: "Which kit" });
  await expect(question.getByRole("button", { name: /Black/ })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => question.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + 20, box.y + 12)) && box.bottom <= innerHeight;
  })).toBe(true);
  await question.getByRole("button", { name: /Black/ }).click();
  await expect(page.getByTestId("reel-ready")).toBeInViewport({ timeout: 30_000, ratio: 0.3 });
});

test("the menu asks before it leaves a match the AI is watching", async ({ page }) => {
  await ai(page, { stretch: () => new Promise(() => {}) });
  await page.setViewportSize({ width: 1280, height: 620 });
  await start(page);
  const watching = page.getByRole("progressbar", { name: "Watching" });
  await expect(watching).toBeVisible();
  let asked = 0;
  page.on("dialog", (d) => { asked++; void (asked < 3 ? d.dismiss() : d.accept()); });
  await page.getByRole("link", { name: "Your matches" }).click();
  await page.getByRole("link", { name: "New match", exact: true }).click();
  await expect(watching).toBeVisible();
  await expect(page).toHaveURL(/\/reel$/);
  await page.getByRole("link", { name: "Your matches" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(asked).toBe(3);
});
