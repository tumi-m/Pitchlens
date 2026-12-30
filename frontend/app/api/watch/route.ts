import { NextRequest } from "next/server";
import { z } from "zod";
import { NoAnswer, askAI, isStep } from "@/lib/server/ai";
import { aiWatches, questionsPerHour, sameSecret, watchNeeds } from "@/lib/server/guard";

/**
 * Watches a match from still pictures the browser cut out of it. The video never
 * comes here. Each call is one small question; the browser puts the answers together.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MAX_PICTURES = 60;
/** Vercel refuses bodies over 4.5 MB. */
const MAX_BODY = 4.4 * 1024 * 1024;

/** `wait`: seconds after which it is worth asking again. */
const refuse = (status: number, detail: string, code?: string, wait?: number) =>
  Response.json({ detail, code, wait }, { status, headers: { "Cache-Control": "no-store" } });

/** Each running copy of the site counts for itself: the firm limit is the monthly spend limit of the AI account. */
let hour = 0;
let asked = 0;
function overBudget() {
  const now = Math.floor(Date.now() / 3_600_000);
  if (now !== hour) [hour, asked] = [now, 0];
  return ++asked > questionsPerHour();
}

export function GET() {
  return Response.json({ available: aiWatches(), needs: watchNeeds() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  if (!aiWatches()) return refuse(503, "Watching by AI is not set up on this site.", "off");
  const origin = request.headers.get("origin");
  let from: string | null = null;
  try {
    from = origin ? new URL(origin).host : null;
  } catch {}
  if (!from || from !== request.headers.get("host")) return refuse(403, "Cross-origin request rejected.");
  const sent = request.headers.get("x-pitchlens-access");
  if (!sameSecret(sent, process.env.VISION_ACCESS_CODE!))
    return refuse(401, sent ? "That access code was not accepted." : "Enter the access code to continue.", "access");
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
    if (pictures.reduce((sum, p) => sum + p.length, 0) > MAX_BODY) return refuse(413, "Too many pictures at once.");
  } catch {
    return refuse(400, "The pictures could not be read.");
  }
  if (overBudget()) return refuse(429, "The AI has watched a lot of football this hour. Try again in an hour: it carries on where it stopped.", "full");

  try {
    const answer = await askAI({ step, pictures, times, kits, hint }, { signal: request.signal });
    return Response.json(answer, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (request.signal.aborted) return refuse(499, "Cancelled.");
    if (!(e instanceof NoAnswer)) throw e;
    return refuse(e.status, e.code === "off" ? `${e.message} Once that is put right, tap again: it carries on where it stopped.` : e.message, e.code, e.wait);
  }
}
