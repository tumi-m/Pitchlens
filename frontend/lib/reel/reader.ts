const PAUSES = [1000, 3000, 6000];
/** A request that went silent is joined by every later one: after this long only loading the page helps, or luck. */
const PATIENCE = 45_000;

export class ReaderMissing extends Error {
  constructor() {
    super("The part of this page that reads videos has not arrived. Check your signal and try again. If that does not help, load the page again and choose the same video.");
  }
}

/**
 * The part of the page that reads and writes videos. It is its largest file and comes last, so it is the one a weak line
 * loses: it is asked for again before anything is given up.
 */
export async function videoReader(signal?: AbortSignal): Promise<typeof import("mediabunny")> {
  signal?.throwIfAborted();
  let stop = () => {};
  let late: ReturnType<typeof setTimeout> | undefined;
  const over = new Promise<never>((_, fail) => {
    stop = () => fail(signal?.reason);
    signal?.addEventListener("abort", stop);
    late = setTimeout(() => fail(new ReaderMissing()), PATIENCE);
  });
  try {
    for (const pause of PAUSES) {
      const reader = await Promise.race([import("mediabunny").catch(() => null), over]);
      if (reader) return reader;
      await Promise.race([new Promise((done) => setTimeout(done, pause)), over]);
    }
    return await Promise.race([import("mediabunny").catch(() => { throw new ReaderMissing(); }), over]);
  } finally {
    clearTimeout(late);
    signal?.removeEventListener("abort", stop);
  }
}
