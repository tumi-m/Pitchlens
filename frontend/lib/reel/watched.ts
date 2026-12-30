import { CLIP_AFTER, CLIP_BEFORE_AFTERMATH, type Moment, type Side } from "./reel";

/** What the AI answers, and how its answers become a match. Shared by the page and the server; no I/O. */

export const SEEN = ["goal", "shot", "save", "corner", "free_kick", "penalty", "kick_off"] as const;
export type Seen = { t: number; kind: (typeof SEEN)[number]; team: Side; note: string };
export type Spell = { from: number; to: number; team: Side };
export type Kits = [string, string];
/** One stretch of the match, watched at a picture every few seconds. */
export type Stretch = { events: Seen[]; ball: Spell[] };
/** One moment, looked at again closely. `team` is the attacking side, or the side awarded a goal.
 *  `look` is the middle of the look and `off` how far from it this happened: pictures are sparse out there, so its time is rough.
 *  `unseen`: nobody has looked, the first watch only noted that there may be a goal. */
export type Verdict = { what: "goal" | "earlier_goal" | "shot" | "save" | "nothing"; t: number; team: Side; sure: boolean; look?: number; off?: number; unseen?: boolean };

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
  /** Where it saw the match begin, to tell whether a person has changed that since. */
  kickOff?: number;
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

/** `goal`: it may be one, so it is never left out. `spread`: nobody knows quite when, so the pictures are spread out, up to the `sign` of it. */
export type Candidate = { t: number; note: string; team?: Side; goal?: boolean; spread?: boolean; sign?: number };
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
/** A doubtful goal this soon after a sure one of the same team is most likely that goal again, celebrated or replayed. */
const SAME_GOAL = 40;
/** Players celebrate and walk back for at most about this long. */
const WALK_BACK = 90;
/** A sign of another team's goal is not put down to this one after so long: its own players have stopped celebrating. */
const CELEBRATED = 40;
/** Further from the middle of a look than this, its pictures are too sparse to say when. */
const ROUGH = 5;
/** And out here a goal deserves a look of its own. */
const FAR = 8;
const rough = (v: Verdict) => (v.off ?? 0) > ROUGH;
const restarted = (kickOffs: number[], a: number, b: number) => kickOffs.some((k) => k > Math.min(a, b) + 2 && k <= Math.max(a, b));
/** Whether what was seen at `after` can be the celebration of the goal at `goal`. */
const follows = (kickOffs: number[], goal: number, after: number, slack = 8) => goal > after - WALK_BACK && goal < after + slack && !restarted(kickOffs, goal, after);

/**
 * Goals the first watch reported and nobody has spoken of: the look at each told of another goal, one that a look of its
 * own has seen too. They are signs of a goal like any other.
 */
export const passedOver = (verdicts: Verdict[], looks: Candidate[]): Verdict[] =>
  looks.filter((c) => c.goal && !c.spread).flatMap((c): Verdict[] => {
    const said = verdicts.find((v) => v.look === c.t && v.what === "goal" && (v.off ?? 0) > FAR);
    const itsOwn = said && verdicts.some((v) => v !== said && v.what === "goal" && !rough(v) && !v.unseen && near(v.t, said.t, 8));
    return itsOwn ? [{ what: "earlier_goal", t: c.t, team: c.team ?? said.team, sure: false }] : [];
  });

/** Whether a sign that there was a goal can come from this one. */
const explains = (kickOffs: number[], goal: Verdict, sign: Verdict) =>
  follows(kickOffs, goal.t, sign.t) && (goal.team === sign.team || !sign.sure || goal.t > sign.t - CELEBRATED);

/**
 * Goals that must be there though no look has shown them: something gave them away, a celebration or a
 * kick-off in the middle of a half. Says where to look for each. Also a goal seen only from afar is looked at again.
 * `start`: when the match began.
 */
