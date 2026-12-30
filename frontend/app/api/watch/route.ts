import { createHash } from "node:crypto";
import { after, type NextRequest } from "next/server";
import { z } from "zod";
import { questionHead } from "@/lib/reel/watched";
import { ASKED_LIKE_THIS, NoAnswer, askAI, isStep } from "@/lib/server/ai";
import { aiWatches, codeProblem, questionsPerHour, watchNeeds } from "@/lib/server/guard";
import { finished, look, note, once, within } from "@/lib/server/once";

/**
 * Watches a match from still pictures the browser cut out of it. The video never
 * comes here. Each call is one small question; the browser puts the answers together.
 *
 * An answer takes up to four minutes and costs money, and a phone locks its screen or loses its signal long before
 * that. So a question has a name, the hash of what it asks. The work goes on without the phone, the answer is kept,
 * and the phone fetches it by name (`GET ?answer=`), however often it has to ask.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_PICTURES = 100;
/** Vercel refuses bodies over 4.5 MB. */
const MAX_BODY = 4.4 * 1024 * 1024;
/** The AI charges by size on screen, not by weight: a flat grey picture weighs nothing and can cost 15 times as much. The page's largest question has 58,000 of its squares. */
const MAX_SQUARES = 60_000;
/** One request waits this long for an answer, in milliseconds, then says 202: still working. */
const PATIENCE = 25_000;
/** For a browser that cannot name its question, or whose question got lost between two copies of the site: until it is done. */
const HOLD = 285_000;
const A_DAY = 86_400;

const headers = { "Cache-Control": "no-store" };
/** `wait`: seconds after which it is worth asking again. */
const refuse = (status: number, detail: string, code?: string, wait?: number) => Response.json({ detail, code, wait }, { status, headers });

/**
 * What a JPEG costs, in the AI's squares of 28 pixels. Infinite if it is not built the way browsers build one: a size
 * hidden where only some programs look for it would be a way to have the AI charge for a larger picture.
 */
function squares(p: Buffer) {
  let size = 0;
  for (let i = 2; i + 9 < p.length && p[i] === 0xff; i += 2 + p.readUInt16BE(i + 2)) {
    const m = p[i + 1];
    if (m === 0xda) return size || Infinity; // from here on it is the picture itself
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) {
      if (size) return Infinity;
      size = Math.ceil(p.readUInt16BE(i + 5) / 28) * Math.ceil(p.readUInt16BE(i + 7) / 28);
    } else if (m !== 0xc4 && m !== 0xdb && m !== 0xdd && m !== 0xfe && (m & 0xf0) !== 0xe0) return Infinity;
  }
  return Infinity;
}

/** Questions of this hour that may have cost money, in this running copy of the site. */
let asked = { hour: 0, n: 0 };
/** Whether the owner's hourly limit leaves room for one more; it then counts. `free` takes it back. */
function takeOne() {
  const hour = Math.floor(Date.now() / 3_600_000);
  if (asked.hour !== hour) asked = { hour, n: 0 };
  if (asked.n >= questionsPerHour()) return null;
  const mine = asked;
  mine.n++;
  return { free: () => { mine.n--; } };
}

const keptAs = (name: string) => `answer-${ASKED_LIKE_THIS}-${name}`;

/** Waits for the answer and turns it into a response. */
async function reply(answer: Promise<{ value: unknown } | "working" | "failed" | null>) {
  try {
    const got = await answer;
    if (!got) return refuse(404, "This question has not been asked.", "unknown");
    if (got === "failed") return refuse(404, "This question was not answered. Send it again.", "again");
    if (got === "working") return Response.json({ working: true }, { status: 202, headers });
    return Response.json(got.value, { headers });
  } catch (e) {
    if (!(e instanceof NoAnswer)) throw e;
    return refuse(e.status, e.code === "off" ? `${e.message} Once that is put right, tap again: it carries on where it stopped.` : e.message, e.code, e.wait);
  }
}

function locked(request: NextRequest) {
  const no = codeProblem(request.headers, process.env.VISION_ACCESS_CODE!);
  return no && refuse(no.status, no.detail, no.code);
}
const off = () => refuse(503, "Watching by AI is not set up on this site.", "off");

