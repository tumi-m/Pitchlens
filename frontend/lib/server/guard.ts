import { timingSafeEqual } from "node:crypto";

/** Spaces and line breaks around a code are never part of it: the site trims what
 * people type, and a value pasted into the hosting dashboard often carries a newline. */
export function sameSecret(given: string | null, expected: string) {
  if (!given) return false;
  const a = Buffer.from(given.trim());
  const b = Buffer.from(expected.trim());
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** A brake on the owner's bill: questions to the AI per hour. 0 turns it off; the default is about ten matches' worth. */
export function questionsPerHour() {
  const set = (process.env.WATCH_CALLS_PER_HOUR || "").trim();
  const n = Number(set);
  return set && Number.isFinite(n) && n >= 0 ? n : 400;
}
/** The setting that keeps the AI from watching matches, if any. Every match costs real money, so without an access code to ask for it stays off. */
export const watchNeeds = () =>
  ["ANTHROPIC_API_KEY", "VISION_ACCESS_CODE"].find((name) => !(process.env[name] || "").trim()) ?? (questionsPerHour() > 0 ? null : "WATCH_CALLS_PER_HOUR");
export const aiWatches = () => !watchNeeds();