export function searches(verdicts: Verdict[], kickOffs: number[], start = 0): Candidate[] {
  const found = verdicts.filter((v) => v.what === "goal");
  const goals = found.map((v) => v.t);
  const traces = verdicts.filter((v) => v.what === "earlier_goal" && v.t > 5 &&
    // Celebrations are rarely this long. It may be the next goal, with a kick-off nobody saw: looking costs less than missing it.
    !found.some((g) => explains(kickOffs, g, v) && g.t >= v.t - CELEBRATED));
  const far = found.filter((v) => (v.off ?? 0) > FAR && !found.some((g) => !rough(g) && !g.unseen && near(g.t, v.t, GOALS_APART)));
  const kicks = [...kickOffs].sort((a, b) => a - b);
  const restarts = kicks.filter((k, i) => {
    if (k <= Math.max(60, start + 15) || kicks.slice(0, i).some((before) => k - before < 15)) return false;
    const since = Math.max(-1, ...kicks.filter((before) => before <= k - 15));
    return !goals.some((g) => g > since && g < k && k - g < 120) && !traces.some((e) => e.t > since && e.t <= k);
  });
  const before = (t: number, team: Side | undefined, sign: string): Candidate =>
    ({ t: Math.max(0, t - LOOK_BACK / 2), team, goal: true, spread: true, sign: t, note: `${sign}. These pictures are spread evenly over the time before it` });
  return [
    ...traces.map((v) => before(v.t, v.team, `players were celebrating or walking back at ${Math.round(v.t)} s, so there may be a goal shortly before it`)),
    ...restarts.map((k) => before(k, undefined, `a kick-off was seen at ${Math.round(k)} s, so either there was a goal shortly before it or a half began; shots in a warm-up or a break do not count`)),
    // It may have gone in a while before the picture that shows it.
    ...far.map((v): Candidate => ({ t: Math.max(0, v.t - 3), team: v.team, goal: true, note: `goal: it seems to have gone in shortly before ${Math.round(v.t)} s` })),
  ];
}

