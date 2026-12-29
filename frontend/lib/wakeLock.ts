/** Whether this browser can keep the screen on. */
export function wakeLockSupported() {
  return typeof navigator !== "undefined" && "wakeLock" in navigator;
}

/** Keeps the screen on while long work runs (phones lock after 30 s in Low Power
 *  Mode, which suspends the page). The browser drops the lock whenever the page
 *  is hidden, so it is asked for again when the page is visible. */
export function holdWakeLock(): () => void {
  if (!wakeLockSupported()) return () => {};
  let sentinel: WakeLockSentinel | null = null;
  let stopped = false;
  const request = async () => {
    try {
      const next = await navigator.wakeLock.request("screen");
      if (stopped) {
        next.release().catch(() => {});
        return;
      }
      const previous = sentinel;
      sentinel = next;
      previous?.release().catch(() => {});
    } catch {
      // NotAllowedError while hidden, or the browser refused: the work goes on.
    }
  };
  const visible = () => {
    if (document.visibilityState === "visible") request();
  };
  request();
  document.addEventListener("visibilitychange", visible);
  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", visible);
    sentinel?.release().catch(() => {});
    sentinel = null;
  };
}
