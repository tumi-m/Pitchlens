import { videoReader } from "./reader";
import { DEFAULT_COLOURS, KIT_COLOURS, loadReel, type Moment } from "./reel";
import {
  LOOK_BACK, candidates, matchStart, momentsFrom, once, outsideShootOut, passedOver, questionHead, searches, summarise, unchecked, unfinished,
  type Candidate, type Kits, type Seen, type Spell, type Stretch, type Verdict, type Watched,
} from "./watched";

/**
 * Lets AI watch the match: the browser cuts small still pictures out of the video
 * and asks about them, a stretch at a time, then looks closely at what may be a
 * goal or a shot. The video itself stays on the device.
 */

/** Seconds between pictures on the first watch, and how many go in one question. */
const EVERY = 1.5;
const PER_CALL = 100;
/** Long side of the pictures: small to follow play, larger where details decide. */
const WIDE = 672;
const CLOSE = 1120;
/** The server takes 4.4 MB; a phone's pictures vary. */
const BYTES_PER_CALL = 3.8 * 1024 * 1024;
/** Over a slow line a question is as large as it carries in a minute, but not smaller than this: a large one might never arrive. */
const SENT_IN = 60;
const LEAST_BYTES = 400 * 1024;
/** Bytes a second. Below this, the page says why it takes so long. */
const SLOW = 40 * 1024;
const AT_ONCE = 4;
/** To begin with, until it is clear that the line carries more. */
const AT_FIRST = 2;
/** A busy AI is waited for, but not for longer than this without a single answer. */
const BUSY_FOR = 12 * 60_000;
/**
 * A phone's connection can die without a word: nothing is waited for longer than this. The server answers a request
 * within half a minute, if only to say that it is still working. Sending the pictures over a weak signal takes longer.
 */
const PATIENCE = { send: 240_000, fetch: 45_000, hold: 300_000, check: 8000 };
const CONNECTION_LOST = "Connection lost. Check your signal and try again.";
/** This many pictures in a row that the file cannot give are a hole worth mentioning. */
const HOLE = 8;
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
/** `refused`: why the AI stopped answering, when part of the match is left. `done`: watching again would find out nothing more. */
export type WatchResult = KitsSeen & { watched: Watched; moments: Moment[]; kickOff: number; kickOffs: number[]; done: boolean; refused: WatchError | null };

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
  /** What the teams were called when that was said. */
  called?: [string, string];
  /** Seconds between the pictures its answers are about. */
  every?: number;
  /** Questions the AI had no useful answer to, by name. Each try costs money: only a person asks them again. */
  hopeless?: string[];
  /** In what words a question went out: where a part of a stretch ended, how large the pictures of a look were. In the same
   * words, an answer that was under way when the page was closed costs nothing. */
  asked?: Record<string, number | "close" | "wide">;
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
  const all = saved();
  // Another tab may be watching the same video.
  paid.answers = { ...all.find((p) => p.key === paid.key)?.answers, ...paid.answers };
  const others = all.filter((p) => p.key !== paid.key).slice(0, KEEP - 1);
  for (;;)
    try {
      return localStorage.setItem(STORE, JSON.stringify([paid, ...others]));
    } catch {
      if (!others.pop()) return;
    }
}

/** Videos the AI has begun to watch and not finished: choosing one again carries on. */
export const halfWatched = () =>
  saved().flatMap(({ key, answers }) => {
    const match = loadReel(key);
    const begun = Object.keys(answers).some((question) => question.startsWith("stretch "));
    return begun && !(match?.watched && !unfinished(match.watched, match.moments).more) ? [key.slice(0, key.lastIndexOf("|"))] : [];
  });

/** Whether its answers were given to the pictures this version takes. Others would have to be paid for again. */
export const carriesOn = (paid: Paid) => paid.every === EVERY || !Object.keys(paid.answers).some((question) => question.startsWith("stretch "));

/** Roughly what leaves the device, for the sentence beside the button. */
export const megabytesToSend = (duration: number) =>
  Math.max(1, Math.round((duration / EVERY) * 0.04 + Math.min(looksFor(duration).fill, duration / 60) * LOOK.length * 0.09));

/** A pause. `early`: it ends as soon as the phone is back, from sleep or on the network. */
const wait = (ms: number, signal: AbortSignal, early = false) =>
  new Promise<void>((done, fail) => {
    if (signal.aborted) return fail(signal.reason);
    const back = () => { if (document.visibilityState === "visible") end(); };
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      if (early && typeof window !== "undefined") {
        window.removeEventListener("online", end);
        document.removeEventListener("visibilitychange", back);
      }
      if (signal.aborted) fail(signal.reason);
      else done();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
    if (early && typeof window !== "undefined") {
      window.addEventListener("online", end);
      document.addEventListener("visibilitychange", back);
    }
  });

