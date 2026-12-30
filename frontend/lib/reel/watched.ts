import type { Moment, Side } from "./reel";

/** What the AI answers, and how its answers become a match. Shared by the page and the server; no I/O. */

export const SEEN = ["goal", "shot", "save", "corner", "free_kick", "penalty", "kick_off"] as const;
export type Seen = { t: number; kind: (typeof SEEN)[number]; team: Side; note: string };
export type Spell = { from: number; to: number; team: Side };
export type Kits = [string, string];
/** One stretch of the match, watched at a picture every few seconds. */
export type Stretch = { events: Seen[]; ball: Spell[] };
/** One moment, looked at again closely. `team` is the attacking side, or the side awarded a goal.
 *  `off` is how far from the middle of the look it happened: pictures are sparse out there, so its time is rough.
 *  `after`: the goal itself was not seen, only that there was one some time before `t`. */
export type Verdict = { what: "goal" | "earlier_goal" | "shot" | "save" | "nothing"; t: number; team: Side; sure: boolean; off?: number; after?: boolean };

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
  /** Stretches where the file has no pictures to see: damaged, or only partly downloaded. */
  unread?: [number, number][];
  /** Moments the AI could not look at closely. A possible goal among them is a question on the page meanwhile. */
  unlooked?: { t: number; goal: boolean }[];
  /** The AI's own moments as it put them on the page, to tell what a person has changed since. */
  told?: Moment[];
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
export type Candidate = { t: number; note: string; team?: Side; goal?: boolean; spread?: boolean };
/** How far back a goal is looked for, in seconds before what gave it away. */
export const LOOK_BACK = 45;

/** `n` of these, evenly over the list. */
const evenly = <T>(list: T[], n: number) => (n >= list.length ? list : list.filter((_, i) => Math.floor((i * n) / list.length) !== Math.floor(((i - 1) * n) / list.length)));

/**
 * Moments worth a second, closer look, in match order. Whatever may be a goal is always in, then shots
 * and saves up to `most`, then corners and unexplained noise while there are fewer than `fill`.
 * What has been `looked` at before counts as picked, and only the rest is returned.
 */
export function candidates(events: Seen[], loud: number[], { most, fill }: { most: number; fill: number }, looked: Candidate[] = []): Candidate[] {
  const of = (...kinds: Seen["kind"][]) =>
    events.filter((e) => kinds.includes(e.kind)).sort((a, b) => a.t - b.t).map((e): Candidate => ({ t: e.t, team: e.team, note: `${e.kind}: ${e.note}` }));
  // Much happens in the seconds after a corner, and it can fall between two pictures.
  const corners = events.filter((e) => e.kind === "corner").map((e): Candidate => ({ t: e.t + 4, note: `a corner was taken at about ${Math.round(e.t)} s; see what came of it` }));
  const noise = loud.map((t): Candidate => ({ t, note: "people shouted here" }));
  const picked = [...looked];
  const add = (list: Candidate[], most: number) => {
    const fresh: Candidate[] = [];
    for (const c of list) if (![...picked, ...fresh].some((p) => near(p.t, c.t, 10))) fresh.push(c);
    picked.push(...evenly(fresh, Math.max(0, most - picked.length)));
  };
  add([...of("goal"), ...of("penalty")].map((c) => ({ ...c, goal: true })), Infinity);
  add([...of("save"), ...of("shot")], most);
  add([...corners, ...noise], Math.min(most, fill));
  return picked.slice(looked.length).sort((a, b) => a.t - b.t);
}

/** Shots and saves there was no budget to look at: they count as the first watch noted them. */
export const unchecked = (events: Seen[], looks: Candidate[]): Verdict[] =>
  events.flatMap((e): Verdict[] =>
    (e.kind === "shot" || e.kind === "save") && !looks.some((l) => near(l.t, e.t, 10)) ? [{ what: e.kind, t: e.t, team: e.team, sure: false }] : []);

/** After a goal play restarts from the centre, so two this close with no kick-off between them may be one. */
const GOALS_APART = 25;
/** Players celebrate and walk back for at most about this long. */
const WALK_BACK = 90;
/** Further from the middle of a look than this, its pictures are too sparse to say when. */
const ROUGH = 5;
const restarted = (kickOffs: number[], a: number, b: number) => kickOffs.some((k) => k > Math.min(a, b) + 2 && k <= Math.max(a, b));
/** Whether what was seen at `after` can be the celebration of the goal at `goal`. */
const follows = (kickOffs: number[], goal: number, after: number, slack = 8) => goal > after - WALK_BACK && goal < after + slack && !restarted(kickOffs, goal, after);

/**
 * Goals that must be there though no look has shown them: something gave them away, a celebration or a
 * kick-off in the middle of a half. Says where to look for each.
 */
export function searches(verdicts: Verdict[], kickOffs: number[]): Candidate[] {
  const goals = verdicts.filter((v) => v.what === "goal").map((v) => v.t);
  const traces = verdicts.filter((v) => v.what === "earlier_goal" && v.t > 5 && !goals.some((g) => follows(kickOffs, g, v.t)));
  const kicks = [...kickOffs].sort((a, b) => a - b);
  const restarts = kicks.filter((k, i) => {
    if (k <= 60 || kicks.slice(0, i).some((before) => k - before < 15)) return false;
    const since = Math.max(-1, ...kicks.filter((before) => before <= k - 15));
    return !goals.some((g) => g > since && g < k && k - g < 120) && !traces.some((e) => e.t > since && e.t <= k);
  });
  const before = (t: number, team: Side | undefined, sign: string): Candidate =>
    ({ t: Math.max(0, t - LOOK_BACK / 2), team, goal: true, spread: true, note: `${sign} at ${Math.round(t)} s, so there may be a goal shortly before it` });
  return [
    ...traces.map((v) => before(v.t, v.team, "players were celebrating or walking back")),
    ...restarts.map((k) => before(k, undefined, "a kick-off was seen")),
  ];
}

