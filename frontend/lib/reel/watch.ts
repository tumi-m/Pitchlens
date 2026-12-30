import { DEFAULT_COLOURS, KIT_COLOURS, type Moment } from "./reel";
import {
  LOOK_BACK, candidates, matchStart, momentsFrom, once, outsideShootOut, searches, summarise, unchecked,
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
/** A busy AI is waited for, but not for longer than this without a single answer. */
const BUSY_FOR = 12 * 60_000;
/** A phone's connection can die without a word. The server gives up earlier than this. */
const PATIENCE = 300_000;
/** This many pictures in a row that the file cannot give are a hole worth mentioning. */
const HOLE = 4;
/** Closer looks cost the most, but one left out is a shot missed: `most` is one every 25 seconds, more than matches have. */
const looksFor = (duration: number) => ({
  most: Math.min(160, Math.max(24, Math.round(duration / 25))),
  fill: Math.min(50, Math.max(12, Math.round(duration / 100))),
});
/** Around a moment: closely while it happens, then what it led to. */
const LOOK = [-5, -4, -3, -2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25, 3, 4, 5, 6.5, 8, 12, 20, 30, 45];
/** Evenly, where nobody knows when it happened. */
const SPREAD = LOOK.map((_, i) => (i / (LOOK.length - 1) - 0.5) * (LOOK_BACK + 2));

export class WatchError extends Error {
  constructor(message: string, readonly code: "access" | "off" | "full" | "unusable" | "other" = "other") {
    super(message);
  }
}

/** `at`: the time asked for; `t`: the time of the picture. */
type Picture = { at: number; t: number; jpeg: Blob };
/** What was said about a stretch, and the times the file had no picture for. */
type Part = { said: Stretch[]; unread: number[] };
type Looked = Said<Verdict> & { of: Candidate };
type TeamKits = { football: boolean; a: { kit: string; colour: string }; b: { kit: string; colour: string } };
type Said<T> = Omit<T, "team"> & { team: string };
export type KitsSeen = { kits: Kits; colours: [string, string] };
/** `refused`: why the AI stopped answering, when part of the match is left. */
export type WatchResult = KitsSeen & { watched: Watched; moments: Moment[]; kickOff: number; kickOffs: number[]; refused: WatchError | null };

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
const STORE = "pitchlens-watched";
/** The latest videos: many matches are filmed as two files. */
const KEEP = 3;
/** Also where the browser refuses to save. */
const open = new Map<string, Paid>();

function saved(): Paid[] {
  try {
    const all = JSON.parse(localStorage.getItem(STORE) || "[]");
    return Array.isArray(all) ? all.filter((p) => p && typeof p.key === "string" && Array.isArray(p.colours) && p.answers && typeof p.answers === "object") : [];
  } catch {
    return [];
  }
}
export function paidFor(key: string, colours: [string, string]): Paid {
  const paid = open.get(key) ?? saved().find((p) => p.key === key) ?? { key, colours, answers: {} };
  open.set(key, paid);
  return paid;
}
export function keepPaid(paid: Paid) {
  const others = saved().filter((p) => p.key !== paid.key).slice(0, KEEP - 1);
  for (;;)
    try {
      return localStorage.setItem(STORE, JSON.stringify([paid, ...others]));
    } catch {
      if (!others.pop()) return;
    }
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

const UNREADABLE = "This video could not be read. It may be damaged, or only partly downloaded.";
const weight = (pictures: Picture[]) => pictures.reduce((sum, p) => sum + p.jpeg.size, 0);

/** `over`: the AI takes no more questions, so a failed one is not repeated. `busy`: it asks for a pause; throws when that has gone on too long. */
type Line = { code: string; signal: AbortSignal; over: () => boolean; busy: () => void };
async function ask<T>(step: "kits" | "stretch" | "look", pictures: Picture[], kits: Kits, hint: string, { code, signal, over, busy }: Line): Promise<T> {
  if (!pictures.length) throw new WatchError(UNREADABLE);
  let turns = 0;
  for (let attempt = 0; ; attempt++) {
    let pause = 2000 * 3 ** attempt;
    const form = new FormData();
    form.set("times", JSON.stringify(pictures.map((p) => p.t)));
    form.set("kits", JSON.stringify(kits));
    form.set("hint", hint.slice(0, 300));
    for (const p of pictures) form.append("picture", p.jpeg, "p.jpg");
    let failure = "";
    const call = new AbortController();
    const hangUp = () => call.abort();
    const patience = setTimeout(hangUp, PATIENCE);
    signal.addEventListener("abort", hangUp, { once: true });
    try {
      signal.throwIfAborted();
      const answer = await fetch(`/api/watch?step=${step}`, { method: "POST", body: form, headers: { "x-pitchlens-access": code }, signal: call.signal });
      // The host asks a browser to prove itself now and then. Only loading a page can answer that.
      if (answer.headers.has("x-vercel-mitigated"))
        throw new WatchError("The website's security check stopped this page. Load the page again, choose the same video and tap again: it carries on where it stopped.", "full");
      const body = await answer.json().catch(() => null);
      if (answer.ok && body) return body as T;
      failure = typeof body?.detail === "string" ? body.detail : "The AI could not be reached.";
      if (["access", "off", "full"].includes(body?.code)) throw new WatchError(failure, body.code);
      // The AI answered, but not with anything useful. That costs money each time: once more, then never again.
      if (body?.code === "unusable" && (attempt || answer.status < 500)) throw new WatchError(failure, "unusable");
      if (answer.status < 500 && answer.status !== 429) throw new WatchError(failure);
      // Busy is not broken. A new AI account may only take so much a minute: wait as long as it says.
      if (answer.status === 429) {
        busy();
        turns++;
        attempt--;
        pause = 1000 * Math.min(60, Math.max(Number(body?.wait) || 0, 2 ** turns)) * (1 + Math.random() / 4);
      }
    } catch (e) {
      if (signal.aborted || e instanceof WatchError) throw e;
      failure = "Connection lost. Check your signal and try again.";
    } finally {
      clearTimeout(patience);
      signal.removeEventListener("abort", hangUp);
    }
    if (attempt >= 3 || over()) throw new WatchError(failure);
    await wait(pause, signal);
    await online(signal);
    if (over()) throw new WatchError(failure);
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
    busySince = null;
    paid.answers[question] = answer;
    keepPaid(paid);
  };
  /** Why the AI will answer nothing more. What it has said so far still counts. */
  let refused: WatchError | null = null;
  /** Fewer questions at a time while the AI is busy, and slowly more again. */
  let atOnce = AT_ONCE;
  let busySince: number | null = null;
  let shown = 0;
  const progress = (fraction: number, doing: string) => onProgress?.((shown = Math.max(shown, fraction)), doing);
  const line: Line = {
    code,
    signal: stop.signal,
    over: () => !!refused,
    busy: () => {
      busySince ??= Date.now();
      if (Date.now() - busySince > BUSY_FOR) throw new WatchError("The AI has been busy for a long time. Try again later: it carries on where it stopped.", "full");
      atOnce = Math.max(1, atOnce - 1);
      progress(shown, "The AI is busy, waiting for its turn");
    },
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
      let failedAt = -1;
      while (at < times.length)
        try {
          for await (const frame of sink.canvasesAtTimestamps(times.slice(at))) {
            stop.signal.throwIfAborted();
            const wanted = times[at++];
            // Where the file has no more pictures, the last one before comes back again and again.
            if (!frame || frame.timestamp < wanted - 2 * EVERY || frame.timestamp <= (pictures[pictures.length - 1]?.t ?? -1)) continue;
            const { canvas } = frame;
            const jpeg = canvas instanceof HTMLCanvasElement
              ? await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality))
              : await canvas.convertToBlob({ type: "image/jpeg", quality });
            if (jpeg) pictures.push({ at: wanted, t: Math.max(0, frame.timestamp), jpeg });
          }
          break;
        } catch {
          stop.signal.throwIfAborted();
          // A phone may take the decoder away for a moment. A damaged spot in the file costs one picture, not the rest.
          if (failedAt === at) at++;
          failedAt = at;
        }
      return pictures;
    }

    progress(0, "Learning the two kits");
    // A colour someone picked says which team is which. The other one may still be the page's own guess.
    const picked = paid.colours.map((c, i) => (c === DEFAULT_COLOURS[i] ? undefined : KIT_COLOURS.find((k) => k.hex === c)?.name));
    let teams = paid.answers.kits as TeamKits | undefined;
    if (!teams) {
      const spread = Array.from({ length: 8 }, (_, i) => duration * (0.12 + i * 0.1));
      const hint = picked.map((name, i) => (name ? `Team ${"AB"[i]} should be the team in ${name}.` : "")).join(" ").trim();
      teams = await ask<TeamKits>("kits", await cut(close, spread, 0.75), ["", ""], hint, line);
      if (!teams.football) throw new WatchError("The AI could not see a football match in this video.");
      remember("kits", teams);
    }
    const kits: Kits = [teams.a.kit.slice(0, 120), teams.b.kit.slice(0, 120)];
    const hex = (name: string, i: 0 | 1) => KIT_COLOURS.find((k) => k.name === name)?.hex ?? DEFAULT_COLOURS[i];
    const colours: [string, string] = [hex(teams.a.colour, 0), hex(teams.b.colour, 1)];
    const side = (team: string) => (team === "B" ? 1 : 0) as 0 | 1;
    options.onKits?.({ kits, colours });

    // Cutting pictures and asking about them overlap; at most a few calls are out at once.
    const running = new Set<Promise<void>>();
    /** Questions it has no useful answer to, and those the file has no pictures for. */
    const hopeless = new Set<unknown>();
    const blind = new Set<unknown>();
    const lost = (item: unknown, e: unknown) => {
      if (signal?.aborted || !(e instanceof WatchError)) return;
      if (e.code === "unusable") hopeless.add(item);
      else if (e.code !== "other") {
        refused ??= e;
        // Over the hourly limit, the questions already taken still get their answers.
        if (e.code !== "full") stop.abort(e);
      }
    };
    const settle = async () => {
      await Promise.all(running);
      signal?.throwIfAborted();
    };
    /**
     * Cuts the pictures for each item and asks about them. Nothing that goes wrong with one ends the
     * watching: it is tried again after the others, because a phone's signal comes back.
     */
    const askAll = async <T>(items: T[], done: (item: T) => boolean, how: { times: (item: T) => number[]; cut: (times: number[]) => Promise<Picture[]>; ask: (item: T, pictures: Picture[]) => Promise<void> }) => {
      for (let round = 0; round < 3; round++) {
        const left = items.filter((item) => !done(item) && !hopeless.has(item) && !blind.has(item));
        if (!left.length || refused) return;
        if (round) {
          progress(shown, "Trying the missing parts again");
          await wait(5000 * round, stop.signal).then(() => online(stop.signal)).catch(() => signal?.throwIfAborted());
        }
        for (const item of left) {
          while (running.size >= Math.floor(atOnce)) await Promise.race(running);
          if (refused) break;
          const pictures = await how.cut(how.times(item)).catch((e) => lost(item, e));
          signal?.throwIfAborted();
          if (pictures && !pictures.length) blind.add(item);
          if (!pictures?.length) continue;
          const p: Promise<void> = how.ask(item, pictures).then(() => { atOnce = Math.min(AT_ONCE, atOnce + 0.25); }).catch((e) => lost(item, e)).finally(() => running.delete(p));
          running.add(p);
        }
        await settle();
      }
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
    const answered = (part: number[]) => paid.answers[nameFor(part)] as Part | undefined;
    const watching = () => progress(0.03 + (0.67 * parts.filter(answered).length) / parts.length, "Watching the match");
    watching();
    await askAll(parts, (part) => !!answered(part), {
      times: (part) => part,
      cut: (at) => cut(wide, at, 0.72),
      ask: async (part, pictures) => {
        const heavy = weight(pictures) > BYTES_PER_CALL;
        const half = Math.ceil(pictures.length / 2);
        const said: Stretch[] = [];
        for (const some of heavy ? [pictures.slice(0, half), pictures.slice(half)] : [pictures]) {
          const [from, to] = [some[0].t, some[some.length - 1].t];
          const name = `half ${from.toFixed(1)}-${to.toFixed(1)}`;
          const before = paid.answers[name] as Stretch | undefined;
          if (before) {
            said.push(before);
            continue;
          }
          const { events, ball } = await ask<{ events: Said<Seen>[]; ball: Said<Spell>[] }>("stretch", some, kits, "", line);
          const inside = (t: number) => Math.min(to, Math.max(from, t));
          said.push({
            events: events.filter((e) => e.t >= from - 1 && e.t <= to + 1).map((e) => ({ ...e, t: inside(e.t), team: side(e.team) })),
            ball: ball.map((b) => ({ from: inside(b.from), to: inside(b.to), team: side(b.team) })),
          });
          if (heavy) remember(name, said[said.length - 1]);
        }
        const got = new Set(pictures.map((p) => p.at));
        const answer: Part = { said, unread: part.filter((t) => !got.has(t)) };
        remember(nameFor(part), answer);
        watching();
      },
    });
    const unasked = new Set(parts.filter((p) => !answered(p) && !blind.has(p)).flat());
    const unreadable = new Set(parts.flatMap((p) => (blind.has(p) ? p : answered(p)?.unread ?? [])));
    if (unreadable.size === times.length) throw new WatchError(UNREADABLE);
    if (unasked.size > (times.length - unreadable.size) / 2)
      throw refused ?? new WatchError("The AI could not watch enough of the match. Check your signal and tap again: it carries on where it stopped.");
    let seen = times.length;
    /** Where at least this many pictures in a row are missing, as parts of the match. */
    const spans = (gone: Set<number>, least: number) => {
      const found: [number, number][] = [];
      for (let i = 0, end; i < times.length; i = end + 1) {
        for (end = i; gone.has(times[end]); ) end++;
        if (end - i < least) continue;
        found.push([times[i], times[end] ?? duration]);
        seen -= end - i;
      }
      return found;
    };
    const missed = spans(unasked, 1);
    const unread = spans(unreadable, HOLE);

    const stretches = parts.flatMap((p) => answered(p)?.said ?? []);
    const events = once(stretches.flatMap((s) => s.events));
    const kickOffs = events.filter((e) => e.kind === "kick_off").map((e) => e.t);
    const about = (c: Candidate) => `look ${c.t.toFixed(1)} ${c.note}`;
    const around = (c: Candidate) => (c.spread ? SPREAD : LOOK).map((d) => c.t + d).filter((t) => t >= 0 && t < duration);
    const said = (c: Candidate) => paid.answers[about(c)] as Looked | undefined;
    // Every look already paid for counts, also if this time other moments would have been picked.
    const looks = Object.entries(paid.answers).flatMap(([question, answer]) => (question.startsWith("look ") ? [(answer as Looked).of] : []));
    const verdicts = () =>
      looks.flatMap((c): Verdict[] => {
        const v = said(c);
        // Possibly a goal nobody checked: a person decides, rather than it going missing.
        if (!v) return c.goal ? [{ what: "goal", t: c.t, team: c.team ?? 0, sure: false, after: c.spread }] : [];
        const times = around(c);
        const t = v.what === "earlier_goal" ? times[0] : Math.min(times[times.length - 1], Math.max(times[0], v.t));
        return [{ what: v.what, sure: v.sure, t, team: side(v.team), off: c.spread ? 0 : Math.abs(t - c.t) }];
      });
    let next = candidates(events, await loud.catch(() => []), looksFor(duration), looks.filter((l) => !l.spread));
    let from = 0.7;
    for (let pass = 0; pass < 5 && (!pass || next.length); pass++) {
      looks.push(...next);
      const asked = next;
      const to = pass ? (from + 1) / 2 : 0.9; // nobody knows yet how many more passes it takes
      const looking = () => progress(from + (to - from) * (asked.filter(said).length / (asked.length || 1)), pass ? "Looking for goals that were missed" : "Looking again at the big moments");
      looking();
      await askAll(asked, (c) => !!said(c), {
        times: around,
        // Grainy pictures weigh more than the server takes: then smaller ones have to do.
        cut: async (at) => {
          const sharp = await cut(close, at, 0.72);
          return weight(sharp) > BYTES_PER_CALL ? cut(wide, at, 0.72) : sharp;
        },
        ask: async (c, pictures) => {
          const answer: Looked = { ...(await ask<Said<Verdict>>("look", pictures, kits, `${Math.round(c.t)} s, ${c.note}`, line)), of: c };
          remember(about(c), answer);
          looking();
        },
      });
      from = to;
      // What a look finds can show that a goal was missed, and then that is looked for too.
      next = searches(verdicts(), kickOffs).filter((c) => !looks.some((l) => l.spread && Math.abs(l.t - c.t) < 5));
    }
    const unlooked = looks.filter((c) => !said(c) && !blind.has(c)).map((c) => ({ t: c.t, goal: !!c.goal }));
    const all = [...verdicts(), ...unchecked(events, looks)];
    return {
      watched: { ...summarise(stretches, seen / times.length, missed), unread, unlooked },
      moments: outsideShootOut(momentsFrom(all, kickOffs, () => crypto.randomUUID()), events),
      kits,
      colours,
      kickOff: matchStart(stretches, duration),
      kickOffs,
      refused: missed.length || unlooked.length ? refused : null,
    };
  } finally {
    signal?.removeEventListener("abort", cancel);
    stop.abort();
    input.dispose();
  }
}
