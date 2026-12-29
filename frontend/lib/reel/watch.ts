import { DEFAULT_COLOURS, KIT_COLOURS, type Moment } from "./reel";
import {
  BEFORE_RESTART, candidates, matchStart, momentsFrom, once, summarise,
  type Candidate, type Kits, type Seen, type Spell, type Stretch, type Verdict, type Watched,
} from "./watched";

/**
 * Lets AI watch the match: the browser cuts small still pictures out of the video
 * and asks about them, a stretch at a time, then looks closely at what may be a
 * goal or a shot. The video itself stays on the device.
 */

/** Seconds between pictures on the first watch, and how many go in one question. */
const EVERY = 3;
const PER_CALL = 60;
/** Long side of the pictures: small to follow play, larger where details decide. */
const WIDE = 672;
const CLOSE = 1120;
/** The server takes 4.4 MB; a phone's pictures vary. */
const BYTES_PER_CALL = 3.8 * 1024 * 1024;
const AT_ONCE = 4;
/** Closer looks cost the most, but one left out is a shot missed: a longer match gets more. */
const looksFor = (duration: number) => ({
  most: Math.min(100, Math.max(24, Math.round(duration / 45))),
  fill: Math.min(50, Math.max(12, Math.round(duration / 100))),
});
/** Around a moment: closely while it happens, then what it led to. */
const LOOK = [-5, -4, -3, -2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25, 3, 4, 5, 6.5, 8, 12, 20, 30, 45];
/** Evenly, where nobody knows when it happened. */
const SPREAD = LOOK.map((_, i) => (i / (LOOK.length - 1) - 0.5) * (BEFORE_RESTART + 2));

export class WatchError extends Error {
  constructor(message: string, readonly code: "access" | "off" | "full" | "other" = "other") {
    super(message);
  }
}

type Picture = { t: number; jpeg: Blob };
type TeamKits = { football: boolean; a: { kit: string; colour: string }; b: { kit: string; colour: string } };
type Said<T> = Omit<T, "team"> & { team: string };
export type KitsSeen = { kits: Kits; colours: [string, string] };
export type WatchResult = KitsSeen & { watched: Watched; moments: Moment[]; kickOff: number };

// ------------------------------------------------------------ answers so far
// Every answer costs money. They are kept, so that after a lost connection, a
// closed page or a tap on Stop the next try only asks for what is missing.
export type Paid = {
  /** Which video these are about. */
  key: string;
  /** The kits as they were set at the first try: other kits would be other questions. */
  colours: [string, string];
  answers: Record<string, unknown>;
  /** The person said the teams are the other way round. */
  flipped?: boolean;
};
const STORE = "pitchlens-watching";
/** Of the latest video, also where the browser refuses to save. */
let latest: Paid | null = null;

export function paidFor(key: string, colours: [string, string]): Paid {
  if (latest?.key === key) return latest;
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) || "null") as Paid | null;
    if (saved?.key === key && Array.isArray(saved.colours) && saved.answers && typeof saved.answers === "object") return (latest = saved);
  } catch {}
  return (latest = { key, colours, answers: {} });
}
export function keepPaid(paid: Paid) {
  try {
    localStorage.setItem(STORE, JSON.stringify(paid));
  } catch {}
}

/** Roughly what leaves the device, for the sentence beside the button. */
export const megabytesToSend = (duration: number) =>
  Math.max(1, Math.round((duration / EVERY) * 0.04 + Math.min(looksFor(duration).fill, duration / 60) * LOOK.length * 0.09));

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((done, fail) => {
    if (signal.aborted) return fail(signal.reason);
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", () => { clearTimeout(timer); fail(signal.reason); }, { once: true });
  });
/** Until the phone has a connection again, or two minutes: some browsers never say so. */
const online = async (signal: AbortSignal) => {
  for (let i = 0; i < 60 && navigator.onLine === false; i++) await wait(2000, signal);
};

async function ask<T>(step: "kits" | "stretch" | "look", pictures: Picture[], kits: Kits, hint: string, code: string, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const form = new FormData();
    form.set("times", JSON.stringify(pictures.map((p) => p.t)));
    form.set("kits", JSON.stringify(kits));
    form.set("hint", hint.slice(0, 300));
    for (const p of pictures) form.append("picture", p.jpeg, "p.jpg");
    let failure = "";
    try {
      const answer = await fetch(`/api/watch?step=${step}`, { method: "POST", body: form, headers: { "x-pitchlens-access": code }, signal });
      const body = await answer.json().catch(() => null);
      if (answer.ok && body) return body as T;
      failure = typeof body?.detail === "string" ? body.detail : "The AI could not be reached.";
      if (["access", "off", "full"].includes(body?.code)) throw new WatchError(failure, body.code);
      if (answer.status < 500 && answer.status !== 429) throw new WatchError(failure);
    } catch (e) {
      if (signal.aborted || e instanceof WatchError) throw e;
      failure = "Connection lost. Check your signal and try again.";
    }
    if (attempt >= 3) throw new WatchError(failure);
    await wait(2000 * 3 ** attempt, signal);
    await online(signal);
  }
}