/** Verdicts as moments. A goal the AI is not sure of is left for a person: the score must not rest on a guess. */
export function momentsFrom(verdicts: Verdict[], kickOffs: number[], id: () => string): Moment[] {
  const rough = (v: Verdict) => (v.off ?? 0) > ROUGH;
  const best = (what: Verdict["what"]) => verdicts.filter((v) => v.what === what).sort((a, b) => Number(b.sure) - Number(a.sure) || (a.off ?? 0) - (b.off ?? 0));
  const kept: Verdict[] = [];
  for (const g of best("goal")) {
    const close = kept.filter((k) => near(k.t, g.t, GOALS_APART) && !restarted(kickOffs, k.t, g.t));
    if (kept.some((k) => near(k.t, g.t, 8)) || close.some((k) => rough(k) || rough(g))) continue; // one goal, seen from two looks
    kept.push(close.length ? { ...g, sure: false } : g);
  }
  // Only its aftermath was seen: news if no goal is known that it can belong to. The first sign lies closest to the goal.
  for (const e of best("earlier_goal").sort((a, b) => a.t - b.t))
    if (!kept.some((k) => follows(kickOffs, k.t, e.t))) kept.push({ ...e, what: "goal", sure: false, after: true });
  for (const v of [...best("save"), ...best("shot")]) if (!kept.some((k) => near(k.t, v.t, 8))) kept.push(v);
  return kept
    .sort((a, b) => a.t - b.t)
    .map((v) => ({
      id: id(),
      t: v.t,
      player: "",
      kind: v.what === "goal" ? (v.sure ? "goal" : "found") : v.what === "save" ? "save" : "chance",
      // A save belongs to the goalkeeper's team.
      side: v.what === "save" ? other(v.team) : v.team,
      ...(v.after && { after: true }),
    }));
}

/** Kicks in a penalty shoot-out are worth showing but never count: three penalties in a row, with no kick-off after any. */
export function outsideShootOut(moments: Moment[], events: Seen[]): Moment[] {
  const at = (kind: Seen["kind"]) => events.filter((e) => e.kind === kind).map((e) => e.t).sort((a, b) => a - b);
  const kickOffs = at("kick_off");
  const runs: number[][] = [];
  for (const t of at("penalty")) {
    const run = runs[runs.length - 1];
    const last = run?.[run.length - 1];
    if (run && t - last < WALK_BACK && !restarted(kickOffs, last, t)) run.push(t);
    else runs.push([t]);
  }
  const during = (t: number) => runs.some((run) => run.length > 2 && t > run[0] - 10 && t < run[run.length - 1] + 15);
  return moments.map((m) => (during(m.t) ? { ...m, kind: "kept", side: 0, after: undefined } : m));
}

/** People tap after they have seen it, and later still at 4×: a tag belongs to what happened just before it. */
const TAPPED_AFTER = 15;

/**
 * Puts what the AI found among what is on the page. What a person tagged, answered, changed or removed
 * stands; the AI's own moments and open questions (`told`, from an earlier watch) give way to the new ones.
 */
export function merge(now: Moment[], told: Moment[], found: Moment[], kickOffs: number[], most = Infinity): { moments: Moment[]; told: Moment[] } {
  const touched = (m: Moment) => {
    const as = told.find((x) => x.id === m.id);
    return !as || as.kind !== m.kind || as.side !== m.side || !!m.player;
  };
  const theirs = now.filter((m) => m.kind !== "found" && touched(m));
  // A person has dealt with these: they do not come back.
  const settled = told.filter((x) => theirs.some((m) => m.id === x.id) || !now.some((m) => m.id === x.id));
  let fresh = found.filter((f) => !settled.some((x) => near(x.t, f.t, 8)));
  const mine = theirs
    .map((m) => {
      // A person said "goal" to its celebration, and here is the goal itself: one goal, at the right time.
      const itself = m.after && m.kind === "goal" && fresh.find((f) => (f.kind === "goal" || f.kind === "found") && !f.after && follows(kickOffs, f.t, m.t));
      if (!itself) return m;
      fresh = fresh.filter((f) => f !== itself);
      return { ...m, t: itself.t, after: undefined };
    });
  const said = (f: Moment, ...kinds: Moment["kind"][]) => mine.some((m) => kinds.includes(m.kind) && m.t >= f.t - 5 && m.t <= f.t + TAPPED_AFTER);
  const placed = fresh
    .filter((f) => !said(f, "goal") && (f.kind === "goal" || !said(f, "chance", "save", "kept")))
    .filter((f) => !f.after || !mine.some((m) => m.kind === "goal" && follows(kickOffs, m.t, f.t, TAPPED_AFTER)))
    // They said "chance" and it saw a goal: that is worth asking about.
    .map((f): Moment => (f.kind === "goal" && said(f, "chance", "save") ? { ...f, kind: "found" } : f))
    .slice(0, Math.max(0, most - mine.length));
  return { moments: [...mine, ...placed], told: [...settled, ...placed] };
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

/** What the AI still has to do for the numbers to be whole. A possible goal is settled once a person has answered it. */
export function unfinished(watched: Watched | undefined, moments: Moment[]) {
  const missed = watched?.missed ?? [];
  const unread = watched?.unread ?? [];
  const unlooked = (watched?.unlooked ?? []).filter((u) => !u.goal || moments.some((m) => m.kind === "found" && Math.abs(m.t - u.t) < 1)).length;
  const more = missed.length > 0 || unlooked > 0;
  return { missed, unread, unlooked, more, partial: more || unread.length > 0 };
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
