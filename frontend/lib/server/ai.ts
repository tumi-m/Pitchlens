import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { KIT_COLOURS } from "@/lib/reel/reel";
import { SEEN } from "@/lib/reel/watched";

const MODEL = "claude-opus-5-6";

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

const ANSWERS = { kits: KitsAnswer, stretch: StretchAnswer, look: VerdictAnswer };
export type Step = keyof typeof ANSWERS;
export const isStep = (step: string): step is Step => Object.hasOwn(ANSWERS, step);

const RULES = `You watch amateur football matches filmed from the side, often on one phone, and write down what happens for the teams' statistics. You see still pictures in time order, each labelled with its time in seconds into the video.

Report only what the pictures support. People act on these numbers, so a missed event is better than an invented one. The ball is small and often hidden: use the players too, such as who is chasing whom, how the goalkeeper moves, a team celebrating, or both teams walking back for a kick-off. Goalkeepers often wear a different colour from their team; go by which goal they defend. Do not try to identify anyone.`;

function question(step: Step, kits: [string, string], hint: string) {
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

These pictures show one moment and what it led to. Someone who watched quickly noted: "${hint}". That note may be wrong.

Decide what happened at this moment:
- goal: it goes in during these pictures
- earlier_goal: they show only what follows a goal scored before the first picture, such as the celebration, the walk back or the kick-off
- shot: an attempt that missed or was blocked
- save: the goalkeeper stopped an attempt
- nothing: none of these

A save and a miss look alike when the ball goes out beside the goal. Then go by how play restarts in the later pictures: with a corner, the goalkeeper got a hand to it or a defender blocked it; with a goal kick, it missed.

A half begins with a kick-off too: warm-ups, breaks and teams lining up for the start of a half are nothing.

Set "sure" to true for a goal only if you see the ball in the net, or if the players' reaction and the restart leave no other explanation.`;
}

/**
 * A question without an answer. `code` tells the page what to do: "off" (no question will be answered), "full" (none
 * for a while), "unusable" (this one never will be), "retry" (ask again, after `wait` seconds if given). Only an
 * "unusable" answer may have cost money. `said`: the AI's own words about the way it was asked, which never hold
 * anything of the match or the account's key.
 */
export class NoAnswer extends Error {
  constructor(readonly status: number, message: string, readonly code: "off" | "full" | "unusable" | "retry", readonly wait?: number, readonly said?: string) {
    super(message);
  }
}

/** Changes with the way questions are asked, so that answers to an older way are not taken for answers to this one. */
export const ASKED_LIKE_THIS = createHash("sha256")
  .update(JSON.stringify([MODEL, RULES, Object.keys(ANSWERS).map((step) => [question(step as Step, ["", ""], "x"), z.toJSONSchema(ANSWERS[step as Step])])]))
  .digest("hex").slice(0, 12);

/** Why no question will be answered at all, or null if asking again can help. It says what the owner has to do. */
function closed(e: InstanceType<typeof Anthropic.APIError>): string | null {
  const theirs = (e.error as { error?: { type?: string; details?: { error_code?: string } } } | undefined)?.error;
  // A machine on the way can refuse too, in its own words. That says nothing about the account.
  if (typeof theirs?.type !== "string") return null;
  const code = theirs.details?.error_code ?? "";
  const says = (words: RegExp) => e.status === 400 && words.test(e.message);
  if (/spend_limit_reached$/.test(code) || says(/usage limits/i))
    return "The monthly spending limit of this site's AI account is used up. The owner can raise it in the Anthropic Console.";
  if (e.status === 402 || says(/credit|billing/i)) return "This site's AI account has no credit left. The owner can add some in the Anthropic Console.";
  if (e.status === 401) return KEY_REFUSED;
  if (e.status === 403 || e.status === 404 || says(/retention/i))
    return "This site's AI account may not use this AI model. The owner has to check the key's workspace and its data retention in the Anthropic Console.";
  // Only a picture, or too many of them, is worth going on without. Anything else would be refused for every question.
  if (e.status === 400 && !/image|media|too long/i.test(`${code} ${e.message}`))
    return "The AI refused this site's question. The owner can find the reason in the log on Vercel.";
  return null;
}

const KEY_REFUSED = "This site's AI key was not accepted. The owner has to check ANTHROPIC_API_KEY in Vercel, then redeploy.";

type Question = { step: Step; pictures: Buffer[]; times: number[]; kits: [string, string]; hint: string };
/** Puts one question to the AI. Throws `NoAnswer` when there is none. */
export async function askAI({ step, pictures, times, kits, hint }: Question, timeout: number) {
  const apiKey = process.env.ANTHROPIC_API_KEY!.trim();
  // Curly quotes or a space from a notes app: such a key cannot even be sent.
  if (!/^[\x21-\x7e]+$/.test(apiKey)) throw new NoAnswer(503, KEY_REFUSED, "off");
  const format = betaZodOutputFormat(ANSWERS[step] as z.ZodType);
  const began = Date.now();
  // What a match really costs shows up in the hosting log; nothing about the match does.
  const log = (end: string, usage?: { input_tokens: number; output_tokens: number }) =>
    console.info(JSON.stringify({ watch: step, end, pictures: pictures.length, seconds: Math.round((Date.now() - began) / 1000), in: usage?.input_tokens, out: usage?.output_tokens }));
  try {
    // The browser asks again where that makes sense. Doing it here would keep it from hearing why.
    const client = new Anthropic({ apiKey, timeout, maxRetries: 0 });
    const answer = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16_000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: RULES,
      output_config: { effort: step === "look" ? "medium" : "low", format },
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
    });
    log(answer.stop_reason ?? "", answer.usage);
    const text = answer.content.map((c) => (c.type === "text" ? c.text : "")).join("");
    try {
      if (answer.stop_reason === "end_turn") return format.parse(text);
    } catch {} // The reason would quote the AI, so it is not logged.
    throw new NoAnswer(502, "The AI gave no usable answer.", "unusable");
  } catch (e) {
    if (e instanceof NoAnswer) throw e;
    log(e instanceof Anthropic.APIError ? `${e.status ?? e.constructor.name}` : "failed");
    const said = e instanceof Anthropic.BadRequestError ? e.message.slice(0, 300) : undefined;
    const shut = e instanceof Anthropic.APIError && closed(e);
    if (shut) {
      console.error("watch: refused by the AI account", e.status, e.message);
      throw new NoAnswer(503, shut, "off", undefined, said);
    }
    if (e instanceof Anthropic.APIError && (e.status === 429 || e.status === 529))
      throw new NoAnswer(429, "The AI is busy.", "retry", Number(e.headers?.get("retry-after")) || undefined);
    if (e instanceof Anthropic.BadRequestError) {
      console.error("watch: question refused", e.message);
      throw new NoAnswer(422, "The AI could not read these pictures.", "unusable", undefined, said);
    }
    console.error("watch:", e instanceof Error ? e.message : e);
    // It was at it when the line broke, or too slow. Probably paid for: asking the same again and again would only cost more.
    if (e instanceof Anthropic.APIConnectionError && Date.now() - began > 20_000) throw new NoAnswer(502, "The AI gave no usable answer.", "unusable");
    throw new NoAnswer(502, "The AI could not be reached.", "retry");
  }
}
