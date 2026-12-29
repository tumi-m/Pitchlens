import { DEFAULT_COLOURS, KIT_COLOURS, type Moment } from "./reel";
import { candidates, momentsFrom, once, summarise, type Kits, type Seen, type Spell, type Stretch, type Verdict, type Watched } from "./watched";

/**
 * Lets the AI watch a match. This device cuts small pictures out of the video and
 * sends those; the video itself stays here. See app/api/watch for the other side.
 */
/** Seconds between pictures on the first watch-through. */
const EVERY = 3;
const WIDE = 672;
const CLOSE = 1120;
const PER_CALL = 60;
/** Leaves room for the form around the pictures: the site takes 4.4 MB a call. */
const BYTES_PER_CALL = 3.8 * 1024 * 1024;
const AT_ONCE = 4;
/** Closer looks cost the most, but one left out is a shot missed: a longer match gets more. */
const looksFor = (duration: number) => Math.min(50, Math.max(12, Math.round(duration / 100)));
/** Around a moment: closely while it happens, then what it led to. */
const LOOK = [-5, -4, -3, -2.25, -1.5, -0.75, 0, 0.75, 1.5, 2.25, 3, 4, 5, 6.5, 8, 12, 20, 30, 45];

export class WatchError extends Error {
  constructor(message: string, readonly code: "access" | "off" | "other" = "other") {
    super(message);
  }
}

type Picture = { t: number; jpeg: Blob };
export type WatchResult = { watched: Watched; moments: Moment[]; kits: Kits; colours: [string, string]; kickOff: number };

/** Roughly what leaves the device, for the sentence beside the button. */
export const megabytesToSend = (duration: number) =>
  Math.max(1, Math.round((duration / EVERY) * 0.04 + Math.min(looksFor(duration), duration / 60) * LOOK.length * 0.09));

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done, fail) => {
    if (signal?.aborted) return fail(signal.reason);
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", () => { clearTimeout(timer); fail(signal.reason); }, { once: true });
  });

async function ask<T>(step: "kits" | "stretch" | "look", pictures: Picture[], kits: Kits, hint: string, code: string, signal?: AbortSignal): Promise<T> {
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
      if (body?.code === "access" || body?.code === "off") throw new WatchError(failure, body.code);
      if (answer.status < 500 && answer.status !== 429) throw new WatchError(failure);
    } catch (e) {
      if (signal?.aborted || e instanceof WatchError) throw e;
      failure = "Connection lost. Check your signal and try again.";
    }
    if (attempt >= 2) throw new WatchError(failure);
    await wait(2000 * 3 ** attempt, signal);
  }
}

