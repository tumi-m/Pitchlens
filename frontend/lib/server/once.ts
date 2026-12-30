import { randomUUID } from "node:crypto";
import { getCache } from "@vercel/functions";
import { NoAnswer } from "./ai";

/**
 * Does something that costs money once per name, for every running copy of the site, and keeps what came of it for
 * whoever asks again: a phone whose connection dropped, a browser that sends the same request twice, a second visitor.
 *
 * Copies of the site share only the host's cache. It has no locks, may forget anything, and says "not there" also when
 * it is broken or slow. So one look at it is never believed when believing it costs money, and nothing ever covers a
 * result. If it is gone for good, the work is done again: it is relied on for not paying twice, not for being right.
 */
type Failure = {
  status: number; message: string; code: NoAnswer["code"]; wait?: number; said?: string;
  /** Until when it is the answer to whoever asks, and how often the question has been paid for in vain. */
  until: number; paid: number;
};
type Done = { value: unknown } | { failure: Failure };
/** `at`: the last sign of life of `by`, the copy that is at it. */
type Entry = { at: number; by: string; done?: Done };

const COPY = randomUUID();
/** Work in progress says so this often, in milliseconds. After `SILENT` without a word the copy doing it is gone. */
const BEAT = 15_000;
const SILENT = 45_000;
const LOOK_AGAIN = 1500;
/** Two copies that begin in the same instant have both said so after this long, and one of them steps back. */
const SETTLE = 300;
/** A question that was paid for this often without a usable answer is not asked again that day. The page sends one twice each time it watches. */
const IN_VAIN = 4;
const A_DAY = 86_400_000;

/** What this copy is doing now, and what it did last: a cache that forgets is then no loss on the same copy. */
type Held = { result: Promise<unknown>; until?: number; failed?: Failure; kept?: Promise<void> };
const here = new Map<string, Held>();
const MOST_HERE = 500;

const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** Waits for up to `ms`. */
export async function within<T>(work: Promise<T>, ms: number): Promise<{ value: T } | "working"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work.then((value) => ({ value })), new Promise<"working">((done) => { timer = setTimeout(() => done("working"), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}
/** The cache is allowed to be broken, or slow. */
async function bounded<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    const got = await within(Promise.resolve().then(work), 2000);
    if (got !== "working") return got.value;
    console.error("cache: too slow");
  } catch (e) {
    console.error("cache:", e instanceof Error ? e.message : e);
  }
  return null;
}
const cache = () => getCache({ namespace: "pitchlens", keyHashFunction: (key) => key });
const read = (name: string) => bounded(() => cache().get(name)) as Promise<Entry | null>;
const write = (name: string, entry: Entry, seconds: number) => bounded(() => cache().set(name, entry, { ttl: Math.max(1, Math.round(seconds)), name: "" }));
const isValue = (done: Done | undefined): done is { value: unknown } => !!done && "value" in done;

/** What the copies know of this name, once nobody is at it any more: null if nothing. "working" if that takes longer than until `end`. `met`: somebody is at it. */
async function shared(name: string, end = Infinity, met = () => {}): Promise<Entry | "working" | null> {
  let there = await read(name);
  for (const ms of [200, 400]) if (!there) there = await pause(ms).then(() => read(name));
  while (there && !there.done) {
    met();
    // Only silence means that the copy is gone, not a single look that found nothing.
    if (Date.now() - there.at >= SILENT) return null;
    if (Date.now() + LOOK_AGAIN > end) return "working";
    await pause(LOOK_AGAIN);
    there = (await read(name)) ?? there;
  }
  return there;
}

function outcome(done: Done) {
  if (isValue(done)) return done.value;
  const { status, message, code, wait, said } = done.failure;
  throw new NoAnswer(status, message, code, wait, said);
}