const UNREADABLE = "This video could not be read. It may be damaged, or only partly downloaded.";
const weight = (pictures: Picture[]) => pictures.reduce((sum, p) => sum + p.jpeg.size, 0);

/**
 * The name the server gives this question. Whoever knows it can fetch the answer without sending the pictures again:
 * the server goes on working when a phone locks its screen or loses its signal, and keeps what came of it.
 */
async function nameOf(step: string, pictures: Picture[], kits: Kits, hint: string): Promise<string | null> {
  try {
    const head = questionHead(step, pictures.map((p) => p.t), kits, hint, pictures.map((p) => p.jpeg.size));
    const sum = await crypto.subtle.digest("SHA-256", await new Blob([head, ...pictures.map((p) => p.jpeg)]).arrayBuffer());
    return Array.from(new Uint8Array(sum), (b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/**
 * What all questions share. `over`: the AI takes no more of them, so a failed one is not repeated. `busy`: it asks for a
 * pause; throws when that has gone on too long. `turn`: waits until pictures may be sent. `broke`: the
 * connection did; waits until there is one, and says whether it had been gone. `sent`: so many bytes took so long.
 * `taken`: the questions the server has said it has. `hold`: it lost sight of one of them, so from now on each one is
 * waited for on its own connection.
 */
type Line = {
  code: string; signal: AbortSignal; over: () => boolean; busy: () => void; turn: () => Promise<() => void>;
  broke: () => Promise<boolean>; sent: (bytes: number, ms: number) => void; taken: Set<string>; hold?: boolean;
};
async function ask<T>(step: "kits" | "stretch" | "look", pictures: Picture[], kits: Kits, hint: string, line: Line): Promise<T> {
  const { code, signal, over, busy, turn } = line;
  if (!pictures.length) throw new WatchError(UNREADABLE);
  hint = hint.slice(0, 300);
  const name = await nameOf(step, pictures, kits, hint);
  /** The server has said that it has the question. */
  let taken = !!name && line.taken.has(name);
  /** It may have it: the answer is fetched, and the pictures are only sent again if it knows nothing of it. */
  let sent = taken;
  /** How often it knew nothing of a question that was sent. Each time may have cost money. */
  let unknown = 0;
  let turns = 0;
  /** How often the site said that it failed, and how often because the AI had nothing useful to say. */
  let failures = 0;
  let useless = 0;
  /** It could not be sent in the time there is. Then it has to become smaller. */
  let heavy = false;
  for (let attempt = 0; ; attempt++) {
    let pause = 2000 * 3 ** attempt;
    let failure = "";
    let broke = false;
    const fetching: boolean = sent && !!name;
    const hold = !name || !!line.hold;
    let form: FormData | undefined;
    if (!fetching) {
      form = new FormData();
      form.set("times", JSON.stringify(pictures.map((p) => p.t)));
      form.set("kits", JSON.stringify(kits));
      form.set("hint", hint);
      for (const p of pictures) form.append("picture", p.jpeg, "p.jpg");
    }
    const done = fetching ? undefined : await turn();
    const call = new AbortController();
    const hangUp = () => call.abort();
    const began = Date.now();
    const patience = setTimeout(() => {
      heavy = !fetching;
      hangUp();
    }, fetching ? PATIENCE.fetch : hold ? PATIENCE.hold : PATIENCE.send);
    signal.addEventListener("abort", hangUp, { once: true });
    try {
      signal.throwIfAborted();
      const answer: Response = await fetch(fetching ? `/api/watch?answer=${name}` : `/api/watch?step=${step}${hold ? "&hold" : ""}`, {
        method: form ? "POST" : "GET", body: form, headers: { "x-pitchlens-access": code }, signal: call.signal, cache: "no-store",
      });
      // The host asks a browser to prove itself now and then. Only loading a page can answer that.
      if (answer.headers.has("x-vercel-mitigated"))
        throw new WatchError("The website's security check stopped this page. Load the page again and choose the same video: it carries on where it stopped.", "full");
      const waited = Number(answer.headers.get("x-pitchlens-waited"));
      if (form && waited) line.sent(weight(pictures), Date.now() - began - waited);
      const body = await answer.json().catch(() => null);
      if (answer.status === 202) {
        sent = taken = true;
        heavy = false;
        if (name) line.taken.add(name);
        // The line works: what broke before does not count towards giving up. What failed does.
        attempt = failures - 1;
        continue;
      }
      if (fetching && (body?.code === "unknown" || body?.code === "again")) {
        // It never arrived, or it failed while nobody asked. Or the server took it and then lost sight of it, which must
        // not happen to the next ones.
        line.hold ||= taken && body.code === "unknown";
        if (name) line.taken.delete(name);
        if (heavy) {
          line.sent(weight(pictures), 2 * PATIENCE.send);
          throw new WatchError(CONNECTION_LOST);
        }
        if (++unknown > 3) throw new WatchError(CONNECTION_LOST);
        sent = false;
        attempt--;
        continue;
      }
      // The line broke in the middle of the answer.
      if (answer.ok && !body) throw new TypeError("cut off");
      if (answer.ok) return body as T;
      failure = typeof body?.detail === "string" ? body.detail : "The AI could not be reached.";
      // An answer of the site itself settles this try. Anything else came from somewhere on the way.
      sent = !body;
      if (["access", "off", "full"].includes(body?.code)) throw new WatchError(failure, body.code);
      // The AI answered, but not with anything useful. That costs money each time: once more, then never again.
      if (body && answer.status !== 429) failures++;
      if (body?.code === "unusable" && (++useless > 1 || answer.status < 500)) throw new WatchError(failure, "unusable");
      if (answer.status < 500 && answer.status !== 429) throw new WatchError(failure);
      // Busy is not broken. A new AI account may only take so much a minute: wait as long as it says.
      if (answer.status === 429) {
        turns++;
        attempt--;
        pause = 1000 * Math.min(60, Math.max(Number(body?.wait) || 0, 2 ** turns)) * (1 + Math.random() / 4);
        busy();
      }
    } catch (e) {
      if (signal.aborted || e instanceof WatchError) throw e;
      failure = CONNECTION_LOST;
      sent = broke = true;
    } finally {
      done?.();
      clearTimeout(patience);
      signal.removeEventListener("abort", hangUp);
    }
    // While there is no connection at all nothing is lost: the question waits until there is one again.
    if (broke && (await line.broke())) attempt--;
    if (attempt >= 3 || over()) throw new WatchError(failure);
    await wait(pause, signal);
    if (over()) throw new WatchError(failure);
  }
}

/** Whether the server has this question already, from before the page was loaded again. Then it is best asked in the same words. */
async function known(step: "stretch" | "look", pictures: Picture[], kits: Kits, hint: string, line: Line): Promise<boolean> {
  const name = await nameOf(step, pictures, kits, hint.slice(0, 300));
  if (!name || line.taken.has(name)) return !!name;
  const answer = await fetch(`/api/watch?answer=${name}`, { headers: { "x-pitchlens-access": line.code }, signal: AbortSignal.timeout(PATIENCE.fetch), cache: "no-store" }).catch(() => null);
  line.signal.throwIfAborted();
  if (answer?.status !== 200 && answer?.status !== 202) return false;
  line.taken.add(name);
  return true;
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
  const mb = await videoReader(signal);
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  const stop = new AbortController();
  const cancel = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
  /** Fewer questions at a time while the AI is busy or the line breaks, and slowly more again. */
  let atOnce = AT_FIRST;
  const remember = (question: string, answer: unknown) => {
    busyFor = busyAt = 0;
    atOnce = Math.min(AT_ONCE, atOnce + 0.5);
    if (carriesOn(paid)) paid.every = EVERY;
    paid.answers[question] = answer;
    keepPaid(paid);
  };
  const goesOut = (question: string, as: number | "close" | "wide") => {
    (paid.asked ??= {})[question] = as;
    keepPaid(paid);
  };
  /** Why the AI will answer nothing more. What it has said so far still counts. */
  let refused: WatchError | null = null;
  /** How long the AI has been busy, and when it last said so. */
  let busyFor = 0;
  let busyAt = 0;
  /** Uploads under way. */
  let sending = 0;
  /** What the connection carries, in bytes a second. */
  let speed = Infinity;
  const room = () => Math.min(BYTES_PER_CALL, Math.max(LEAST_BYTES, speed * SENT_IN));
  let shown = 0;
  let doing = "";
  const progress = (fraction: number, now = doing) =>
    onProgress?.((shown = Math.max(shown, fraction)), (doing = now) + (speed < SLOW ? ". The connection is slow, so it takes longer" : ""));
  let checking: Promise<boolean> | null = null;
  const line: Line = {
    taken: new Set(),
    code,
    signal: stop.signal,
    over: () => !!refused,
    busy: () => {
      const now = Date.now();
      // A phone may have slept since it last said so: that was not waiting.
      busyFor += busyAt && Math.min(now - busyAt, 120_000);
      busyAt = now;
      if (busyFor > BUSY_FOR) throw new WatchError("The AI has been busy for a long time. Try again later: it carries on where it stopped.", "full");
      atOnce = Math.max(1, atOnce - 1);
      onProgress?.(shown, "The AI is busy, waiting for its turn");
    },
    // Several uploads at once over a weak signal are all too slow, one after the other they arrive.
    turn: async () => {
      while (sending >= Math.floor(atOnce)) await wait(200, stop.signal);
      sending++;
      return () => sending--;
    },
    broke: () => {
      atOnce = Math.max(1, atOnce - 1);
      const check = async () => {
        for (let i = 0; ; i++) {
          // Any answer will do, and this one costs nothing.
          const there = navigator.onLine !== false && (await fetch("/api/watch", { signal: AbortSignal.timeout(PATIENCE.check), cache: "no-store" }).then(() => true, () => false));
          stop.signal.throwIfAborted();
          if (there) {
            if (i) progress(shown);
            return i > 0;
          }
          onProgress?.(shown, "No connection. It carries on by itself when there is one");
          await wait(Math.min(30_000, 2000 * 2 ** i), stop.signal, true);
        }
      };
      return (checking ??= check().finally(() => { checking = null; }));
    },
    sent: (bytes, ms) => {
      const now = bytes / Math.max(0.2, ms / 1000);
      speed = Math.min(now, 2 * speed);
    },
  };
  /** Questions that are out. */
  const running = new Set<Promise<void>>();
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
    /** A time whose picture could be read. */
    let good: number | null = null;
    const readable = async (sink: typeof wide, t: number) => {
      try {
        for await (const frame of sink.canvasesAtTimestamps([t])) return !!frame;
      } catch {}
      return false;
    };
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
            if (!jpeg) continue;
            pictures.push({ at: wanted, t: Math.max(0, frame.timestamp), jpeg });
            good = wanted;
          }
          break;
        } catch {
          stop.signal.throwIfAborted();
          // A phone takes the decoder away while it is locked or shows another app. Then even a picture that could be read
          // before cannot be, and nothing is wrong with the file: wait until it can.
          for (let i = 0; good !== null && !(await readable(sink, good)); i++) {
            if (i === 8) throw new WatchError("This device stopped reading the video. Keep this page open and tap again: it carries on where it stopped.");
            onProgress?.(shown, "Waiting for this device to read the video again");
            await wait(Math.min(20_000, 500 * 2 ** i), stop.signal, true);
            failedAt = -1;
          }
          // A damaged spot in the file costs one picture, not the rest.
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
      const pictures = await cut(close, spread, 0.75);
      for (let round = 1; !teams; round++)
        try {
          teams = await ask<TeamKits>("kits", pictures, ["", ""], hint, line);
        } catch (e) {
          // Everything else waits for this one, and a phone's signal comes back.
          if (stop.signal.aborted || !(e instanceof WatchError) || e.code !== "other" || !pictures.length || round === 3) throw e;
          progress(shown, "Waiting for a better connection");
          await wait(10_000 * round, stop.signal);
        }
      if (!teams.football) throw new WatchError("The AI could not see a football match in this video.");
      remember("kits", teams);
    }
    const kits: Kits = [teams.a.kit.slice(0, 120), teams.b.kit.slice(0, 120)];
    const hex = (name: string, i: 0 | 1) => KIT_COLOURS.find((k) => k.name === name)?.hex ?? DEFAULT_COLOURS[i];
    const colours: [string, string] = [hex(teams.a.colour, 0), hex(teams.b.colour, 1)];
    const side = (team: string) => (team === "B" ? 1 : 0) as 0 | 1;
    options.onKits?.({ kits, colours });

    // Cutting pictures and asking about them overlap; at most a few calls are out at once.
    /** Questions it has no useful answer to, by name, and those the file has no pictures for. */
    const hopeless = new Set(paid.hopeless);
    const blind = new Set<string>();
    const lost = (name: string, e: unknown) => {
      if (signal?.aborted || !(e instanceof WatchError)) return;
      if (e.code === "unusable") {
        paid.hopeless = [...hopeless.add(name)];
        keepPaid(paid);
      }
      // The questions already taken still get their answers: they are paid for.
      else if (e.code !== "other") refused ??= e;
    };
    const settle = async () => {
      await Promise.all(running);
      signal?.throwIfAborted();
    };
    /**
     * Cuts the pictures for each item and asks about them. Nothing that goes wrong with one ends the
     * watching: it is tried again after the others, until three rounds in a row have brought nothing.
     */
    const askAll = async <T>(items: T[], how: { name: (item: T) => string; times: (item: T) => number[]; cut: (times: number[], item: T) => Promise<Picture[]>; ask: (item: T, pictures: Picture[]) => Promise<void> }) => {
      const open = (item: T) => !paid.answers[how.name(item)] && !hopeless.has(how.name(item)) && !blind.has(how.name(item));
      for (let round = 0, fruitless = 0; ; round++) {
        const left = items.filter(open);
        if (!left.length || refused || fruitless === 3) return;
        if (round) {
          progress(shown, "Trying the missing parts again");
          await wait(5000 * (fruitless + 1), stop.signal);
        }
        for (const item of left) {
          const name = how.name(item);
          while (running.size >= Math.floor(atOnce)) await Promise.race(running);
          if (refused) break;
          const pictures = await how.cut(how.times(item), item).catch((e) => lost(name, e));
          signal?.throwIfAborted();
          if (pictures && !pictures.length) blind.add(name);
          if (!pictures?.length) continue;
          const p: Promise<void> = how.ask(item, pictures).catch((e) => lost(name, e)).finally(() => running.delete(p));
          running.add(p);
        }
        await settle();
        fruitless = items.filter(open).length < left.length ? 0 : fruitless + 1;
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
    await askAll(parts, {
      name: nameFor,
      times: (part) => part,
      cut: (at) => cut(wide, at, 0.72),
      ask: async (part, pictures) => {
        // Too much for one question, or for a slow line: then it goes in several, and what is answered stays answered.
        const said: Stretch[] = [];
        const halves = Object.entries(paid.answers).flatMap(([question, answer]) => {
          const [, from, to] = /^half ([\d.]+)-([\d.]+)$/.exec(question) ?? [];
          if (!from || +from < pictures[0].t - 0.1 || +to > pictures[pictures.length - 1].t + 0.1) return [];
          said.push(answer as Stretch);
          return [[+from - 0.06, +to + 0.06]];
        });
        const covered = (p: Picture) => halves.some(([from, to]) => p.t >= from && p.t <= to);
        for (let i = 0; i < pictures.length; ) {
          if (covered(pictures[i])) {
            i++;
            continue;
          }
          let end = i;
          while (end < pictures.length && !covered(pictures[end])) end++;
          const rest = pictures.slice(i, end);
          const start = `from ${rest[0].t.toFixed(1)}`;
          const until = Number(paid.asked?.[start]);
          const before = rest.filter((p) => p.t <= until);
          const again = before.length > 0 && (await known("stretch", before, kits, "", line));
          const some = again ? before : rest.slice(0, Math.ceil(rest.length / Math.ceil(weight(rest) / room())));
          goesOut(start, some[some.length - 1].t);
          const [from, to] = [some[0].t, some[some.length - 1].t];
          const { events, ball } = await ask<{ events: Said<Seen>[]; ball: Said<Spell>[] }>("stretch", some, kits, "", line);
          const inside = (t: number) => Math.min(to, Math.max(from, t));
          said.push({
            events: events.filter((e) => e.t >= from - 1 && e.t <= to + 1).map((e) => ({ ...e, t: inside(e.t), team: side(e.team) })),
            ball: ball.map((b) => ({ from: inside(b.from), to: inside(b.to), team: side(b.team) })),
          });
          i += some.length;
          if (some.length < pictures.length) remember(`half ${from.toFixed(1)}-${to.toFixed(1)}`, said[said.length - 1]);
        }
        const got = new Set(pictures.map((p) => p.at));
        const answer: Part = { said, unread: part.filter((t) => !got.has(t)) };
        remember(nameFor(part), answer);
        watching();
      },
    });
    const unasked = new Set(parts.filter((p) => !answered(p) && !blind.has(nameFor(p))).flat());
    const unreadable = new Set(parts.flatMap((p) => (blind.has(nameFor(p)) ? p : answered(p)?.unread ?? [])));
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
    const start = matchStart(stretches, duration);
    const about = (c: Candidate) => `look ${c.t.toFixed(1)} ${c.note}`;
    const around = (c: Candidate) => (c.spread ? SPREAD : LOOK).map((d) => c.t + d).filter((t) => t >= 0 && t < duration);
    const said = (c: Candidate) => paid.answers[about(c)] as Looked | undefined;
    /** Where a goal nobody has looked for stands meanwhile. Just before a kick-off: it belongs to the time before it. */
    const placeOf = (c: Candidate) => (c.spread ? Math.max(0, (c.sign ?? c.t + LOOK_BACK / 2) - 3) : c.t);
    // Every look already paid for counts, also if this time other moments would have been picked.
    const looks = Object.entries(paid.answers).flatMap(([question, answer]) => (question.startsWith("look ") ? [(answer as Looked).of] : []));
    const verdicts = () => {
      const seen = looks.flatMap((c): Verdict[] => {
        const v = said(c);
        // Possibly a goal nobody checked: a person decides, rather than it going missing. What was seen is the sign of it.
        if (!v) return c.goal ? [{ what: c.spread ? "earlier_goal" : "goal", t: placeOf(c), team: c.team ?? 0, sure: false, unseen: true }] : [];
        const times = around(c);
        const t = v.what === "earlier_goal" ? times[0] : Math.min(times[times.length - 1], Math.max(times[0], v.t));
        return [{ what: v.what, sure: v.sure, t, team: side(v.team), look: c.t, off: c.spread ? 0 : Math.abs(t - c.t) }];
      });
      return [...seen, ...passedOver(seen, looks)];
    };
    const hintFor = (c: Candidate) => `${Math.round(c.t)} s, ${c.note}`;
    let next = candidates(events, await loud.catch(() => []), looksFor(duration), looks.filter((l) => !l.spread));
    let from = 0.7;
    for (let pass = 0; pass < 5 && (!pass || next.length); pass++) {
      looks.push(...next);
      const asked = next;
      const to = pass ? (from + 1) / 2 : 0.9; // nobody knows yet how many more passes it takes
      const looking = () => progress(from + (to - from) * (asked.filter(said).length / (asked.length || 1)), pass ? "Looking for goals that were missed" : "Looking again at the big moments");
      looking();
      await askAll(asked, {
        name: about,
        times: around,
        // Too much for the server, or for a slow line: then smaller ones have to do.
        cut: async (at, c) => {
          const before = paid.asked?.[about(c)];
          if (before) {
            const same = await cut(before === "wide" ? wide : close, at, 0.72);
            if (same.length && (await known("look", same, kits, hintFor(c), line))) return same;
          }
          const sharp = await cut(close, at, 0.72);
          const heavy = weight(sharp) > room();
          goesOut(about(c), heavy ? "wide" : "close");
          return heavy ? cut(wide, at, 0.72) : sharp;
        },
        ask: async (c, pictures) => {
          const answer: Looked = { ...(await ask<Said<Verdict>>("look", pictures, kits, hintFor(c), line)), of: c };
          remember(about(c), answer);
          looking();
        },
      });
      from = to;
      // What a look finds can show that a goal was missed, and then that is looked for too.
      next = searches(verdicts(), kickOffs, start).filter((c) => !looks.some((l) => !!l.spread === !!c.spread && Math.abs(l.t - c.t) < (c.spread ? 5 : 2)));
    }
    // What will never be answered is as good as done: the first watch's own words count for it.
    const waiting = looks.filter((c) => !said(c) && !blind.has(about(c)) && !hopeless.has(about(c)));
    // Before the first kick-off players warm up, and shots do not count. But filming may have begun in the middle of the
    // match: whether something was a goal, a person says.
    const all = [...verdicts(), ...unchecked(events, looks.filter(said))]
      .filter((v) => v.t >= start || (v.what !== "shot" && v.what !== "save"))
      .map((v) => (v.t < start ? { ...v, sure: false } : v));
    return {
      watched: { ...summarise(stretches, seen / times.length, missed, seen * EVERY), unread, unlooked: waiting.map((c) => ({ t: placeOf(c), goal: !!c.goal })) },
      moments: outsideShootOut(momentsFrom(all, kickOffs, () => crypto.randomUUID()), events),
      kits,
      colours,
      kickOff: start,
      kickOffs,
      done: !waiting.length && !parts.some((p) => !answered(p) && !blind.has(nameFor(p)) && !hopeless.has(nameFor(p))),
      refused: missed.length || waiting.length ? refused : null,
    };
  } finally {
    signal?.removeEventListener("abort", cancel);
    stop.abort();
    input.dispose();
  }
}