export async function watchMatch(
  file: Blob,
  duration: number,
  options: {
    code: string;
    /** Kit colours the person has already set, or the defaults. */
    colours: [string, string];
    /** Times of loud moments, when the listening is done. */
    loud: Promise<number[]>;
    signal?: AbortSignal;
    onProgress?: (fraction: number, doing: string) => void;
  },
): Promise<WatchResult> {
  const { code, signal, onProgress, loud } = options;
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.BlobSource(file), formats: mb.ALL_FORMATS });
  // One failed call ends the others: they cost money.
  const stop = new AbortController();
  const cancel = () => stop.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  if (signal?.aborted) cancel();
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
    async function* cut(sink: typeof wide, times: number[], quality: number): AsyncGenerator<Picture> {
      for await (const frame of sink.canvasesAtTimestamps(times)) {
        stop.signal.throwIfAborted();
        if (!frame) continue;
        const { canvas } = frame;
        const jpeg = canvas instanceof HTMLCanvasElement
          ? await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", quality))
          : await canvas.convertToBlob({ type: "image/jpeg", quality });
        if (jpeg) yield { t: Math.max(0, frame.timestamp), jpeg };
      }
    }
    const all = async (pictures: AsyncGenerator<Picture>) => {
      const list: Picture[] = [];
      for await (const p of pictures) list.push(p);
      return list;
    };

    onProgress?.(0, "Learning the two kits");
    const spread = Array.from({ length: 8 }, (_, i) => duration * (0.12 + i * 0.1));
    const nameOf = (hex: string) => KIT_COLOURS.find((k) => k.hex === hex)?.name;
    const set = options.colours.some((c, i) => c !== DEFAULT_COLOURS[i]) && options.colours.every(nameOf);
    const teams = await ask<{ football: boolean; a: { kit: string; colour: string }; b: { kit: string; colour: string } }>(
      "kits", await all(cut(close, spread, 0.75)), ["", ""],
      set ? `Team A should be the team in ${nameOf(options.colours[0])}, team B the team in ${nameOf(options.colours[1])}.` : "", code, stop.signal);
    if (!teams.football) throw new WatchError("The AI could not see a football match in this video.");
    const kits: Kits = [teams.a.kit.slice(0, 120), teams.b.kit.slice(0, 120)];
    const hex = (name: string, i: 0 | 1) => KIT_COLOURS.find((k) => k.name === name)?.hex ?? options.colours[i];
    const colours: [string, string] = set ? options.colours : [hex(teams.a.colour, 0), hex(teams.b.colour, 1)];
    const side = (team: string) => (team === "B" ? 1 : 0) as 0 | 1;

    // Cutting pictures and asking about them overlap; at most a few calls are out at once.
    const running = new Set<Promise<void>>();
    let fatal: unknown = null;
    const send = async (job: () => Promise<void>) => {
      while (running.size >= AT_ONCE) await Promise.race(running);
      if (fatal) throw fatal;
      const p: Promise<void> = job()
        .catch((e) => {
          if (e instanceof WatchError && e.code === "other") return; // this stretch stays unseen, and is reported as such
          fatal ??= e;
          stop.abort(e);
        })
        .finally(() => running.delete(p));
      running.add(p);
    };
    const settle = async () => {
      await Promise.all(running);
      if (fatal) throw fatal;
      stop.signal.throwIfAborted();
    };

    const stretches: Stretch[] = [];
    let done = 0;
    let seen = 0;
    const watch = (pictures: Picture[]) => send(async () => {
      const [from, to] = [pictures[0].t, pictures[pictures.length - 1].t];
      try {
        const said = await ask<{ events: (Omit<Seen, "team"> & { team: string })[]; ball: (Omit<Spell, "team"> & { team: string })[] }>(
          "stretch", pictures, kits, "", code, stop.signal);
        const inside = (t: number) => Math.min(to, Math.max(from, t));
        stretches.push({
          events: said.events.filter((e) => e.t >= from - 1 && e.t <= to + 1).map((e) => ({ ...e, t: inside(e.t), team: side(e.team) })),
          ball: said.ball.map((b) => ({ from: inside(b.from), to: inside(b.to), team: side(b.team) })),
        });
        seen += pictures.length;
      } finally {
        done += pictures.length;
        onProgress?.(0.03 + 0.67 * Math.min(1, done / times.length), "Watching the match");
      }
    });
    // Whole pictures stored in the file open far faster than the ones in between.
    const packets = new mb.EncodedPacketSink(video);
    const times: number[] = [];
    for (let t = 0; t < duration; t += EVERY) {
      const key = await packets.getKeyPacket(t + EVERY / 2);
      const at = key && key.timestamp >= t - EVERY / 2 ? key.timestamp : t;
      if (!times.length || at > times[times.length - 1] + 0.5) times.push(at);
    }
    let batch: Picture[] = [];
    let size = 0;
    for await (const p of cut(wide, times, 0.72)) {
      if (batch.length >= PER_CALL || size + p.jpeg.size > BYTES_PER_CALL) {
        await watch(batch);
        [batch, size] = [[], 0];
      }
      batch.push(p);
      size += p.jpeg.size;
    }
    if (batch.length) await watch(batch);
    await settle();
    if (seen < times.length / 2) throw new WatchError("The AI could not watch enough of the match. Try again in a few minutes.");

    const events = once(stretches.flatMap((s) => s.events));
    const list = candidates(events, await loud.catch(() => []), looksFor(duration));
    const verdicts: Verdict[] = [];
    let looked = 0;
    for (const c of list) {
      const pictures = await all(cut(close, LOOK.map((d) => c.t + d).filter((t) => t >= 0 && t < duration), 0.72));
      if (!pictures.length) continue;
      await send(async () => {
        try {
          const v = await ask<Omit<Verdict, "team"> & { team: string }>("look", pictures, kits, `${Math.round(c.t)} s, ${c.note}`, code, stop.signal);
          const t = Math.min(pictures[pictures.length - 1].t, Math.max(pictures[0].t, v.t));
          verdicts.push({ ...v, t, team: side(v.team), off: Math.abs(t - c.t) });
        } catch (e) {
          // Possibly a goal nobody checked: a person decides, rather than it going missing.
          if (e instanceof WatchError && e.code === "other" && /^(goal|penalty|a kick-off)/.test(c.note))
            verdicts.push({ what: "goal", t: c.t, team: 0, sure: false });
          else if (!(e instanceof WatchError) || e.code !== "other") throw e;
        } finally {
          onProgress?.(0.7 + (0.3 * ++looked) / list.length, "Looking again at the big moments");
        }
      });
    }
    await settle();
    const first = events.find((e) => e.kind === "kick_off");
    return {
      watched: summarise(stretches, seen / times.length),
      moments: momentsFrom(verdicts, () => crypto.randomUUID()),
      kits,
      colours,
      // Filming starts before the match; a kick-off seen much later follows a goal or the break.
      kickOff: first && first.t < Math.min(900, duration / 3) ? Math.floor(first.t) : 0,
    };
  } finally {
    signal?.removeEventListener("abort", cancel);
    stop.abort();
    input.dispose();
  }
}