export async function GET(request: NextRequest) {
  const name = request.nextUrl.searchParams.get("answer");
  if (name === null) return Response.json({ available: aiWatches(), needs: watchNeeds() }, { headers });
  if (!aiWatches()) return off();
  const no = locked(request);
  if (no) return no;
  if (!/^[0-9a-f]{64}$/.test(name)) return refuse(400, "That is not the name of a question.");
  return reply(look(keptAs(name), PATIENCE));
}

export async function POST(request: NextRequest) {
  const began = Date.now();
  if (!aiWatches()) return off();
  const origin = request.headers.get("origin");
  let from: string | null = null;
  try {
    from = origin ? new URL(origin).host : null;
  } catch {}
  if (!from || from !== request.headers.get("host")) return refuse(403, "Cross-origin request rejected.");
  const no = locked(request);
  if (no) return no;
  if (Number(request.headers.get("content-length")) > MAX_BODY) return refuse(413, "Too many pictures at once.");

  const step = request.nextUrl.searchParams.get("step") ?? "";
  if (!isStep(step)) return refuse(404, "Not found");
  let pictures: Buffer[];
  let times: number[];
  let kits: [string, string];
  let hint: string;
  try {
    const form = await request.formData();
    const files = form.getAll("picture").filter((f): f is File => f instanceof File);
    times = z.array(z.number().min(0).max(86_400)).min(1).max(MAX_PICTURES).parse(JSON.parse(String(form.get("times"))));
    kits = z.tuple([z.string().max(120), z.string().max(120)]).parse(JSON.parse(String(form.get("kits") ?? '["",""]')));
    hint = z.string().max(300).parse(form.get("hint") ?? "");
    pictures = await Promise.all(files.map(async (f) => Buffer.from(await f.arrayBuffer())));
    if (pictures.length !== times.length || pictures.some((p) => p[0] !== 0xff || p[1] !== 0xd8)) throw new Error("pictures");
    if (pictures.reduce((sum, p) => sum + p.length, 0) > MAX_BODY || !(pictures.reduce((sum, p) => sum + squares(p), 0) <= MAX_SQUARES)) return refuse(413, "Too many pictures at once.");
  } catch {
    return refuse(400, "The pictures could not be read.");
  }

  const arrived = Date.now();
  const hash = createHash("sha256").update(questionHead(step, times, kits, hint, pictures.map((p) => p.length)));
  for (const p of pictures) hash.update(p);
  const name = keptAs(hash.digest("hex"));
  const answer = once(
    name,
    async () => {
      // The host ends all work after `maxDuration`. An answer that comes later would be paid for and lost.
      const left = began + HOLD - Date.now();
      // After a long wait for another copy that then failed, the next request has more of it.
      if (left < 60_000 || Date.now() - arrived > 60_000) throw new NoAnswer(502, "The AI could not be reached.", "retry");
      const one = takeOne();
      if (!one) {
        const minutes = 60 - new Date().getUTCMinutes();
        throw new NoAnswer(429, `The AI has watched a lot of football this hour. Try again in ${minutes} minutes: it carries on where it stopped.`, "full");
      }
      try {
        return await askAI({ step, pictures, times, kits, hint }, Math.min(240_000, left));
      } catch (e) {
        // Only what may have cost money counts.
        if (!(e instanceof NoAnswer && e.code === "unusable")) one.free();
        // The self-test may have been fine this morning. This makes it look again.
        if (e instanceof NoAnswer && e.code === "off") await note("trouble", Date.now(), A_DAY);
        throw e;
      }
    },
    { keep: A_DAY, keepFailure: () => 60, again: true },
  );
  // A promise, not a function: the host keeps this copy of the site running until it settles, also when the phone has gone.
  after(finished(name));
  const response = await reply(within(answer, request.nextUrl.searchParams.has("hold") ? began + HOLD - Date.now() : PATIENCE));
  // The rest of the time the page has waited went into sending: from that it knows how much its connection carries.
  response.headers.set("x-pitchlens-waited", String(Date.now() - arrived));
  return response;
}