type How = {
  /** Seconds a result is kept, and a failure. */
  keep: number;
  keepFailure: () => number;
  /** Whoever asks wants another try if the last one failed. */
  again?: boolean;
};
/** The result of `work` under this name (hex, or words without spaces): from before, from whoever is at it, or by doing it now. */
export function once<T>(name: string, work: () => Promise<T>, { keep, keepFailure, again }: How): Promise<T> {
  const known = here.get(name);
  if (known && !known.failed && Date.now() < (known.until ?? Infinity)) return known.result as Promise<T>;
  const mine: Held = { result: Promise.resolve() };
  /** Whether this failure is the answer, or another try is worth it. */
  const settled = (f: Failure) => (f.code === "unusable" && f.paid >= IN_VAIN) || (!again && Date.now() < f.until);
  const run = async () => {
    const first = await read(name);
    let joined = !!first && !first.done;
    let there = first?.done ? first : await shared(name, Infinity, () => { joined = true; });
    let last = known?.failed;
    for (;;) {
      if (there === "working") throw new Error("never without an end");
      if (isValue(there?.done)) return there.done.value;
      if (there?.done && there.done.failure.paid >= (last?.paid ?? 0)) last = there.done.failure;
      if (last && (settled(last) || (joined && there?.done))) return outcome({ failure: last });
      let now: Entry | null = null;
      // A mark that got lost would let another copy begin too.
      for (let i = 0; i < 3 && !now; i++) {
        await write(name, { at: Date.now(), by: COPY }, SILENT / 1000);
        await pause(SETTLE);
        now = await read(name);
      }
      if (!now || now.by === COPY) break;
      // Another copy began in the same instant, and spoke last: it does the work.
      joined = true;
      there = await shared(name);
    }
    /** What another copy found meanwhile. Nothing covers a result. */
    let found: { value: unknown } | undefined;
    const say = async (entry: Entry, seconds: number) => {
      const now = await read(name);
      if (isValue(now?.done)) found = now.done;
      else await write(name, entry, seconds);
    };
    // One after the other, so that a late "still at it" never covers what came of it.
    let said: Promise<void> = Promise.resolve();
    const beat = setInterval(() => { said = said.then(() => say({ at: Date.now(), by: COPY }, SILENT / 1000)); }, BEAT);
    try {
      const value = await work();
      clearInterval(beat);
      mine.until = Date.now() + keep * 1000;
      // Whoever waits here gets it now. That the other copies have it too is made sure of behind their back.
      mine.kept = said.then(async () => {
        // A write the cache was too slow for may still arrive, and cover the answer: only one that is there seconds later stays.
        for (const ms of [0, 3000, 1000, 3000]) {
          await pause(ms);
          found = undefined;
          await say({ at: Date.now(), by: COPY, done: { value } }, keep);
          if (found && ms) return;
        }
        console.error("cache: an answer that was paid for could not be shared");
      });
      return value;
    } catch (e) {
      clearInterval(beat);
      const { status, message, code, wait, said: words } = e instanceof NoAnswer ? e : new NoAnswer(500, "Something went wrong on this site.", "retry");
      const seconds = keepFailure();
      const failure: Failure = { status, message, code, wait, said: words, until: Date.now() + seconds * 1000, paid: (last?.paid ?? 0) + (code === "unusable" ? 1 : 0) };
      await said;
      await say({ at: Date.now(), by: COPY, done: { failure } }, failure.paid ? A_DAY / 1000 : seconds);
      if (found) return (found as { value: unknown }).value;
      mine.failed = failure;
      throw e;
    }
  };
  mine.result = run();
  // Also somebody else's failure, read from the cache.
  mine.result.catch((e) => { mine.failed ??= { status: 500, message: "", code: "retry", until: 0, paid: 0, ...(e instanceof NoAnswer && { status: e.status, message: e.message, code: e.code }) }; });
  here.delete(name); // the latest is kept longest
  here.set(name, mine);
  for (const old of here.keys()) if (here.size > MOST_HERE) here.delete(old); else break;
  return mine.result as Promise<T>;
}

/** Settles when this copy has done all it wants to do about this name, also for the other copies. */
export async function finished(name: string) {
  const mine = here.get(name);
  await mine?.result.catch(() => {});
  await mine?.kept;
}

/**
 * What came of the work under this name, waiting for it for up to `ms`: "working" if that was not enough, null if nobody
 * has begun it, "failed" if that was a while ago and says nothing about another try.
 */
export async function look(name: string, ms: number): Promise<{ value: unknown } | "working" | "failed" | null> {
  const end = Date.now() + ms;
  const known = here.get(name);
  if (known && !known.failed && Date.now() < (known.until ?? Infinity)) return within(known.result, ms);
  // It failed here. Another copy may have done better since.
  const there = await shared(name, end);
  if (there === "working") return there;
  const done = there?.done ?? (known?.failed && { failure: known.failed });
  if (!done) return null;
  if (!isValue(done) && Date.now() >= done.failure.until) return "failed";
  return { value: outcome(done) };
}

/** A word for the other copies, for so many seconds. */
export const note = (name: string, word: unknown, seconds: number) => bounded(() => cache().set(name, word, { ttl: seconds, name: "" }));
export const noted = (name: string) => bounded(() => cache().get(name));

/**
 * Whether copies of the site hear each other, also about work that ends after the response has gone: the last sign that
 * any copy left, how many seconds ago, and whether it was another copy. `leave` leaves the next one a little later.
 */
export async function lastSign() {
  const sign = (await noted("sign")) as { by: string; at: number } | null;
  const leave = pause(2000).then(() => note("sign", { by: COPY, at: Date.now() }, 3600));
  return { heard: sign ? { secondsAgo: Math.round((Date.now() - sign.at) / 1000), fromAnotherCopy: sign.by !== COPY } : null, leave };
}
