import type { Watched } from "./watched";

/** A match reel: moments, tagged by a person or found by the AI, and the clips they become. */

/** "found": picked out by its noise, nobody has looked yet. "kept": looked at, worth showing, belongs to neither side. */
export type MomentKind = "goal" | "chance" | "save" | "highlight" | "found" | "kept";
export type Side = 0 | 1;
export type Moment = {
  id: string;
  kind: MomentKind;
  side: Side;
  /** Seconds into the video. */
  t: number;
  player: string;
  /** Only the celebration or the walk back was seen: the goal itself lies some time before `t`. */
  after?: boolean;
};
/** `colours` are the two kits, as #rrggbb. `kickOff`: seconds into the video when play starts (left out: 0).
 *  `partial`: some of the match was never seen, so there may be goals nobody knows of. */
export type ReelMatch = { teams: [string, string]; colours: [string, string]; moments: Moment[]; kickOff?: number; partial?: boolean; watched?: Watched };
/** Colours may be left out: the defaults stand in. */
export type ReelInput = Omit<ReelMatch, "colours"> & Partial<Pick<ReelMatch, "colours">>;

export const DEFAULT_TEAMS: [string, string] = ["Home", "Away"];
export const DEFAULT_COLOURS: [string, string] = ["#e5484d", "#3b82f6"];
export const KIT_COLOURS: { name: string; hex: string }[] = [
  { name: "Red", hex: "#e5484d" },
  { name: "Orange", hex: "#f97316" },
  { name: "Yellow", hex: "#facc15" },
  { name: "Green", hex: "#22a35a" },
  { name: "Blue", hex: "#3b82f6" },
  { name: "Purple", hex: "#7c3aed" },
  { name: "White", hex: "#f8fafc" },
  { name: "Black", hex: "#16181d" },
];

/** How bright a colour looks, 0 to 1 (WCAG relative luminance). */
export function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Text on a kit colour: white while it keeps 3:1 (enough for large bold text), else black. */
export const inkOn = (hex: string) => (luminance(hex) > 0.3 ? "#0a0c12" : "#ffffff");

export const KINDS: { kind: MomentKind; label: string }[] = [
  { kind: "goal", label: "Goal" },
  { kind: "chance", label: "Chance" },
  { kind: "save", label: "Save" },
  { kind: "highlight", label: "Skill" },
];
export const kindLabel = (kind: MomentKind) =>
  KINDS.find((k) => k.kind === kind)?.label ?? (kind === "found" ? "Found" : "Highlight");
/** Whether anyone said which team this moment belongs to. */
export const hasSide = (moment: Moment) => moment.kind !== "found" && moment.kind !== "kept";
/** The score is only known once every found moment has been looked at: one of them may be a goal. */
export const scoreKnown = ({ moments, partial }: Pick<ReelMatch, "moments" | "partial">) => !partial && !moments.some((m) => m.kind === "found");

/** People tag just after they see it: most of a clip is the build-up. */
export const CLIP_BEFORE = 9;
/** Where only the celebration was seen, the goal was a while before it. */
export const CLIP_BEFORE_AFTERMATH = 30;
export const CLIP_AFTER = 5;
/** More than the AI ever finds: whatever did not fit would be missing from the score. */
export const MAX_MOMENTS = 250;

export type Clip = { from: number; to: number; moments: Moment[] };

export const byTime = (moments: Moment[]) => [...moments].sort((a, b) => a.t - b.t);

/** Clips in match order. Moments whose clips overlap share one, so no second plays twice. */
export function clipsFor(moments: Moment[], duration: number): Clip[] {
  const clips: Clip[] = [];
  for (const moment of byTime(moments)) {
    const from = Math.max(0, moment.t - (moment.after ? CLIP_BEFORE_AFTERMATH : CLIP_BEFORE));
    const to = Math.min(duration, moment.t + CLIP_AFTER);
    if (to - from < 0.5) continue;
    const last = clips[clips.length - 1];
    if (last && from <= last.to) {
      last.to = Math.max(last.to, to);
      last.moments.push(moment);
    } else clips.push({ from, to, moments: [moment] });
  }
  return clips;
}

export const reelSeconds = (clips: Clip[]) => clips.reduce((sum, c) => sum + c.to - c.from, 0);

// ------------------------------------------------ the share reel's extra parts
export const OPENING_SECONDS = 1.6;
export const CLOSING_SECONDS = 3;
export const REPLAY_SLOWDOWN = 2;
const REPLAY_BEFORE = 3;
const REPLAY_AFTER = 1.5;

