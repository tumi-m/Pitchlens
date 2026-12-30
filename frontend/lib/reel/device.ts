/** What the page asks of the phone or computer it runs on. Where a browser cannot say, everything goes on as if all were well. */

/** Whether the connection is one people pay for by the megabyte, as far as the browser says. iPhones never do. */
export function metered(): boolean {
  const line = (navigator as { connection?: { saveData?: boolean; type?: string } }).connection;
  return !!line?.saveData || line?.type === "cellular";
}

/** Settles when this page can be seen again, or is no longer wanted. */
export const inSight = (signal: AbortSignal) =>
  new Promise<void>((done) => {
    const look = () => {
      if (document.visibilityState !== "visible" && !signal.aborted) return;
      document.removeEventListener("visibilitychange", look);
      signal.removeEventListener("abort", look);
      done();
    };
    document.addEventListener("visibilitychange", look);
    signal.addEventListener("abort", look);
    look();
  });

/**
 * One tab watches a video at a time: two would send every picture twice, and the later one would write over what a person
 * answered in the other. False if another tab is at it. It is free again when `signal` aborts or the tab closes.
 */
export const holdVideo = (key: string, signal: AbortSignal) =>
  new Promise<boolean>((done) => {
    if (!navigator.locks) return done(true);
    navigator.locks
      .request(`pitchlens-watching ${key}`, { ifAvailable: true }, (lock) => {
        done(!!lock);
        return lock && !signal.aborted ? new Promise<void>((free) => signal.addEventListener("abort", () => free(), { once: true })) : undefined;
      })
      .catch(() => done(true));
  });
