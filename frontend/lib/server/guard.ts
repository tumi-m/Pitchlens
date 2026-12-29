import { timingSafeEqual } from "node:crypto";

/** Spaces and line breaks around a code are never part of it: the site trims what
 * people type, and a value pasted into the hosting dashboard often carries a newline. */
export function sameSecret(given: string | null, expected: string) {
  if (!given) return false;
  const a = Buffer.from(given.trim());
  const b = Buffer.from(expected.trim());
  return b.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

/** Every match the AI watches costs real money: without an access code to ask for, it stays off. */
export const aiWatches = () => !!process.env.ANTHROPIC_API_KEY && !!(process.env.VISION_ACCESS_CODE || "").trim();
