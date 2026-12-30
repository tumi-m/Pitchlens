import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const VIDEO = path.join(__dirname, "fixtures/reel.mp4");
/** What the host's security check answers in place of a file. */
const REFUSED = { status: 403, contentType: "text/html", body: "<!DOCTYPE html><title>Security Checkpoint</title>" };
const guard = (page: Page) => page.locator("[data-page-load]");
const offer = (page: Page) => page.getByRole("button", { name: "Watch the match for me" });

/** Counts how often the page itself is loaded. The site's AI is on. */
async function open(page: Page) {
  const loads = { page: 0 };
  page.on("request", (r) => { if (r.isNavigationRequest()) loads.page++; });
  await page.route("**/api/watch*", (r) => r.fulfill({ json: { available: true, needs: null } }));
  await page.route("**/api/watch/test", (r) => r.fulfill({ json: { works: true } }));
  return loads;
}

for (const [what, file] of [["the page's own code", "app/page-*"], ["the code of every page", "main-app-*"], ["the code that loads all others", "webpack-*"], ["the frame around the page", "app/layout-*"]])
  test(`a page that loses ${what} on the way loads itself again, and works`, async ({ page }) => {
    const loads = await open(page);
    let left = 1;
    await page.route(`**/_next/static/chunks/${file}`, (r) => (left-- > 0 ? r.fulfill(REFUSED) : r.continue()));
    await page.goto("/");
    await expect.poll(() => loads.page, { timeout: 15_000 }).toBe(2);
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Match video").first().setInputFiles(VIDEO);
    await expect(offer(page)).toBeVisible({ timeout: 15_000 });
    await expect(guard(page)).toHaveCount(0);
    expect(loads.page).toBe(2);
  });