export type Replay = { from: number; to: number; goal: Moment };

/** The stretch shown again slowly after a clip: around its last goal, or null without one. */
export function replayFor(clip: Clip): Replay | null {
  const goal = byTime(clip.moments).filter((m) => m.kind === "goal" && !m.after).pop(); // nobody knows when that one went in
  if (!goal) return null;
  const from = Math.max(clip.from, goal.t - REPLAY_BEFORE);
  const to = Math.min(clip.to, goal.t + REPLAY_AFTER);
  return to - from < 0.5 ? null : { from, to, goal };
}

/**
 * How long the share reel plays: opening card, clips, replays and closing card.
 * `extras` false: only the clips, for a recording whose sound cannot pause.
 */
export function shareSeconds(clips: Clip[], { replays = true, extras = true, partial = false }: { replays?: boolean; extras?: boolean; partial?: boolean } = {}) {
  if (!clips.length || !extras) return reelSeconds(clips);
  const again = replays ? clips.map(replayFor) : [];
  return (
    OPENING_SECONDS + reelSeconds(clips) + (scoreKnown({ moments: clips.flatMap((c) => c.moments), partial }) ? CLOSING_SECONDS : 0) +
    again.reduce((sum, r) => sum + (r ? (r.to - r.from) * REPLAY_SLOWDOWN : 0), 0)
  );
}

export const POP_SECONDS = 1.2;
const POP_RISE = 0.15;
/** How strongly the score reacts, 0 to 1, a time after a goal: up at once, then easing back. */
export function goalPop(since: number) {
  if (!(since > 0 && since < POP_SECONDS)) return 0;
  if (since < POP_RISE) return 1 - (1 - since / POP_RISE) ** 2;
  const back = (since - POP_RISE) / (POP_SECONDS - POP_RISE);
  return 1 - back * back * (3 - 2 * back);
}

/** The match minute as people say it: the first minute after kick-off is 1′. */
export const minuteOf = (t: number, kickOff = 0) => `${Math.floor(Math.max(0, t - kickOff) / 60) + 1}′`;

/** A side's goals by scorer, in the order they first scored. Goals without a name are "Goal". */
export function scorersOf(moments: Moment[], side: Side, kickOff = 0): { name: string; minutes: string }[] {
  const scorers = new Map<string, string[]>();
  for (const m of byTime(moments)) {
    if (m.kind !== "goal" || m.side !== side) continue;
    const name = m.player.trim() || "Goal";
    scorers.set(name, [...(scorers.get(name) ?? []), minuteOf(m.t, kickOff)]);
  }
  return [...scorers].map(([name, minutes]) => ({ name, minutes: minutes.join(" ") }));
}

/** Lays items out in at most `lines` lines; those that do not fit become "+N more". */
export function flow(items: string[], lines: number, fits: (line: string) => boolean): string[] {
  for (let shown = items.length; shown >= 0; shown--) {
    const rows: string[] = [];
    const rest = items.length - shown;
    for (const item of rest ? [...items.slice(0, shown), `+${rest} more`] : items) {
      const joined = `${rows[rows.length - 1]}, ${item}`;
      if (rows.length && fits(joined)) rows[rows.length - 1] = joined;
      else rows.push(item);
    }
    if (rows.length <= lines) return rows;
  }
  return [];
}

/** Shares lines between two lists: half each, and what one does not need goes to the other. */
export function shareLines([a, b]: [number, number], lines: number): [number, number] {
  const first = Math.min(a, Math.max(Math.ceil(lines / 2), lines - b));
  return [first, Math.min(b, lines - first)];
}

/** The score at a time in the video, from the tagged goals (a goal counts from its moment). */
export function scoreAt(moments: Moment[], t: number): [number, number] {
  const score: [number, number] = [0, 0];
  for (const m of moments) if (m.kind === "goal" && m.t <= t) score[m.side]++;
  return score;
}
export const finalScore = (moments: Moment[]) => scoreAt(moments, Infinity);

/** What a clip is about at a time: the latest moment reached, else the first one coming. */
export function momentAt(clip: Clip, t: number): Moment {
  const reached = clip.moments.filter((m) => m.t <= t);
  return reached[reached.length - 1] ?? clip.moments[0];
}
export const captionOf = (moment: Moment, teams: [string, string]) => {
  const who = moment.player.trim() || (hasSide(moment) ? teams[moment.side] : "");
  return moment.kind === "found" ? who : [kindLabel(moment.kind), who].filter(Boolean).join(" · ");
};
export const captionAt = (clip: Clip, t: number, teams: [string, string]) => captionOf(momentAt(clip, t), teams);

