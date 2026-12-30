"use client";
import { useEffect } from "react";

/**
 * A page that lost one of its files on the way looks as it should and does nothing. This depends on none of them. It
 * loads the page again by itself, but never a second time before a page has run, nor when that would throw away what
 * someone is doing; otherwise it says what to do. The host's security check, too, can only be answered by loading a
 * page. The browser holds this back until the styles are there: what was lost before is found afterwards, by its status
 * or because everything has arrived or failed and the page still does not run.
 */
const GUARD = `(function () {
  var MARK = "pitchlens-loaded-again", ONCE_MORE = ", then choose your video once more";
  // The page runs, or has run. It lost a file; its styles; one of the next page. It takes too long. It is being loaded again.
  var ran = false, broken = false, bare = false, lost = false, slow = false, leaving = false;
  // Someone is choosing a video, has chosen one on the page at this address, tapped a link at this time.
  var picking = false, held = null, going = 0;
  var note = null, button = null, covering = false;
  // An error screen of the page's own code clears everything away.
  var keep = new MutationObserver(function () {
    if (note && !note.isConnected && document.documentElement) document.documentElement.appendChild(note);
  });
  function hush() {
    keep.disconnect();
    if (note) note.remove();
    note = button = null;
    if (covering && document.body) document.body.inert = false;
    covering = false;
  }
  // A page that does not run is covered: nothing on it can be used.
  function say(words, offer, cover) {
    hush();
    note = document.createElement("div");
    note.setAttribute("role", offer ? "alert" : "status");
    note.setAttribute("data-page-load", "");
    note.style.cssText = "position:fixed;left:0;right:0;bottom:0;z-index:99;padding:16px;background:#1A1A4E;color:#F8F9FA;font:17px/1.5 system-ui,sans-serif;text-align:center;display:grid;align-content:center;justify-items:center;gap:16px" + (cover ? ";top:0;background:#0A0A0F" : "");
    var p = document.createElement("p");
    p.style.cssText = "margin:0;max-width:26em";
    p.textContent = words;
    note.appendChild(p);
    if (offer) {
      button = document.createElement("button");
      button.textContent = "Load again";
      button.style.cssText = "min-height:48px;padding:0 28px;border:0;border-radius:12px;background:#2ECC71;color:#0A0A0F;font:inherit;font-weight:600;cursor:pointer";
      note.appendChild(button);
    }
    document.documentElement.appendChild(note);
    keep.observe(document, { childList: true, subtree: true });
    if (!cover) return;
    covering = true;
    if (document.body) document.body.inert = true;
    button.focus();
  }
  function again() {
    try {
      if (navigator.onLine === false || sessionStorage.getItem(MARK)) return false;
      sessionStorage.setItem(MARK, "1");
      if (!sessionStorage.getItem(MARK)) return false;
    } catch (e) { return false; }
    leaving = true;
    say("Loading this page again\\u2026", true, true);
    location.reload();
    return true;
  }
  function look() {
    if (ran || leaving) return;
    var here = held === location.pathname;
    if (broken) {
      // A tapped link is on its way: loading this page again would call it back.
      if (going && Date.now() - going < 8000) setTimeout(look, 8000);
      else if (picking || going || !again()) say("This page did not load completely. Load it again" + (picking ? ONCE_MORE : "") + ".", true, true);
    } else if (slow) say((here ? "Your video is chosen, but this" : "This") + " page is still loading. If nothing happens, load it again" + (here ? ONCE_MORE : "") + ".", true);
    else if (here) say("Your video is chosen. It opens as soon as this page has finished loading.");
  }
  function lose() {
    if (broken) return;
    broken = true;
    look();
  }
  function unstyled() { say("This page did not load completely. Load it again.", true); }
  function ours(url) { return String(url).indexOf(location.origin + "/_next/static/") === 0; }
  function refused() {
    return performance.getEntriesByType("resource").some(function (r) { return r.responseStatus >= 400 && ours(r.name); });
  }
  addEventListener("error", function (e) {
    var t = e.target;
    if (t === window) {
      if (/^(Uncaught )?(ChunkLoadError|Error)?:? ?Loading chunk /.test(e.message)) lose();
    } else if (t && t.tagName === "SCRIPT" && ours(t.src)) {
      if (ran) lost = true;
      else lose();
    } else if (t && t.tagName === "LINK" && t.rel === "stylesheet" && ours(t.href)) {
      bare = true;
      if (ran) unstyled();
      else lose();
    }
  }, true);
  addEventListener("load", function () {
    if (!ran && refused()) lose();
    setTimeout(function () { if (!ran) lose(); }, 4000);
  });
  setTimeout(function () {
    slow = true;
    if (!broken) look();
  }, 25000);
  // Heard here, before the page's code: while that waits for a lost file it swallows every click.
  addEventListener("click", function (e) {
    var t = e.target;
    if (button && t === button) return location.reload();
    if (ran || !t || !t.closest) return;
    if (t.type === "file") picking = true;
    else if (t.closest("a[href]")) going = Date.now();
  }, true);
  addEventListener("change", function (e) {
    var t = e.target;
    if (!t || t.type !== "file" || !t.files.length) return;
    held = location.pathname;
    if (ran) return;
    picking = true;
    look();
  }, true);
  window.pitchlensRuns = function (runs) {
    if (!runs) {
      // The next page lost a file on the way, and nothing is thrown away by asking for it again.
      var here = held === location.pathname;
      if (!lost || here || !again()) say("This page stopped working. Load it again" + (here ? ONCE_MORE + ": what the AI has already answered is kept" : "") + ".", true, true);
      return;
    }
    ran = true;
    if (leaving) return;
    if (bare) return unstyled();
    hush();
    try { sessionStorage.removeItem(MARK); } catch (e) {}
  };
  if (refused()) lose();
})()`;

/** Goes into the head. */
export const PageGuard = () => <script dangerouslySetInnerHTML={{ __html: GUARD }} />;

/** Tells the guard that everything has arrived and runs, or that the page broke and was taken down. */
export function PageRuns() {
  useEffect(() => {
    const tell = (window as { pitchlensRuns?: (runs: boolean) => void }).pitchlensRuns;
    tell?.(true);
    return () => tell?.(false);
  }, []);
  return null;
}
