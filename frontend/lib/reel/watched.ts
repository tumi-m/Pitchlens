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
export type Verdict = { what: "goal" | "earlier_goal" | "shot" | "save" | "nothing"; t: number; team: Side; sure: boolean; off?: number };

/** What stays with the match. Goals, shots and saves are not here: they are counted from the
 *  moments, so correcting a moment corrects the numbers. */
export type Watched = {
  /** Seconds each side was seen with the ball. */
  ball: [number, number];
  corners: [number, number];
  freeKicks: [number, number];
  /** Share of the match the AI got to see, 0 to 1. */
  seen: number;
  /** Stretches it never got to see, in seconds. */
  missed?: [number, number][];
  /** When the AI's own moments were, so that watching the rest later does not bring back what a person removed. */
  told?: number[];
};

const other = (side: Side) => (1 - side) as Side;
const near = (a: number, b: number, seconds: number) => Math.abs(a - b) <= seconds;

/** The same event told twice (in two pictures, or on both sides of a cut) counts once. */
export function once(events: Seen[], apart = 15): Seen[] {
  const kept: Seen[] = [];
  for (const e of [...events].sort((a, b) => a.t - b.t))
    if (!kept.some((k) => k.kind === e.kind && k.team === e.team && near(k.t, e.t, apart))) kept.push(e);
  return kept;
}

/** `goal`: it may be one, so it is never left out. `spread`: nobody knows quite when, so the pictures are spread out. */
export type Candidate = { t: number; note: string; goal?: boolean; spread?: boolean };
/** From a goal to its kick-off, at most. Where it is looked for, seconds before the kick-off. */
export const BEFORE_RESTART = 45;

/**
 * Moments worth a second, closer look, in match order. Whatever may be a goal is always in, then shots
 * and saves up to `most`, then corners and unexplained noise while there are fewer than `fill`.
 */
export function candidates(events: Seen[], loud: number[], { most, fill }: { most: number; fill: number }): Candidate[] {
  const of = (...kinds: Seen["kind"][]) =>
    events.filter((e) => kinds.includes(e.kind)).sort((a, b) => a.t - b.t).map((e): Candidate => ({ t: e.t, note: `${e.kind}: ${e.note}` }));
  const goals = events.filter((e) => e.kind === "goal").map((e) => e.t);
  const kicks = events.filter((e) => e.kind === "kick_off").map((e) => e.t).sort((a, b) => a - b);
  // A kick-off in the middle of a half means a goal since the one before it, even if nobody saw it go in.
  const restarts = kicks
    .filter((k, i) => k > 60 && !kicks.slice(0, i).some((before) => k - before < 15))
    .filter((k) => {
      const since = Math.max(-1, ...kicks.filter((before) => before <= k - 15));
      return !goals.some((g) => g > since && g < k && k - g < 120);
    })
    .map((k): Candidate => ({ t: Math.max(0, k - BEFORE_RESTART / 2), goal: true, spread: true, note: `a kick-off was seen at ${Math.round(k)} s, so there may be a goal shortly before it` }));
  // Much happens in the seconds after a corner, and it can fall between two pictures.
  const corners = events.filter((e) => e.kind === "corner").map((e): Candidate => ({ t: e.t + 4, note: `a corner was taken at about ${Math.round(e.t)} s; see what came of it` }));
  const noise = loud.map((t): Candidate => ({ t, note: "people shouted here" }));
  const picked: Candidate[] = [];
  const add = (list: Candidate[], most: number) => {
    for (const c of list) if (picked.length < most && !picked.some((p) => !p.spread && near(p.t, c.t, 10))) picked.push(c);
  };
  add([...of("goal"), ...of("penalty")].map((c) => ({ ...c, goal: true })), Infinity);
  add(restarts, Infinity);
  add([...of("save"), ...of("shot")], most);
  add([...corners, ...noise], Math.min(most, fill));
  return picked.sort((a, b) => a.t - b.t);
}

/** After a goal play restarts from the centre, so two this close with no kick-off between them may be one. */
const GOALS_APART = 25;
/** Players celebrate and walk back for at most about this long. */
const WALK_BACK = 90;
/** Further from the middle of a look than this, its pictures are too sparse to say when. */
const ROUGH = 5;

