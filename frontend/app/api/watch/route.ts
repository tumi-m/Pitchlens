import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { NextRequest } from "next/server";
import { z } from "zod";
import { aiWatches, questionsPerHour, sameSecret, watchNeeds } from "@/lib/server/guard";
import { KIT_COLOURS } from "@/lib/reel/reel";
import { SEEN } from "@/lib/reel/watched";

/**
 * Watches a match from still pictures the browser cut out of it. The video never
 * comes here. Each call is one small question; the browser puts the answers together.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const MODEL = "claude-opus-5-6";
const MAX_PICTURES = 60;
/** Vercel refuses bodies over 4.5 MB. */
const MAX_BODY = 4.4 * 1024 * 1024;

const team = z.enum(["A", "B"]);
const KitsAnswer = z.object({
  football: z.boolean().describe("Whether this is a football (soccer) match, futsal and small-sided included"),
  a: z.object({ kit: z.string().describe("Shirt, shorts, socks and bibs, in under 12 words"), colour: z.enum(KIT_COLOURS.map((k) => k.name)) }),
  b: z.object({ kit: z.string(), colour: z.enum(KIT_COLOURS.map((k) => k.name)) }),
});
const StretchAnswer = z.object({
  events: z.array(z.object({ t: z.number(), kind: z.enum(SEEN), team, note: z.string().describe("What shows it, in under 15 words") })),
  ball: z.array(z.object({ from: z.number(), to: z.number(), team })).describe("Spells in which one team has the ball"),
});
const VerdictAnswer = z.object({
  what: z.enum(["goal", "earlier_goal", "shot", "save", "nothing"]),
  t: z.number().describe("When it happens, in seconds"),
  team: team.describe("The attacking team; for a goal, the team it counts for"),
  sure: z.boolean(),
});

const RULES = `You watch amateur football matches filmed from the side, often on one phone, and write down what happens for the teams' statistics. You see still pictures in time order, each labelled with its time in seconds into the video.

Report only what the pictures support. People act on these numbers, so a missed event is better than an invented one. The ball is small and often hidden: use the players too, such as who is chasing whom, how the goalkeeper moves, a team celebrating, or both teams walking back for a kick-off. Goalkeepers often wear a different colour from their team; go by which goal they defend. Do not try to identify anyone.`;

function question(step: string, kits: [string, string], hint: string) {
  const who = `Team A wears: ${kits[0]}. Team B wears: ${kits[1]}.`;
  if (step === "kits")
    return `These pictures are spread over one match. Say whether it is football, and what each of the two teams wears. Ignore the referee, spectators, substitutes and goalkeepers.${hint ? ` ${hint}` : ""}`;
  if (step === "stretch")
    return `${who}

This is one stretch of the match. List its events:
- goal: the ball goes in, or a celebration or a walk back to the centre shows that it did
- shot: an attempt at goal that does not go in
- save: the goalkeeper stops an attempt; "team" is the attacking team
- corner, free_kick, penalty: "team" is the team taking it
- kick_off: both teams in their own halves with the ball on the centre spot; "team" is the team taking it

Doubtful goals and shots belong in the list, because each is looked at again more closely. Corners and free kicks are not looked at again, so list only the ones you can see being taken.

Then give the spells in which one team clearly has the ball. Leave out times when the ball is out of play or you cannot tell. Use only times between the first and the last picture. Warm-ups, breaks and pictures without play have no events and no spells. In a penalty shoot-out after the match, list every kick as a penalty.`;
  return `${who}

These pictures show one moment closely, followed by a few later ones that show what it led to. Someone who watched quickly noted: "${hint}". That note may be wrong.

Decide what happened at this moment:
- goal: it goes in during these pictures
- earlier_goal: they show only what follows a goal scored before the first picture, such as the celebration, the walk back or the kick-off
- shot: an attempt that missed or was blocked
- save: the goalkeeper stopped an attempt
- nothing: none of these

Set "sure" to true for a goal only if you see the ball in the net, or if the players' reaction and the restart leave no other explanation.`;
}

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
/**
 * Why no question will be answered at all, or null if asking again can help. Only someone with the access code
 * gets to read it, so it can say what the owner has to do.
 */