/** Verdicts as moments. A goal the AI is not sure of is left for a person: the score must not rest on a guess. */
export function momentsFrom(verdicts: Verdict[], kickOffs: number[], id: () => string): Moment[] {
  const best = (...what: Verdict["what"][]) =>
    verdicts.filter((v) => what.includes(v.what)).sort((a, b) => Number(b.sure) - Number(a.sure) || Number(!!a.unseen) - Number(!!b.unseen) || (a.off ?? 0) - (b.off ?? 0));
  /** Seen from afar, and a look right there says otherwise. */
  const denied = (g: Verdict) => rough(g) && verdicts.some((v) => v.what !== "goal" && v.look !== undefined && v.look !== g.look && near(v.look, g.t, FAR));
  type Kept = Verdict & { after?: boolean };
  const kept: Kept[] = [];
  for (const g of best("goal")) {
    const apart = kept.filter((k) => near(k.t, g.t, GOALS_APART) && !restarted(kickOffs, k.t, g.t));
    const same = kept.find((k) => near(k.t, g.t, 8)) ?? (g.unseen ? undefined : apart.find((k) => rough(k) || rough(g)));
    if (same) {
      // One goal, seen from two looks. The score depends on whose it is: if they do not agree, a person says.
      if (same.sure && g.sure && same.team !== g.team) same.sure = false;
      if (rough(same) && !rough(g) && !g.unseen) Object.assign(same, { t: g.t, off: g.off, look: g.look });
      continue;
    }
    if (!g.sure && !g.unseen && kept.some((k) => k.sure && k.team === g.team && g.t > k.t && near(k.t, g.t, SAME_GOAL) && !restarted(kickOffs, k.t, g.t))) continue;
    // Two so soon after each other, for the same team, with no restart seen: rather the same goal, celebrated. A person says.
    const again = kept.some((k) => k.team === g.team && near(k.t, g.t, SAME_GOAL) && !restarted(kickOffs, k.t, g.t));
    kept.push({ ...g, sure: g.sure && !apart.length && !again && !denied(g) });
  }
  // Nobody knows quite when these went in: the clip starts earlier, and there is no replay of the wrong seconds.
  for (const k of kept) if (k.unseen || (k.off ?? 0) > FAR) k.after = true;
  // Only its aftermath was seen: news if no goal is known that it can belong to. The first sign lies closest to the goal.
  // In the very first seconds it belongs to a goal from before the video.
  for (const e of best("earlier_goal").sort((a, b) => a.t - b.t))
    if (e.t > 5 && !kept.some((k) => explains(kickOffs, k, e))) kept.push({ ...e, what: "goal", sure: false, after: true });
  const attempts = [...best("save"), ...best("shot")].sort((a, b) => Number(rough(a)) - Number(rough(b)));
  for (const v of attempts)
    if (!kept.some((k) => near(k.t, v.t, 8) || (rough(v) && k.what !== "goal" && k.team === v.team && near(k.t, v.t, GOALS_APART)))) kept.push(v);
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
  const isGoal = (m: Moment) => m.kind === "goal" || m.kind === "found";
  /** Goals that were on the page as such: no answer about another moment was about them. */
  const shown = (f: Moment) => told.some((x) => x.kind === "goal" && near(x.t, f.t, 8));
  /** Somebody has watched the long clip before a sign of a goal, and there was none in it. */
  const ruledOut = (f: Moment) =>
    isGoal(f) && !shown(f) && settled.some((x) => x.after && f.t >= x.t - CLIP_BEFORE_AFTERMATH && f.t <= x.t + CLIP_AFTER && theirs.find((m) => m.id === x.id)?.kind !== "goal");
  let fresh = found.filter((f) => !settled.some((x) => near(x.t, f.t, 8)) && !ruledOut(f));
  const mine = theirs
    .map((m) => {
      // A person said "goal" to its celebration, and here is the goal itself, the last one before it: one goal, at the right time.
      const itself = m.after && m.kind === "goal" && fresh.filter((f) => isGoal(f) && (!f.after || f.kind === "goal") && !shown(f) && follows(kickOffs, f.t, m.t)).sort((a, b) => b.t - a.t)[0];
      if (!itself) return m;
      fresh = fresh.filter((f) => f !== itself);
      return { ...m, t: itself.t, after: itself.after };
    });
  /** What comes back just as it was is the same moment: nothing has changed for a video that shows it. */
  const as = (f: Moment): Moment => {
    const was = now.find((m) => !theirs.includes(m) && m.kind === f.kind && m.side === f.side && m.t === f.t && !m.after === !f.after);
    return was ? { ...f, id: was.id } : f;
  };
  const said = (f: Moment, ...kinds: Moment["kind"][]) => mine.some((m) => kinds.includes(m.kind) && m.t >= f.t - 5 && m.t <= f.t + TAPPED_AFTER);
  const weight = (f: Moment) => (isGoal(f) ? 0 : f.kind === "save" ? 1 : 2);
  const placed = fresh
    .filter((f) => !said(f, "goal") && (f.kind === "goal" || !said(f, "chance", "save", "kept")))
    .filter((f) => !f.after || !mine.some((m) => m.kind === "goal" && follows(kickOffs, m.t, f.t, TAPPED_AFTER)))
    // They said "chance" and it saw a goal: that is worth asking about.
    .map((f): Moment => (f.kind === "goal" && said(f, "chance", "save") ? { ...f, kind: "found" } : f))
    // Should there ever be too many, a shot goes first and a goal last.
    .sort((a, b) => weight(a) - weight(b) || a.t - b.t)
    .slice(0, Math.max(0, most - mine.length))
    .map(as)
    .sort((a, b) => a.t - b.t);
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

/** `watched`: how many seconds of the match it saw. With the ball in sight for only a sliver of them, nobody knows who had it. */
export function summarise(stretches: Stretch[], seen: number, missed: [number, number][] = [], watched = 0): Watched {
  const events = once(stretches.flatMap((s) => s.events));
  const ball: [number, number] = [0, 0];
  let end = 0;
  // Spells that overlap count once.
  for (const s of stretches.flatMap((x) => x.ball).sort((a, b) => a.from - b.from)) {
    ball[s.team] += Math.max(0, s.to - Math.max(end, s.from));
    end = Math.max(end, s.to);
  }
  const known = ball[0] + ball[1] >= watched * BALL_SEEN;
  return { ball: known ? [Math.round(ball[0]), Math.round(ball[1])] : [0, 0], corners: count(events, "corner"), freeKicks: count(events, "free_kick"), seen, missed };
}

/** Possession from less than this share of the match would be a guess: in clips of known content it was right from 0.39 up and wrong at 0.3. */
const BALL_SEEN = 1 / 3;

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
  if (total >= 60 && watched.ball[0] && watched.ball[1]) {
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

/** What a question is about, apart from its pictures. Page and server name a question by the hash of this and the pictures after it. */
export const questionHead = (step: string, times: number[], kits: Kits, hint: string, sizes: number[]) => JSON.stringify([step, times, kits, hint, sizes]);