/** Ready to paste into the team's group chat. */
export function reelSummary({ teams, moments, partial }: Pick<ReelMatch, "teams" | "moments" | "partial">): string {
  if (!scoreKnown({ moments, partial })) return `${teams[0]} v ${teams[1]}`;
  const [a, b] = finalScore(moments);
  const lines = [`${teams[0]} ${a}–${b} ${teams[1]}`];
  for (const side of [0, 1] as const) {
    const scorers = new Map<string, number>();
    for (const m of byTime(moments)) {
      const name = m.player.trim();
      if (m.kind === "goal" && m.side === side && name) scorers.set(name, (scorers.get(name) ?? 0) + 1);
    }
    if (scorers.size)
      lines.push(`${teams[side]}: ${[...scorers].map(([n, c]) => (c > 1 ? `${n} ×${c}` : n)).join(", ")}`);
  }
  return lines.join("\n");
}

const fileBase = (teams: [string, string]) =>
  teams.join(" vs ").replace(/[^\p{L}\p{N} -]/gu, "").trim().replace(/\s+/g, "-") || "match";
export const reelFileName = (teams: [string, string]) => `${fileBase(teams)}-highlights.mp4`;
export const posterFileName = (teams: [string, string]) => `${fileBase(teams)}-poster.png`;

// ---------------------------------------------------------------- saved tags
// Only the tags are saved. The video stays where it is on the phone: copying a
// 3 GB match into browser storage fails on most of them.
const STORE = "pitchlens-reels";
const KEEP = 20;
type Saved = Record<string, ReelInput & { at: number }>;

export const reelKey = (file: { name: string; size: number }) => `${file.name}|${file.size}`;

function readAll(): Saved {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) || "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
}

/** The tags saved for this file, or null. Anything malformed is dropped. */
function goodWatched(saved: unknown): Watched | undefined {
  const w = saved as Watched | null | undefined;
  const pair = (p: unknown) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isFinite(n) && n >= 0);
  const list = <T>(x: T[] | undefined) => (Array.isArray(x) ? x.filter(Boolean) : []);
  return w && pair(w.ball) && pair(w.corners) && pair(w.freeKicks) && Number.isFinite(w.seen)
    ? { ...w, missed: list(w.missed), unread: list(w.unread), unlooked: list(w.unlooked), told: list(w.told) }
    : undefined;
}

export function loadReel(key: string): ReelMatch | null {
  const saved = readAll()[key];
  if (!saved || !Array.isArray(saved.moments) || !Array.isArray(saved.teams)) return null;
  const moments = saved.moments.filter(
    (m) =>
      m && typeof m.id === "string" && Number.isFinite(m.t) && m.t >= 0 && (m.side === 0 || m.side === 1) &&
      typeof m.player === "string" && (m.kind === "found" || m.kind === "kept" || KINDS.some((k) => k.kind === m.kind)),
  );
  // Tags saved before teams had colours have none.
  const colour = (side: Side) => {
    const hex: unknown = Array.isArray(saved.colours) ? saved.colours[side] : null;
    return typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? hex : DEFAULT_COLOURS[side];
  };
  const at: unknown = saved.kickOff;
  const kickOff = typeof at === "number" && Number.isFinite(at) && at > 0 ? at : 0;
  return { teams: [String(saved.teams[0] ?? ""), String(saved.teams[1] ?? "")], colours: [colour(0), colour(1)], moments, kickOff, watched: goodWatched(saved.watched) };
}

/** Says that a menu link was tapped, with where it goes. An open match can hold it back. */
export const LEAVING = "pitchlens-leaving";

/** The matches made on this device, newest first: watched by the AI or tagged by hand. */
export const savedReels = () =>
  Object.entries(readAll())
    .sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0))
    .flatMap(([key]) => {
      const match = loadReel(key);
      if (!match || !(match.watched || match.moments.some((m) => m.kind !== "found"))) return [];
      const teams = match.teams.map((t, i) => t.trim() || DEFAULT_TEAMS[i]) as [string, string];
      return [{ key, video: key.slice(0, key.lastIndexOf("|")), match: { ...match, teams } }];
    });

/** false when the browser refused to save (private window, storage full). */
export function saveReel(key: string, match: ReelInput): boolean {
  try {
    const all = { ...readAll(), [key]: { ...match, at: Date.now() } };
    const recent = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP);
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(recent)));
    return true;
  } catch {
    return false;
  }
}