export async function watchMatch(
  file: Blob,
  duration: number,
  options: {
    code: string;
    /** Answers from an earlier try; new ones are added as they come. */
    paid: Paid;
    /** Times of loud moments, when the listening is done. */
    loud: Promise<number[]>;
    signal?: AbortSignal;
    onProgress?: (fraction: number, doing: string) => void;
    /** Called early on, while the person is still looking. */
    onKits?: (seen: KitsSeen) => void;
  },
): Promise<WatchResult> {
  const { code, paid, signal, onProgress, loud } = options;
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  // A refusal ends the other calls too: they cost money.
  const stop = new AbortController();
  const cancel = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  const remember = (question: string, answer: unknown) => {
    paid.answers[question] = answer;
    keepPaid(paid);
  };
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || !(await video.canDecode())) throw new WatchError("This browser cannot open this video's format. Try Safari or Chrome.");
    const [w, h] = [await video.getDisplayWidth(), await video.getDisplayHeight()];
    const sinkAt = (long: number) => {
      const scale = Math.min(1, long / Math.max(w, h));
      return new mb.CanvasSink(video, { width: Math.round((w * scale) / 2) * 2, height: Math.round((h * scale) / 2) * 2, fit: "contain", poolSize: 1 });
    };
    const wide = sinkAt(WIDE);
    const close = sinkAt(CLOSE);
    async function cut(sink: typeof wide, times: number[], quality: number): Promise<Picture[]> {
      const pictures: Picture[] = [];
      let at = 0;
      while (at < times.length)
        try {
          for await (const frame of sink.canvasesAtTimestamps(times.slice(at))) {
            stop.signal.throwIfAborted();
            at++;
            if (!frame) continue;
            const { canvas } = frame;
            const jpeg = canvas instanceof HTMLCanvasElement
              ? await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality))
              : await canvas.convertToBlob({ type: "image/jpeg", quality });
            if (jpeg) pictures.push({ t: Math.max(0, frame.timestamp), jpeg });
          }
          break;
        } catch {
          stop.signal.throwIfAborted();
          at++; // a damaged spot in the file costs one picture, not the rest
        }
      return pictures;
    }

    onProgress?.(0, "Learning the two kits");
    const nameOf = (hex: string) => KIT_COLOURS.find((k) => k.hex === hex)?.name;
    const set = paid.colours.some((c, i) => c !== DEFAULT_COLOURS[i]) && paid.colours.every(nameOf);
    let teams = paid.answers.kits as TeamKits | undefined;
    if (!teams) {
      const spread = Array.from({ length: 8 }, (_, i) => duration * (0.12 + i * 0.1));
      teams = await ask<TeamKits>("kits", await cut(close, spread, 0.75), ["", ""],
        set ? `Team A should be the team in ${nameOf(paid.colours[0])}, team B the team in ${nameOf(paid.colours[1])}.` : "", code, stop.signal);
      if (!teams.football) throw new WatchError("The AI could not see a football match in this video.");
      if (set && teams.a.colour === nameOf(paid.colours[1]) && teams.b.colour === nameOf(paid.colours[0])) teams = { ...teams, a: teams.b, b: teams.a };
      remember("kits", teams);
    }
    const kits: Kits = [teams.a.kit.slice(0, 120), teams.b.kit.slice(0, 120)];
    const hex = (name: string, i: 0 | 1) => KIT_COLOURS.find((k) => k.name === name)?.hex ?? paid.colours[i];
    const colours: [string, string] = set ? paid.colours : [hex(teams.a.colour, 0), hex(teams.b.colour, 1)];
    const side = (team: string) => (team === "B" ? 1 : 0) as 0 | 1;
    options.onKits?.({ kits, colours });

    // Cutting pictures and asking about them overlap; at most a few calls are out at once.
    const running = new Set<Promise<void>>();
    /** Why the AI will answer nothing more. What it has said so far still counts. */
    let refused: WatchError | null = null;
    /** Pictures that cannot be cut, or an answer that does not come, leave a gap; they never end the watching. */
    const attempt = async (sink: typeof wide, times: number[], job: (pictures: Picture[]) => Promise<void>, failed?: () => void) => {
      while (running.size >= AT_ONCE) await Promise.race(running);
      const lost = (e: unknown) => {
        if (signal?.aborted) return;
        if (e instanceof WatchError && e.code !== "other") {
          refused ??= e;
          stop.abort(e);
        }
        failed?.();
      };
      if (refused) return lost(refused);
      let pictures: Picture[];
      try {
        pictures = await cut(sink, times, 0.72);
      } catch (e) {
        return lost(e);
      }
      if (!pictures.length) return lost(null);
      const p: Promise<void> = job(pictures).catch(lost).finally(() => running.delete(p));
      running.add(p);
    };
    const settle = async () => {
      await Promise.all(running);
      signal?.throwIfAborted();
    };

    // Whole pictures stored in the file open far faster than the ones in between.
    const packets = new mb.EncodedPacketSink(video);
    const times: number[] = [];
    for (let t = 0; t < duration; t += EVERY) {
      signal?.throwIfAborted();
      const key = await packets.getKeyPacket(t + EVERY / 2);
      const at = key && key.timestamp >= t - EVERY / 2 ? key.timestamp : t;
      if (!times.length || at > times[times.length - 1] + 0.5) times.push(at);
    }
    const parts: number[][] = [];
    for (let i = 0; i < times.length; i += PER_CALL) parts.push(times.slice(i, i + PER_CALL));
    const nameFor = (part: number[]) => `stretch ${part[0].toFixed(1)}-${part[part.length - 1].toFixed(1)}`;
    const answered = (part: number[]) => paid.answers[nameFor(part)] as Stretch[] | undefined;
    const progress = () => onProgress?.(0.03 + (0.67 * parts.filter(answered).length) / parts.length, "Watching the match");
    progress();
    // What fails is asked again after the rest: a phone's signal comes back.
    for (let round = 0; round < 3 && !refused; round++) {
      const left = parts.filter((p) => !answered(p));
      if (!left.length) break;
      if (round) {
        onProgress?.(0.03 + (0.67 * (parts.length - left.length)) / parts.length, "Trying the missing parts again");
        await wait(5000 * round, stop.signal).catch(() => signal?.throwIfAborted());
        await online(stop.signal).catch(() => signal?.throwIfAborted());
      }
      for (const part of left)
        await attempt(wide, part, async (pictures) => {
          const heavy = pictures.reduce((sum, p) => sum + p.jpeg.size, 0) > BYTES_PER_CALL;
          const half = Math.ceil(pictures.length / 2);
          const said: Stretch[] = [];
          for (const some of heavy ? [pictures.slice(0, half), pictures.slice(half)] : [pictures]) {
            const [from, to] = [some[0].t, some[some.length - 1].t];
            const { events, ball } = await ask<{ events: Said<Seen>[]; ball: Said<Spell>[] }>("stretch", some, kits, "", code, stop.signal);
            const inside = (t: number) => Math.min(to, Math.max(from, t));
            said.push({
              events: events.filter((e) => e.t >= from - 1 && e.t <= to + 1).map((e) => ({ ...e, t: inside(e.t), team: side(e.team) })),
              ball: ball.map((b) => ({ from: inside(b.from), to: inside(b.to), team: side(b.team) })),
            });
          }
          remember(nameFor(part), said);
          progress();
        });
      await settle();
    }
    const gaps = parts.filter((p) => !answered(p));
    const seen = 1 - gaps.reduce((sum, p) => sum + p.length, 0) / times.length;
    if (seen < 0.5)
      throw refused ?? new WatchError("The AI could not watch enough of the match. Check your signal and tap again: it carries on where it stopped.");
    const missed: [number, number][] = [];
    for (const part of gaps) {
      const [from, to] = [part[0], Math.min(duration, part[part.length - 1] + EVERY)];
      const last = missed[missed.length - 1];
      if (last && from - last[1] < EVERY) last[1] = to;
      else missed.push([from, to]);
    }

    const stretches = parts.flatMap((p) => answered(p) ?? []);
    const events = once(stretches.flatMap((s) => s.events));
    const list = candidates(events, await loud.catch(() => []), looksFor(duration));
    const verdicts: Verdict[] = [];
    let looked = 0;
    const next = () => onProgress?.(0.7 + (0.3 * ++looked) / list.length, "Looking again at the big moments");
    const verdict = (c: Candidate, v: Said<Verdict>, first: number, last: number) => {
      const t = v.what === "earlier_goal" ? first : Math.min(last, Math.max(first, v.t));
      verdicts.push({ what: v.what, sure: v.sure, t, team: side(v.team), off: c.spread ? 0 : Math.abs(t - c.t) });
      next();
    };
    for (const c of list) {
      const question = `look ${c.t.toFixed(1)} ${c.note}`;
      const around = (c.spread ? SPREAD : LOOK).map((d) => c.t + d).filter((t) => t >= 0 && t < duration);
      const known = paid.answers[question] as Said<Verdict> | undefined;
      if (known) verdict(c, known, around[0], around[around.length - 1]);
      else
        await attempt(close, around, async (pictures) => {
          const v = await ask<Said<Verdict>>("look", pictures, kits, `${Math.round(c.t)} s, ${c.note}`, code, stop.signal);
          remember(question, v);
          verdict(c, v, pictures[0].t, pictures[pictures.length - 1].t);
        }, () => {
          // Possibly a goal nobody checked: a person decides, rather than it going missing.
          if (c.goal) verdicts.push({ what: "goal", t: c.t, team: 0, sure: false });
          next();
        });
    }
    await settle();
    const kickOffs = events.filter((e) => e.kind === "kick_off").map((e) => e.t);
    const moments = momentsFrom(verdicts, kickOffs, () => crypto.randomUUID());
    return {
      watched: { ...summarise(stretches, seen, missed), told: moments.map((m) => m.t) },
      moments,
      kits,
      colours,
      kickOff: matchStart(stretches, duration),
    };
  } finally {
    signal?.removeEventListener("abort", cancel);
    stop.abort();
    input.dispose();
  }
}
