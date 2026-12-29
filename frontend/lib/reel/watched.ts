import type { Moment, Side } from "./reel";

/** What the AI answers, and how its answers become a match. Shared by the page and the server; no I/O. */

export const SEEN = ["goal", "shot", "save", "corner", "free_kick", "penalty", "kick_off"] as const;
export type Seen = { t: number; kind: (typeof SEEN)[number]; team: Side; note: string };
export type Spell = { from: number; to: number; team: Side };
export type Kits = [string, string];
/** One stretch of the match, watched at a picture every few seconds. */
export type Stretch = { events: Seen[]; ball: Spell[] };
/** One moment, looked at again closely. `team` is the attacking side, or the side awarded a goal.
 *  `off` is how far from the middle of the look it happened: pictures are sparse out there, so its time is rough. */
export type Verdict = { what: "goal" | "shot" | "save" | "nothing"; t: number; team: Side; sure: boolean; off?: number };

/** What stays with the match. Goals, shots and saves are not here: they are counted from the
 *  moments, so correcting a moment corrects the numbers. */
export type Watched = {
  /** Seconds each side was seen with the ball. */
  ball: [number, number];
  corners: [number, number];
  freeKicks: [number, number];
  /** Share of the match the AI got to see, 0 to 1. */
  seen: number;
};

const near = (a: number, b: number, seconds: number) => Math.abs(a - b) <= seconds;

/** The same event told twice (in two pictures, or on both sides of a cut) counts once. */
export function once(events: Seen[], apart = 15): Seen[] {
  const kept: Seen[] = [];
  for (const e of [...events].sort((a, b) => a.t - b.t))
    if (!kept.some((k) => k.kind === e.kind && k.team === e.team && near(k.t, e.t, apart))) kept.push(e);
  return kept;
}

export type Candidate = { t: number; note: string };
const WEIGHT: Partial<Record<Seen["kind"], number>> = { goal: 4, penalty: 3, save: 2, shot: 1 };

/** Moments worth a second, closer look: what might be a goal first, then shots, corners and unexplained noise. */
export function candidates(events: Seen[], loud: number[], most: number): Candidate[] {
  const wanted = events
    .filter((e) => WEIGHT[e.kind])
    .sort((a, b) => WEIGHT[b.kind]! - WEIGHT[a.kind]! || a.t - b.t)
    .map((e) => ({ t: e.t, note: `${e.kind}: ${e.note}` }));
  // A kick-off in the middle of a half means a goal just before it, even if nobody saw it go in.
  const restarts = events
    .filter((e) => e.kind === "kick_off" && e.t > 60)
    .filter((e) => !events.some((g) => g.kind === "goal" && g.t < e.t && e.t - g.t < 120))
    .map((e) => ({ t: Math.max(0, e.t - 40), note: `a kick-off was seen at ${Math.round(e.t)} s, so there may be a goal shortly before it` }));
  // Much happens in the seconds after a corner, and it can fall between two pictures.
  const corners = events.filter((e) => e.kind === "corner").map((e) => ({ t: e.t + 4, note: `a corner was taken at about ${Math.round(e.t)} s; see what came of it` }));
  const noise = loud.map((t) => ({ t, note: "people shouted here" }));
  const picked: Candidate[] = [];
  for (const c of [...wanted.filter((c) => /^(goal|penalty)/.test(c.note)), ...restarts, ...wanted, ...corners, ...noise]) {
    if (picked.length >= most) break;
    if (!picked.some((p) => near(p.t, c.t, 10))) picked.push(c);
  }
  return picked.sort((a, b) => a.t - b.t);
}

/** Play restarts from the centre after a goal, so two this close are one goal seen from two looks. */
const GOALS_APART = 25;

/** Verdicts as moments. A goal the AI is not sure of is left for a person: the score must not rest on a guess. */
export function momentsFrom(verdicts: Verdict[], id: () => string): Moment[] {
  const kept: Verdict[] = [];
  const rank = { goal: 3, save: 2, shot: 1, nothing: 0 };
  for (const v of [...verdicts].sort((a, b) => rank[b.what] - rank[a.what] || Number(b.sure) - Number(a.sure) || (a.off ?? 0) - (b.off ?? 0)))
    if (v.what !== "nothing" && !kept.some((k) => near(k.t, v.t, k.what === "goal" && v.what === "goal" ? GOALS_APART : 8))) kept.push(v);
  return kept
    .sort((a, b) => a.t - b.t)
    .map((v) => ({
      id: id(),
      t: v.t,
      player: "",
      kind: v.what === "goal" ? (v.sure ? "goal" : "found") : v.what === "save" ? "save" : "chance",
      // A save belongs to the goalkeeper's team.
      side: v.what === "save" ? ((1 - v.team) as Side) : v.team,
    }));
}

const count = (events: Seen[], kind: Seen["kind"]): [number, number] =>
  [0, 1].map((team) => events.filter((e) => e.kind === kind && e.team === team).length) as [number, number];

export function summarise(stretches: Stretch[], seen: number): Watched {
  const events = once(stretches.flatMap((s) => s.events));
  const ball: [number, number] = [0, 0];
  for (const s of stretches.flatMap((x) => x.ball)) ball[s.team] += Math.max(0, s.to - s.from);
  return { ball: [Math.round(ball[0]), Math.round(ball[1])], corners: count(events, "corner"), freeKicks: count(events, "free_kick"), seen };
}

export type StatRow = { label: string; values: [number, number]; percent?: boolean };

export function statRows(watched: Watched, moments: Moment[]): StatRow[] {
  const of = (kind: Moment["kind"], side: Side) => moments.filter((m) => m.kind === kind && m.side === side).length;
  const each = (f: (side: Side) => number): [number, number] => [f(0), f(1)];
  const other = (side: Side) => (1 - side) as Side;
  const total = watched.ball[0] + watched.ball[1];
  const rows: StatRow[] = [];
  // Too little of the ball seen says nothing about a whole match.
  if (total >= 60) {
    const first = Math.round((watched.ball[0] / total) * 100);
    rows.push({ label: "Possession", values: [first, 100 - first], percent: true });
  }
  return [
    ...rows,
    { label: "Shots", values: each((s) => of("goal", s) + of("chance", s) + of("save", other(s))) },
    { label: "On target", values: each((s) => of("goal", s) + of("save", other(s))) },
    { label: "Saves", values: each((s) => of("save", s)) },
    { label: "Corners", values: watched.corners },
    { label: "Free kicks", values: watched.freeKicks },
  ];
}
