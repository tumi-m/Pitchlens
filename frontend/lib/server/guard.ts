import { createHash, timingSafeEqual } from "node:crypto";

/** Spaces and line breaks around a code are never part of it: the site trims what
 * people type, and a value pasted into the hosting dashboard often carries a newline. */
export function sameSecret(given: string | null, expected: string) {
  if (!given) return false;
  const a = Buffer.from(given.trim());
  const b = Buffer.from(expected.trim());
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** A brake on the owner's bill: questions to the AI per hour, for each running copy of the site. 0 turns it off; the default is five to ten matches of 40 minutes. */
export function questionsPerHour() {
  const set = (process.env.WATCH_CALLS_PER_HOUR || "").trim();
  const n = Number(set);
  return set && Number.isFinite(n) && n >= 0 ? n : 400;
}
/** The setting the AI needs before it can watch matches, if any is missing. Every match costs real money, so without an access code to ask for it stays off. */
export const watchNeeds = () => ["ANTHROPIC_API_KEY", "VISION_ACCESS_CODE"].find((name) => !(process.env[name] || "").trim()) ?? null;
export const aiWatches = () => !watchNeeds() && questionsPerHour() > 0;

/**
 * The different wrong codes each address sent this hour, as this running copy of the site saw them. An old code that a
 * phone still sends counts once, however often it is sent: only somebody who is guessing sends many. Not shared: a
 * guesser must not be able to fill the cache.
 */
const wrong = new Map<string, { hour: number; codes: Set<string> }>();
const GUESSES = 20;
/**
 * What is wrong with the access code sent along, or null. After many different wrong ones from an address, its next
 * ones are not even looked at. `code`: with "access" the page forgets the code it sent; "full" says nothing about it.
 * `x-pitchlens-key` is for the owner's own tools, whose store of secrets sends the code along unseen.
 */
export function codeProblem(headers: Headers, expected: string): { status: 401 | 429; detail: string; code: "access" | "full" } | null {
  const hour = Math.floor(Date.now() / 3_600_000);
  // Vercel sets this itself, whatever the sender wrote there. Elsewhere it is missing and nothing is counted.
  const address = headers.get("x-vercel-forwarded-for") ?? "";
  // One household has a whole range of the long kind of address.
  const from = address.includes(":") ? address.split(":").slice(0, 4).join(":") : address;
  const seen = wrong.get(from);
  const codes = seen?.hour === hour ? seen.codes : new Set<string>();
  if (codes.size >= GUESSES) return { status: 429, detail: "Too many wrong access codes from this connection. Try again in an hour.", code: "full" };
  const sent = ["x-pitchlens-access", "x-pitchlens-key"].map((name) => headers.get(name)?.trim()).filter((code) => !!code) as string[];
  if (sent.map((code) => sameSecret(code, expected)).includes(true)) return null;
  if (!sent.length) return { status: 401, detail: "Enter the access code to continue.", code: "access" };
  if (from) {
    for (const code of sent) codes.add(createHash("sha256").update(code).digest("base64"));
    wrong.delete(from);
    wrong.set(from, { hour, codes });
    if (wrong.size > 5000) wrong.delete(wrong.keys().next().value!);
    if (codes.size >= GUESSES) console.warn("access: many wrong codes from one address");
  }
  return { status: 401, detail: "That access code was not accepted.", code: "access" };
}