for (const late of [false, true])
  test(`a page whose files keep failing does not load itself for ever: it says so, with a button that works${late ? ", also while the page's code still waits" : ""}`, async ({ page }) => {
  const loads = await open(page);
  let refused = true;
  // Code that starts after the loss keeps waiting for what is lost, and swallows every click on the page meanwhile.
  if (late) await page.route("**/_next/static/chunks/webpack-*", async (r) => { await new Promise((done) => setTimeout(done, 800)); await r.continue(); });
  await page.route("**/_next/static/chunks/app/page-*", (r) => (refused ? r.fulfill(REFUSED) : r.continue()));
  await page.goto("/");
  await expect.poll(() => loads.page, { timeout: 15_000 }).toBe(2);
  await expect(page.getByText("This page did not load completely.")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(5000);
  expect(loads.page).toBe(2);
  refused = false;
  await page.getByRole("button", { name: "Load again" }).click();
  await expect.poll(() => loads.page).toBe(3);
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(offer(page)).toBeVisible({ timeout: 15_000 });
  await expect(guard(page)).toHaveCount(0);
});

test("a video chosen while the page still loads is heard of at once, and never thrown away without a word", async ({ page }) => {
  const loads = await open(page);
  let arrive = () => {};
  const code = new Promise<void>((done) => { arrive = done; });
  await page.route("**/_next/static/chunks/app/page-*", async (r) => { await code; await r.fulfill(REFUSED); });
  await page.goto("/", { waitUntil: "commit" });
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(guard(page)).toHaveText("Your video is chosen. It opens as soon as this page has finished loading.");
  arrive();
  await expect(page.getByText(/Load it again, then choose your video once more/)).toBeVisible({ timeout: 15_000 });
  expect(loads.page).toBe(1);
});

test("the note about a chosen video goes when the video opens", async ({ page }) => {
  await open(page);
  let arrive = () => {};
  const code = new Promise<void>((done) => { arrive = done; });
  await page.route("**/_next/static/chunks/app/page-*", async (r) => { await code; await r.continue(); });
  const wrong: string[] = [];
  page.on("pageerror", (e) => wrong.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") wrong.push(m.text()); });
  await page.goto("/", { waitUntil: "commit" });
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(guard(page)).toBeVisible();
  arrive();
  await expect(offer(page)).toBeVisible({ timeout: 15_000 });
  await expect(guard(page)).toHaveCount(0);
  expect(wrong).toEqual([]);
});

test("a page that lost its files does not load itself while someone is choosing a video", async ({ page }) => {
  const loads = await open(page);
  let arrive = () => {};
  const code = new Promise<void>((done) => { arrive = done; });
  await page.route("**/_next/static/chunks/app/page-*", async (r) => { await code; await r.fulfill(REFUSED); });
  await page.goto("/", { waitUntil: "commit" });
  const picker = page.waitForEvent("filechooser");
  await page.getByText("Choose match video").first().click();
  const picking = await picker;
  arrive();
  await expect(page.getByText("This page did not load completely.")).toBeVisible({ timeout: 15_000 });
  await picking.setFiles(VIDEO).catch(() => {});
  await expect(page.getByText(/choose your video once more/)).toBeVisible();
  expect(loads.page).toBe(1);
});

for (const chosen of [false, true])
  test(`a page that breaks while it is used says so in plain words, ${chosen ? "and what to do with the video" : "without speaking of a video nobody chose"}`, async ({ page }) => {
    await open(page);
    await page.goto(chosen ? "/" : "/dashboard");
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(500);
    // The next thing the page draws goes wrong.
    await page.evaluate(() => { Array.prototype.map = () => { throw new Error("broken on purpose"); }; });
    if (chosen) await page.getByLabel("Match video").first().setInputFiles(VIDEO);
    else await page.getByRole("link", { name: "New match" }).first().click();
    await expect(guard(page)).toContainText(chosen ? "Load it again, then choose your video once more: what the AI has already answered is kept." : "This page stopped working. Load it again.", { timeout: 15_000 });
    // It stays until someone has read it.
    await page.waitForTimeout(4500);
    await guard(page).getByRole("button", { name: "Load again" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(guard(page)).toHaveCount(0);
  });

test("a file of the next page that was lost on the way is asked for again by itself", async ({ page }) => {
  const loads = await open(page);
  let left = 1;
  await page.route("**/_next/static/chunks/app/privacy/page-*", (r) => (left-- > 0 ? r.abort("connectionreset") : r.continue()));
  await page.goto("/");
  const link = page.getByRole("link", { name: "Privacy" }).last();
  await link.scrollIntoViewIfNeeded();
  await expect.poll(() => left).toBe(0);
  await link.click();
  await expect(page.getByRole("heading", { name: "Privacy", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/privacy$/);
  await expect(guard(page)).toHaveCount(0);
  expect(loads.page).toBe(2);
});

test("going from page to page is not taken for a page that broke", async ({ page }) => {
  await open(page);
  await page.goto("/");
  await page.getByRole("link", { name: "Your matches" }).first().click();
  await expect(page).toHaveURL(/dashboard/);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible();
  await page.waitForTimeout(4500);
  await expect(guard(page)).toHaveCount(0);
});

test("a page without its styles says so, and stays usable", async ({ page }) => {
  const loads = await open(page);
  await page.route("**/_next/static/css/*", (r) => r.fulfill(REFUSED));
  await page.goto("/");
  await expect(guard(page)).toContainText("This page did not load completely. Load it again.");
  await page.waitForTimeout(1000);
  expect(loads.page).toBeLessThanOrEqual(2);
  expect((await guard(page).boundingBox())!.height).toBeLessThan(300);
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(offer(page)).toBeVisible({ timeout: 15_000 });
});

test("nothing the page needs comes from anywhere else", async ({ page }) => {
  await open(page);
  const elsewhere: string[] = [];
  page.on("request", (r) => { if (/^http/.test(r.url()) && new URL(r.url()).origin !== new URL(page.url()).origin && page.url() !== "about:blank") elsewhere.push(r.url()); });
  await page.goto("/");
  await page.getByLabel("Match video").first().setInputFiles(VIDEO);
  await expect(offer(page)).toBeVisible({ timeout: 15_000 });
  expect(elsewhere).toEqual([]);
  expect(await page.evaluate(async () => { await document.fonts.ready; return [...document.fonts].some((f) => f.family.includes("Inter Variable") && f.status === "loaded"); })).toBe(true);
});

test("files that are lost late, time after time, do not make the page start over for ever", async ({ page }) => {
  await page.clock.install();
  const loads = await open(page);
  let lose = () => {};
  await page.route("**/_next/static/chunks/app/page-*", async (r) => { await new Promise<void>((done) => { lose = done; }); await r.fulfill(REFUSED); });
  await page.goto("/", { waitUntil: "commit" });
  for (const load of [1, 2]) {
    await expect.poll(() => loads.page, { timeout: 15_000 }).toBe(load);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    await page.clock.fastForward(90_000);
    lose();
  }
  await expect(guard(page)).toContainText("This page did not load completely.", { timeout: 15_000 });
  await page.waitForTimeout(1000);
  expect(loads.page).toBe(2);
});

for (const chosen of [false, true])
  test(`a page whose code neither comes nor fails says so after a while${chosen ? ", also to someone who has chosen a video" : ""}`, async ({ page }) => {
    await page.clock.install();
    const loads = await open(page);
    let stuck = true;
    await page.route("**/_next/static/chunks/main-app-*", (r) => (stuck ? undefined : r.continue()));
    await page.goto("/", { waitUntil: "commit" });
    if (chosen) {
      await page.getByLabel("Match video").first().setInputFiles(VIDEO);
      await expect(guard(page)).toHaveText("Your video is chosen. It opens as soon as this page has finished loading.");
    } else await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    await page.clock.fastForward(26_000);
    await expect(guard(page)).toContainText(chosen ? "Your video is chosen, but this page is still loading. If nothing happens, load it again, then choose your video once more." : "This page is still loading. If nothing happens, load it again.");
    expect(loads.page).toBe(1);
    stuck = false;
    await guard(page).getByRole("button", { name: "Load again" }).click();
    await page.waitForLoadState("networkidle");
    await page.getByLabel("Match video").first().setInputFiles(VIDEO);
    await expect(offer(page)).toBeVisible({ timeout: 15_000 });
    await expect(guard(page)).toHaveCount(0);
  });

test("while a page loads itself again it says so, and nothing can be chosen that would be lost", async ({ page }) => {
  await open(page);
  let left = 1;
  let arrive = () => {};
  const next = new Promise<void>((done) => { arrive = done; });
  // A page that is being left answers no more questions: it tells by itself what it shows, and what lies over its middle.
  const shown: string[] = [];
  page.on("console", (m) => { if (m.text().startsWith("shown ")) shown.push(m.text()); });
  await page.addInitScript(() => new MutationObserver(() => {
    const note = document.querySelector<HTMLElement>("[data-page-load]");
    if (note) console.log("shown", note.innerText.split("\n")[0], document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest("[data-page-load]") ? "over everything" : "below");
  }).observe(document, { childList: true, subtree: true }));
  await page.route((url) => url.pathname === "/", async (r) => { if (left < 1) await next; await r.continue(); });
  await page.route("**/_next/static/chunks/app/page-*", (r) => (left-- > 0 ? r.fulfill(REFUSED) : r.continue()));
  await page.goto("/", { waitUntil: "commit" });
  await expect.poll(() => shown).toContain("shown Loading this page again… over everything");
  arrive();
  await expect(page.getByRole("heading", { name: "AI watches your match for you" })).toBeVisible({ timeout: 15_000 });
  await expect(guard(page)).toHaveCount(0);
});

test("a link tapped before the page's code has arrived is followed, whatever is lost meanwhile", async ({ page }) => {
  await open(page);
  let lose = () => {};
  const code = new Promise<void>((done) => { lose = done; });
  await page.route("**/_next/static/chunks/app/page-*", async (r) => { await code; await r.fulfill(REFUSED).catch(() => {}); });
  await page.route((url) => url.pathname === "/privacy", async (r) => { await new Promise((done) => setTimeout(done, 2000)); await r.continue(); });
  await page.goto("/", { waitUntil: "commit" });
  await page.getByRole("link", { name: "Privacy" }).last().click({ noWaitAfter: true });
  lose();
  await expect(page.getByRole("heading", { name: "Privacy", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/privacy$/);
});

test("whoever uses a keyboard is taken to the button, not through a page that does not work", async ({ page }) => {
  await open(page);
  await page.route("**/_next/static/chunks/app/page-*", (r) => r.fulfill(REFUSED));
  await page.goto("/");
  await expect(guard(page)).toContainText("This page did not load completely.", { timeout: 15_000 });
  await expect(guard(page).getByRole("button", { name: "Load again" })).toBeFocused();
  expect(await page.evaluate(() => document.body.inert)).toBe(true);
});