/** Verdicts as moments. A goal the AI is not sure of is left for a person: the score must not rest on a guess. */
export function momentsFrom(verdicts: Verdict[], kickOffs: number[], id: () => string): Moment[] {
  const restarted = (a: number, b: number) => kickOffs.some((k) => k > Math.min(a, b) + 2 && k <= Math.max(a, b));
  const rough = (v: Verdict) => (v.off ?? 0) > ROUGH;
  const best = (list: Verdict[]) => [...list].sort((a, b) => Number(b.sure) - Number(a.sure) || (a.off ?? 0) - (b.off ?? 0));
  const kept: Verdict[] = [];
  for (const g of best(verdicts.filter((v) => v.what === "goal"))) {
    const close = kept.filter((k) => near(k.t, g.t, GOALS_APART) && !restarted(k.t, g.t));
    if (kept.some((k) => near(k.t, g.t, 8)) || close.some((k) => rough(k) || rough(g))) continue; // one goal, seen from two looks
    kept.push(close.length ? { ...g, sure: false } : g);
  }
  // Only its aftermath was seen: news if no goal is known that it can belong to.
  for (const e of best(verdicts.filter((v) => v.what === "earlier_goal")))
    if (!kept.some((k) => k.t > e.t - WALK_BACK && k.t < e.t + 8 && !restarted(k.t, e.t))) kept.push({ ...e, what: "goal", sure: false });
  for (const v of [...best(verdicts.filter((v) => v.what === "save")), ...best(verdicts.filter((v) => v.what === "shot"))])
    if (!kept.some((k) => near(k.t, v.t, 8))) kept.push(v);
  return kept
    .sort((a, b) => a.t - b.t)
    .map((v) => ({
      id: id(),
      t: v.t,
      player: "",
      kind: v.what === "goal" ? (v.sure ? "goal" : "found") : v.what === "save" ? "save" : "chance",
      // A save belongs to the goalkeeper's team.
      side: v.what === "save" ? other(v.team) : v.team,
    }));
}

/** People tap after they have seen it, and later still at 4×: a tag belongs to what happened just before it. */
const TAPPED_AFTER = 15;
/** What the AI found that a person has not already tagged. Where they said "chance" and it saw a goal, it asks. */
export function newMoments(mine: Moment[], found: Moment[]): Moment[] {
  const said = (f: Moment, ...kinds: Moment["kind"][]) => mine.some((m) => kinds.includes(m.kind) && m.t >= f.t - 5 && m.t <= f.t + TAPPED_AFTER);
  return found
    .filter((f) => !said(f, "goal") && (f.kind === "goal" || !said(f, "chance", "save", "kept")))
    .map((f) => (f.kind === "goal" && said(f, "chance", "save") ? { ...f, kind: "found" } : f));
}

/** Where goal minutes count from: the first kick-off, unless the match was clearly under way before it. */
export function matchStart(stretches: Stretch[], duration: number): number {
  const events = stretches.flatMap((s) => s.events);
  const first = Math.min(...events.filter((e) => e.kind === "kick_off").map((e) => e.t));
  if (!(first < Math.min(900, duration / 3))) return 0;
  if (events.some((e) => e.kind !== "kick_off" && e.t < first)) return 0;
  const played = stretches.flatMap((s) => s.ball).reduce((sum, b) => sum + Math.max(0, Math.min(b.to, first) - b.from), 0);
  return played > 20 ? 0 : Math.floor(first);
}

/** The same results with the teams the other way round. */
export function flip(watched: Watched, moments: Moment[]) {
  const turn = ([a, b]: [number, number]): [number, number] => [b, a];
  return {
    watched: { ...watched, ball: turn(watched.ball), corners: turn(watched.corners), freeKicks: turn(watched.freeKicks) },
    moments: moments.map((m) => ({ ...m, side: other(m.side) })),
  };
}

const count = (events: Seen[], kind: Seen["kind"]): [number, number] =>
  [0, 1].map((team) => events.filter((e) => e.kind === kind && e.team === team).length) as [number, number];

export function summarise(stretches: Stretch[], seen: number, missed: [number, number][] = []): Watched {
  const events = once(stretches.flatMap((s) => s.events));
  const ball: [number, number] = [0, 0];
  for (const s of stretches.flatMap((x) => x.ball)) ball[s.team] += Math.max(0, s.to - s.from);
  return { ball: [Math.round(ball[0]), Math.round(ball[1])], corners: count(events, "corner"), freeKicks: count(events, "free_kick"), seen, missed };
}

export type StatRow = { label: string; values: [number, number]; percent?: boolean };

export function statRows(watched: Watched, moments: Moment[]): StatRow[] {
  const of = (kind: Moment["kind"], side: Side) => moments.filter((m) => m.kind === kind && m.side === side).length;
  const each = (f: (side: Side) => number): [number, number] => [f(0), f(1)];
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