function closed(e: InstanceType<typeof Anthropic.APIError>): string | null {
  const code = (e.error as { error?: { details?: { error_code?: string } } } | undefined)?.error?.details?.error_code ?? "";
  const says = (words: RegExp) => e.status === 400 && words.test(e.message);
  const again = "After that, tap again: it carries on where it stopped.";
  if (/spend_limit_reached$/.test(code) || says(/usage limits/i))
    return `The monthly spending limit of this site's AI account is used up. The owner can raise it in the Anthropic Console. ${again}`;
  if (e.status === 402 || says(/credit|billing/i)) return `This site's AI account has no credit left. The owner can add some in the Anthropic Console. ${again}`;
  if (e.status === 401) return `This site's AI key was not accepted. The owner has to check ANTHROPIC_API_KEY in Vercel, then redeploy. ${again}`;
  if (e.status === 403 || e.status === 404 || says(/retention/i))
    return `This site's AI account may not use this AI model. The owner has to check the key's workspace and its data retention in the Anthropic Console. ${again}`;
  // Only a picture is worth going on without. Anything else would be refused for every question.
  if (e.status === 400 && !/image|media/i.test(`${code} ${e.message}`))
    return "The AI refused this site's question. The owner can find the reason in the log on Vercel.";
  return null;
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
  const schema = { kits: KitsAnswer, stretch: StretchAnswer, look: VerdictAnswer }[step];
  if (!schema) return refuse(404, "Not found");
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
    // The browser asks again where that makes sense. Doing it here would keep it from hearing why.
    const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY!.trim(), timeout: 240_000, maxRetries: 0 });
    const answer = await client.beta.messages.parse(
      {
        model: MODEL,
        max_tokens: 16_000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: RULES,
        output_config: { effort: step === "look" ? "medium" : "low", format: betaZodOutputFormat(schema as z.ZodType) },
        messages: [
          {
            role: "user",
            content: [
              ...pictures.flatMap((p, i) => [
                { type: "text" as const, text: `${times[i].toFixed(1)} s` },
                { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: p.toString("base64") } },
              ]),
              { type: "text", text: question(step, kits, hint) },
            ],
          },
        ],
      },
      { signal: request.signal },
    );
    // What a match really costs shows up in the hosting log; nothing about the match does.
    console.info("watch", step, pictures.length, answer.usage.input_tokens, answer.usage.output_tokens);
    if (answer.stop_reason !== "end_turn" || !answer.parsed_output) return refuse(502, "The AI gave no usable answer.", "unusable");
    return Response.json(answer.parsed_output, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (request.signal.aborted) return refuse(499, "Cancelled.");
    const shut = e instanceof Anthropic.APIError && closed(e);
    if (shut) {
      console.error("watch: refused by the AI account", e.status, e.message);
      return refuse(503, shut, "off");
    }
    if (e instanceof Anthropic.APIError && (e.status === 429 || e.status === 529))
      return refuse(429, "The AI is busy.", "retry", Number(e.headers?.get("retry-after")) || undefined);
    if (e instanceof Anthropic.BadRequestError) {
      console.error("watch: question refused", e.message);
      return refuse(422, "The AI could not read these pictures.", "unusable");
    }
    console.error("watch:", e instanceof Error ? e.message : e);
    // Paid for, but too slow or not in the shape asked for: asking the same again and again would only cost more.
    if (!(e instanceof Anthropic.APIError) || e instanceof Anthropic.APIConnectionTimeoutError) return refuse(502, "The AI gave no usable answer.", "unusable");
    return refuse(502, "The AI could not be reached.", "retry");
  }
}
