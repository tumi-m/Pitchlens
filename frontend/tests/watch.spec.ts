import { test, expect, type Page } from "@playwright/test";
import path from "node:path";

const VIDEO = path.join(__dirname, "fixtures/reel.mp4");
type Answers = { stretch?: unknown; look?: (hint: string) => unknown; fail?: (step: string, n: number) => { status: number; code: string } | null };

/** The site's AI route, answered here. Returns what was asked, in order. */
async function ai(page: Page, answers: Answers = {}) {
  const asked: { step: string; code: string | null; pictures: number }[] = [];
  await page.route("**/api/watch*", async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.fulfill({ json: { available: true } });
    const step = new URL(request.url()).searchParams.get("step")!;
    const body = request.postDataBuffer()!.toString("latin1");
    asked.push({ step, code: await request.headerValue("x-pitchlens-access"), pictures: body.split('name="picture"').length - 1 });
    const failure = answers.fail?.(step, asked.filter((a) => a.step === step).length);
    if (failure) return route.fulfill({ status: failure.status, json: { detail: "The AI is busy.", code: failure.code } });
    const hint = /name="hint"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? "";
    if (step === "kits") return route.fulfill({ json: { football: true, a: { kit: "yellow shirts", colour: "Yellow" }, b: { kit: "black shirts", colour: "Black" } } });
    if (step === "stretch")
      return route.fulfill({ json: answers.stretch ?? {
        events: [{ t: 20, kind: "goal", team: "B", note: "ball in the net" }, { t: 5, kind: "corner", team: "A", note: "taken from the flag" }],
        ball: [{ from: 0, to: 24, team: "A" }, { from: 24, to: 500, team: "B" }],
      } });
    return route.fulfill({ json: answers.look?.(hint) ?? { what: "goal", t: 20, team: "B", sure: true } });
  });
  return asked;
}
async function start(page: Page) {
  await page.goto("/reel");
  await expect(page.getByText(/AI watches the match/)).toBeVisible();
  await page.getByLabel("Match video").setInputFiles(VIDEO);
  await page.getByLabel("Access code").fill("let-me-in");
  await page.getByRole("button", { name: "Watch the match for me" }).click();
}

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
  await page.getByRole("button", { name: /Remove Goal/ }).click();
  await expect(stats).toContainText("0Shots0");
});

test("a goal the AI is not sure of waits for one answer, then the highlights make themselves", async ({ page }) => {
  await ai(page, { look: () => ({ what: "goal", t: 20, team: "A", sure: false }) });
  await start(page);
  const check = page.getByRole("region", { name: "Check the clips" });
  await expect(check).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("reel-ready")).toHaveCount(0);
  await check.getByRole("button", { name: "Goal Yellow" }).click();
  await expect(page.getByTestId("reel-score")).toHaveText(["1", "0"]);
  await expect(page.getByTestId("reel-ready")).toBeVisible({ timeout: 30_000 });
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
  await expect(page.getByRole("button", { name: "Goal", exact: true })).toBeEnabled();
});
