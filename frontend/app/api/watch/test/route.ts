import { unstable_cache } from "next/cache";
import { NoAnswer, askAI, type Step } from "@/lib/server/ai";
import { aiWatches, watchNeeds } from "@/lib/server/guard";

/**
 * Whether the AI really answers on this site: its key, its credit and the way it is asked. Anyone may read this,
 * without the access code, so it must not be a way to spend the owner's money. A good answer costs about two cents
 * and is kept for the day, for every copy of the site. A plain refusal costs nothing and is asked about again after a
 * minute. Anything in between was partly paid for: that copy of the site waits an hour.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

/** A drawn pitch: five players in yellow, five in black. */
const PICTURE = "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";

type Tested = { works: boolean | null; saw?: string[]; detail?: string; said?: string; at: string };
class PartlyPaid extends Error {
  constructor(readonly reason: unknown) {
    super("Not every question was answered.");
  }
}

async function ask(step: Step, again = true): Promise<unknown> {
  try {
    return await askAI({ step, pictures: [Buffer.from(PICTURE, "base64")], times: [0], kits: ["yellow shirts", "black shirts"], hint: "" }, { timeout: 50_000 });
  } catch (e) {
    if (!again || !(e instanceof NoAnswer) || e.code !== "retry") throw e;
    await new Promise((done) => setTimeout(done, 1000 * Math.min(10, e.wait ?? 3)));
    return ask(step, false);
  }
}

/** Only a good answer is kept: this throws otherwise. The day is part of the key, because an old entry would be served first and hide what is wrong now. */
const tested = unstable_cache(
  async (_day: string): Promise<Tested> => {
    // One question shows whether the account is refused, before the others are paid for.
    const kits = (await ask("kits").catch((e) => {
      throw e instanceof NoAnswer && (e.code !== "unusable" || e.status === 422) ? e : new PartlyPaid(e);
    })) as { a: { colour: string }; b: { colour: string } };
    // Each kind of question has its own form, and any of them could be refused.
    await Promise.all([ask("stretch"), ask("look")]).catch((e) => {
      throw new PartlyPaid(e);
    });
    return { works: true, saw: [kits.a.colour, kits.b.colour].sort(), at: new Date().toISOString() };
  },
  ["watch-test", process.env.VERCEL_GIT_COMMIT_SHA ?? ""],
  { revalidate: 86_400 },
);

/** Busy or slow says nothing about the site: only a refusal does. */
function explain(e: unknown): Tested {
  const at = new Date().toISOString();
  if (e instanceof NoAnswer) return { works: e.code === "off" || e.status === 422 ? false : null, detail: e.message, said: e.said, at };
  console.error("watch test:", e);
  return { works: null, detail: "The test could not run.", at };
}

/** What this copy of the site knows, and until when. Many visitors at once are one test. */
let last: { until: number; result: Promise<Tested> } | null = null;

function test() {
  const day = new Date().toISOString().slice(0, 10);
  const mine = { until: Infinity, result: null as unknown as Promise<Tested> };
  mine.result = tested(day).then(
    (good) => {
      mine.until = Date.parse(day) + 86_400_000;
      return good;
    },
    (e: unknown) => {
      mine.until = Date.now() + (e instanceof PartlyPaid ? 3_600_000 : 60_000);
      return explain(e instanceof PartlyPaid ? e.reason : e);
    },
  );
  return mine;
}

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  if (!aiWatches()) return Response.json({ works: false, needs: watchNeeds() }, { headers });
  if (!last || Date.now() >= last.until) last = test();
  return Response.json(await last.result, { headers });
}
