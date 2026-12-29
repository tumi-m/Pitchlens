/** A match reel: moments a person tagged, and the clips they become. No server, no AI. */

export type MomentKind = "goal" | "chance" | "save" | "highlight";
export type Side = 0 | 1;
export type Moment = {
  id: string;
  kind: MomentKind;
  side: Side;
  /** Seconds into the video. */
  t: number;
  player: string;
};
export type ReelMatch = { teams: [string, string]; moments: Moment[] };

export const KINDS: { kind: MomentKind; label: string }[] = [
  { kind: "goal", label: "Goal" },
  { kind: "chance", label: "Chance" },
  { kind: "save", label: "Save" },
  { kind: "highlight", label: "Skill" },
];
export const kindLabel = (kind: MomentKind) => KINDS.find((k) => k.kind === kind)!.label;

/** People tag just after they see it: most of a clip is the build-up. */
export const CLIP_BEFORE = 9;
export const CLIP_AFTER = 5;
export const MAX_MOMENTS = 100;

export type Clip = { from: number; to: number; moments: Moment[] };

export const byTime = (moments: Moment[]) => [...moments].sort((a, b) => a.t - b.t);

/** Clips in match order. Moments whose clips overlap share one, so no second plays twice. */
export function clipsFor(moments: Moment[], duration: number): Clip[] {
  const clips: Clip[] = [];
  for (const moment of byTime(moments)) {
    const from = Math.max(0, moment.t - CLIP_BEFORE);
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

/** The score at a time in the video, from the tagged goals (a goal counts from its moment). */
export function scoreAt(moments: Moment[], t: number): [number, number] {
  const score: [number, number] = [0, 0];
  for (const m of moments) if (m.kind === "goal" && m.t <= t) score[m.side]++;
  return score;
}
export const finalScore = (moments: Moment[]) => scoreAt(moments, Infinity);

/** The caption for a clip at a time: the latest moment reached, else the first one coming. */
export function captionAt(clip: Clip, t: number, teams: [string, string]): string {
  const reached = clip.moments.filter((m) => m.t <= t);
  const moment = reached[reached.length - 1] ?? clip.moments[0];
  return `${kindLabel(moment.kind)} · ${moment.player.trim() || teams[moment.side]}`;
}

/** Ready to paste into the team's group chat. */
export function reelSummary({ teams, moments }: ReelMatch): string {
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

export const reelFileName = (teams: [string, string]) =>
  `${teams.join(" vs ").replace(/[^\p{L}\p{N} -]/gu, "").trim().replace(/\s+/g, "-") || "match"}-highlights.mp4`;

// ---------------------------------------------------------------- saved tags
// Only the tags are saved. The video stays where it is on the phone: copying a
// 3 GB match into browser storage fails on most of them.
const STORE = "pitchlens-reels";
const KEEP = 20;
type Saved = Record<string, ReelMatch & { at: number }>;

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
export function loadReel(key: string): ReelMatch | null {
  const saved = readAll()[key];
  if (!saved || !Array.isArray(saved.moments) || !Array.isArray(saved.teams)) return null;
  const moments = saved.moments.filter(
    (m) =>
      m && typeof m.id === "string" && Number.isFinite(m.t) && m.t >= 0 && (m.side === 0 || m.side === 1) &&
      typeof m.player === "string" && KINDS.some((k) => k.kind === m.kind),
  );
  return { teams: [String(saved.teams[0] ?? ""), String(saved.teams[1] ?? "")], moments };
}

/** false when the browser refused to save (private window, storage full). */
export function saveReel(key: string, match: ReelMatch): boolean {
  try {
    const all = { ...readAll(), [key]: { ...match, at: Date.now() } };
    const recent = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP);
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries(recent)));
    return true;
  } catch {
    return false;
  }
}
