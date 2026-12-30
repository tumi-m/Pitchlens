"use client";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Download, Film, Flag, Loader2, Pause, Play, Share2 } from "lucide-react";
import { ACCESS_CODE_CHARACTERS, cleanAccessCode, clockTime, setVisionAccessCode, sizeLabel, visionAccessCode } from "@/lib/review/vision";
import { ReelError, cutReel, measureSeconds, takesExtras, type ReelFile, type ReelQuality } from "@/lib/reel/cut";
import {
  CLIP_AFTER, CLIP_BEFORE, CLIP_BEFORE_AFTERMATH, DEFAULT_COLOURS, DEFAULT_TEAMS, KINDS, KIT_COLOURS, MAX_MOMENTS, LEAVING, byTime, clipsFor, finalScore, hasSide, kindLabel, loadReel, reelFileName, reelKey, reelSeconds,
  reelSummary, saveReel, scoreKnown, shareSeconds,
  type Moment, type MomentKind, type ReelMatch, type Side,
} from "@/lib/reel/reel";
import { CannotListen, listenForMoments } from "@/lib/reel/listen";
import { holdVideo, inSight, metered } from "@/lib/reel/device";
import { ReaderMissing, videoReader } from "@/lib/reel/reader";
import { WatchError, carriesOn, halfWatched, keepPaid, megabytesToSend, paidFor, watchMatch, type KitsSeen, type WatchResult } from "@/lib/reel/watch";
import { flip, merge, unfinished, type Watched } from "@/lib/reel/watched";
import { holdWakeLock } from "@/lib/wakeLock";
import { Checker } from "./Checker";
import { ExampleResult } from "./ExampleResult";
import { KitQuestion } from "./KitQuestion";
import { MatchStats } from "./MatchStats";
import { MomentList } from "./MomentList";
import { Stripe } from "./Kit";
import { Poster } from "./Poster";
import { Scoreboard } from "./Scoreboard";
import { Scrubber } from "./Scrubber";
import { useEarlyChoice } from "@/lib/hooks/useEarlyChoice";

const SPEEDS = [1, 2, 4];
/** The original-quality reel is built in memory: past this a phone runs out. */
const MAX_ORIGINAL_BYTES = 400 * 1024 * 1024;
const kitName = (hex: string) => KIT_COLOURS.find((k) => k.hex === hex)?.name ?? "";
const spans = (missed: [number, number][]) => missed.map(([from, to]) => `${clockTime(from)}–${clockTime(to)}`).join(", ");
const TAG_KEYS: Record<string, MomentKind> = { g: "goal", c: "chance", s: "save", k: "highlight" };
const swap = <T,>(pair: [T, T], side: Side, value: T): [T, T] => (side === 0 ? [value, pair[1]] : [pair[0], value]);

/** `ai`: whether this site's AI was on when the page was built, until the site has answered. `children`: more to read before a video is chosen. */
export function ReelMaker({ ai, children }: { ai: boolean; children?: ReactNode }) {
  useEarlyChoice();
  const player = useRef<HTMLVideoElement>(null);
  const building = useRef<AbortController | null>(null);
  const listening = useRef<AbortController | null>(null);
  /** Where the clip being checked ends: the video waits there for an answer. */
  const stopAt = useRef<number | null>(null);
  /** How far through the match the listening is, or null when it is not. */
  const [heard, setHeard] = useState<number | null>(null);
  /** The loud moments of this video, for the AI to look at. */
  const loud = useRef<Promise<number[]>>(Promise.resolve([]));
  const watching = useRef<AbortController | null>(null);
  const [canWatch, setCanWatch] = useState<boolean | null>(null);
  const can = canWatch ?? ai;
  /** The setting the site's owner still has to add before the AI can watch. */
  const [needs, setNeeds] = useState<string | null>(null);
  /** The site did not say whether its AI can watch: the free way works meanwhile, but not without a word. */
  const [unreached, setUnreached] = useState(false);
  /** Team names, the score and the list stay away until there is something in them, then for as long as this video is open. */
  const [used, setUsed] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  /** What keeps the AI from answering on this site, such as an account without credit. */
  const [trouble, setTrouble] = useState("");
  const [watch, setWatch] = useState<{ done: number; doing: string } | null>(null);
  const [watched, setWatched] = useState<Watched | undefined>();
  const [code, setCode] = useState("");
  const [askCode, setAskCode] = useState(false);
  /** After the AI has watched, the highlights make themselves: at once, and again when the last question is answered. */
  const [makeNext, setMakeNext] = useState(false);
  /** The kits the AI saw, while the person still has to say whose is whose; then their answer. */
  const [whose, setWhose] = useState<KitsSeen | null>(null);
  const turned = useRef<boolean | null>(null);
  /** What the AI found, waiting for that answer. */
  const held = useRef<WatchResult | null>(null);
  const tools = useRef<HTMLDetailsElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [duration, setDuration] = useState(0);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [teams, setTeams] = useState<[string, string]>(DEFAULT_TEAMS);
  const [colours, setColours] = useState<[string, string]>(DEFAULT_COLOURS);
  const [moments, setMoments] = useState<Moment[]>([]);
  const [kickOff, setKickOff] = useState(0);
  const [ticks, setTicks] = useState<[number, number]>([0, 0]);
  const [replays, setReplays] = useState(true);
  const [extras, setExtras] = useState(true);
  const [side, setSide] = useState<Side>(0);
  const [saved, setSaved] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [below, setBelow] = useState(false);
  /** Said where the person tapped: by the video, or by the button that makes the highlights. */
  const [error, setError] = useState<{ text: string; by: "video" | "make" } | null>(null);
  const fail = (text: string, by: "video" | "make" = "video") => setError({ text, by });
  const [status, setStatus] = useState("");
  const [reel, setReel] = useState<(ReelFile & { url: string; file: File; quality: ReelQuality; made: string }) | null>(null);

  const names = useMemo<[string, string]>(
    () => [teams[0].trim() || DEFAULT_TEAMS[0], teams[1].trim() || DEFAULT_TEAMS[1]],
    [teams],
  );
  const ordered = useMemo(() => byTime(moments), [moments]);
  const clips = useMemo(() => clipsFor(moments, duration), [moments, duration]);
  const { missed, unread, unlooked, more, partial } = unfinished(watched, moments);
  /** Nothing but its questions stands between the match and its score. */
  const whole = !!watched && !missed.length && !unread.length && !watched.unlooked?.some((u) => !u.goal);
  const match = useMemo<ReelMatch>(() => ({ teams: names, colours, moments: ordered, kickOff, partial }), [names, colours, ordered, kickOff, partial]);
  const score = finalScore(moments);
  const originalBytes = file && duration ? (file.size / duration) * reelSeconds(clips) : 0;
  const hasGoal = score[0] + score[1] > 0;
  const known = scoreKnown(match);
  const toCheck = ordered.filter((m) => m.kind === "found");
  // What the finished video shows: change it and the video on screen is out of date.
  const contents = {
    share: JSON.stringify([match, replays && hasGoal]),
    original: JSON.stringify(clips.map((c) => [c.from, c.to])),
  };
  const outdated = !!reel && reel.made !== contents[reel.quality];
  /** What the video being made will show. */
  const underWay = useRef<{ quality: ReelQuality; made: string } | null>(null);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => () => { if (reel) URL.revokeObjectURL(reel.url); }, [reel]);
  useEffect(() => () => { building.current?.abort(); listening.current?.abort(); watching.current?.abort(); }, []);
  useEffect(() => {
    let here = true;
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    let answered = false;
    let turn = 0;
    const stop = () => { window.removeEventListener("online", check); window.removeEventListener("focus", check); };
    const check = async () => {
      clearTimeout(timer);
      const mine = ++turn;
      // A phone's connection can die without a word.
      const said = await fetch("/api/watch", { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!here || mine !== turn) return;
      if (typeof said?.available === "boolean") {
        answered = true;
        // Its owner may be switching it on in another tab.
        if (said.available) stop();
        setUnreached(false);
        setCanWatch(said.available);
        setNeeds(said.available ? null : said.needs ?? null);
        return;
      }
      if (answered) return;
      // A weak signal is not a "no": the question is asked again. A site built without the AI goes on with the free way.
      if (++tries === 2) {
        if (!ai) setCanWatch((now) => now ?? false);
        setUnreached(true);
      }
      if (tries < 8) timer = setTimeout(check, 2000 * tries);
    };
    setCode(visionAccessCode());
    setAskCode(!visionAccessCode());
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    void check();
    return () => { here = false; clearTimeout(timer); stop(); };
  }, [ai]);
  const [half, setHalf] = useState<string[]>([]);
  useEffect(() => { if (!file) setHalf(halfWatched()); }, [file]);
  // Better known now than after choosing a video.
  useEffect(() => {
    if (!canWatch) return;
    let here = true;
    fetch("/api/watch/test").then((r) => r.json()).then((said) => { if (here && said.works === false && said.detail) setTrouble(said.detail); }).catch(() => {});
    return () => { here = false; };
  }, [canWatch]);
  const full = used || !can || toolsOpen || !!watch || !!watched || heard !== null || moments.length > 0;
  useEffect(() => { if (file && full) setUsed(true); }, [file, full]);
  /** The AI waits for an answer. */
  const question = !!whose || (!!watched && toCheck.length > 0);
  // It is asked at the top, under the video. Whoever has scrolled on would wait for highlights that wait for them.
  useEffect(() => {
    if (!question) return;
    const field = document.activeElement;
    const typing = field instanceof HTMLInputElement && !["range", "checkbox", "file"].includes(field.type);
    const show = () => {
      if (typing) field.blur(); // a phone's keyboard covers it too
      window.scrollTo({ top: 0, behavior: "smooth" });
    };
    if (!typing) return show();
    let timer = setTimeout(show, 1500);
    const wait = () => { clearTimeout(timer); timer = setTimeout(show, 1500); };
    field.addEventListener("input", wait);
    return () => { clearTimeout(timer); field.removeEventListener("input", wait); };
  }, [question]);
  // A phone that goes to sleep stops cutting pictures and making the video.
  const busy = watch !== null || makeNext || progress !== null;
  useEffect(() => (busy ? holdWakeLock() : undefined), [busy]);
  useEffect(() => {
    if (file) setSaved(saveReel(reelKey(file), { teams, colours, moments, kickOff, watched }));
  }, [file, teams, colours, moments, kickOff, watched]);

  /** Another video, or none: back to the start. */
  function choose(next: File | null) {
    building.current?.abort();
    listening.current?.abort();
    watching.current?.abort();
    loud.current = Promise.resolve([]);
    watching.current = null;
    setWatch(null);
    setMakeNext(false);
    setWhose(null);
    turned.current = null;
    again.current = false;
    held.current = null;
    setHeard(null);
    stopAt.current = null;
    const earlier = next && loadReel(reelKey(next));
    setFile(next);
    setUrl(next ? URL.createObjectURL(next) : "");
    setUsed(false);
    setToolsOpen(!can && !earlier?.watched);
    setDuration(0);
    setNow(0);
    setPlaying(false); // changing the video stops it without a pause event
    setTeams(earlier?.teams ?? DEFAULT_TEAMS);
    setColours(earlier?.colours ?? DEFAULT_COLOURS);
    setMoments(earlier?.moments ?? []);
    setKickOff(earlier?.kickOff ?? 0);
    setWatched(earlier?.watched);
    setTicks([0, 0]);
    setExtras(true);
    setReel(null);
    setError(null);
    setStatus(earlier?.moments.length ? `Your ${earlier.moments.length} tagged moments are back.` : "");
  }

  // A match lives on this page only: the menu must not throw one away that is being worked on, and its links to
  // this page would change nothing.
  useEffect(() => {
    const leave = (e: Event) => {
      if (!file) return;
      const stay = !!(watching.current || building.current) && !confirm("Stop working on this match? What the AI has seen so far is kept.");
      const here = (e as CustomEvent<string>).detail;
      if (!stay && here !== "/" && here !== "/reel") return;
      e.preventDefault();
      if (stay) return;
      choose(null);
      window.scrollTo(0, 0);
    };
    window.addEventListener(LEAVING, leave);
    return () => window.removeEventListener(LEAVING, leave);
  });

  const seek = useCallback((t: number) => {
    const el = player.current;
    if (!el) return;
    el.currentTime = Math.min(el.duration || 0, Math.max(0, t));
    setNow(el.currentTime);
  }, []);

  function toggle() {
    const el = player.current;
    if (!el) return;
    stopAt.current = null;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  }

  async function loaded(el: HTMLVideoElement, of: File) {
    el.playbackRate = speed;
    let length = el.duration;
    let unread = "This recording does not say how long it is. Save it again as an MP4 and choose that.";
    if (!Number.isFinite(length)) {
      const reading = "Reading the video…";
      setStatus(reading);
      length = await measureSeconds(of).catch((e) => {
        if (e instanceof ReaderMissing) unread = e.message;
        return 0;
      });
      setStatus((now) => (now === reading ? "" : now));
    }
    if (player.current !== el || el.src !== url) return; // another video was chosen meanwhile
    setDuration(length);
    if (!length) fail(unread);
    // What is wrong with the file is said when it is cut. What the page itself lacks is asked for as long as the video is open.
    for (let can: boolean | null = null; can === null; ) {
      can = await takesExtras(of).catch((e) => (e instanceof ReaderMissing ? null : true));
      if (player.current !== el || el.src !== url) return;
      if (can === null) await new Promise((done) => setTimeout(done, 10_000));
      else setExtras(can);
    }
  }
  // It comes before it is needed: then a line that breaks once a video is chosen does not matter.
  useEffect(() => void videoReader().catch(() => {}), []);
  // Nobody should have to watch a whole match to find ten clips. Where the AI can watch, it does more
  // than listening can, and starts with a tap. Once per video, and never over someone's own tags.
  const listened = useRef<File | null>(null);
  useEffect(() => {
    if (canWatch !== false || !file || !duration || listened.current === file) return;
    listened.current = file;
    if (!moments.length && !watched) void listen(file, duration);
  });

  /**
   * Whether the AI's team A is the page's second team: false, true, or null when only a person can say.
   * Colours someone picked settle it if the AI saw them too. Otherwise a typed name or a tagged side needs an answer.
   */
  function crossed(seen: [string, string]): boolean | null {
    if (turned.current !== null) return turned.current;
    // One picked colour is enough. The other may still be the page's own, which says nothing.
    const picked = ([0, 1] as const).filter((i) => colours[i] !== DEFAULT_COLOURS[i]);
    const straight = picked.some((i) => colours[i] === seen[i]);
    const other = picked.some((i) => colours[i] === seen[1 - i]);
    if (straight !== other) return other;
    const typed = teams.some((t, i) => t.trim() && t.trim() !== DEFAULT_TEAMS[i]);
    return picked.length || typed || moments.some(hasSide) ? null : false;
  }
  /** What to ask about: the team someone named. */
  const asked: Side = !teams[0].trim() || teams[0].trim() === DEFAULT_TEAMS[0] ? (teams[1].trim() && teams[1].trim() !== DEFAULT_TEAMS[1] ? 1 : 0) : 0;

  /** Kept with the answers already paid for: watching the rest later goes the same way round. */
  function remember(other: boolean) {
    turned.current = other;
    if (!file) return;
    const paid = paidFor(reelKey(file), colours);
    paid.flipped = other;
    paid.called = teams;
    keepPaid(paid);
  }

  /** Puts what the AI found on the page, unless whose kit is whose is still to be said. */
  function finish(seen: WatchResult) {
    const other = crossed(seen.colours);
    if (other === null) {
      held.current = seen;
      setWhose(seen);
      return setStatus("One question before your highlights.");
    }
    held.current = null;
    setWhose(null);
    remember(other);
    const found = other ? flip(seen.watched, seen.moments) : seen;
    const kits: [string, string] = other ? [seen.colours[1], seen.colours[0]] : seen.colours;
    const merged = merge(moments, watched?.told ?? [], found.moments, seen.kickOffs, MAX_MOMENTS);
    setMoments(merged.moments);
    setWatched({ ...found.watched, told: merged.told, kickOff: seen.kickOff });
    // Unless a person has set or cleared it: the rest of the match may be where it was.
    if (kickOff === (watched?.kickOff ?? 0)) setKickOff(seen.kickOff);
    if (!watched) {
      const mine = (i: Side) => colours[i] !== DEFAULT_COLOURS[i];
      const worn: [string, string] = [mine(0) ? colours[0] : kits[0], mine(1) ? colours[1] : kits[1]];
      setColours(worn);
      // Which team is at home cannot be seen; what they wear can.
      const called = teams.map((t, i) => (!t.trim() || t.trim() === DEFAULT_TEAMS[i] ? kitName(worn[i]) : t)) as [string, string];
      if (called[0] && called[1] && called[0] !== called[1]) setTeams(called);
    }
    // Not by themselves while watching on can still find something: then there is a button for that.
    setMakeNext(seen.done && merged.moments.length > 0);
    const doubt = merged.moments.some((m) => m.kind === "found");
    const all = seen.done && !found.watched.missed?.length && !found.watched.unread?.length;
    setStatus(
      !all ? "The AI has watched most of your match."
        : doubt ? "The AI has watched your match and is making your highlights. It was not sure of everything."
        : merged.moments.length ? "The AI has watched your match." : "The AI has watched your match and saw no goals or shots.",
    );
  }
  // The names and tags may change while the AI watches: finish with how they are now.
  const latest = useRef({ crossed, finish, question, whole });
  useEffect(() => { latest.current = { crossed, finish, question, whole }; });

  // Whoever has entered the code on this device before only has to choose the video. Once per video: Stop means stop.
  // Not on mobile data, which costs money too, and not in the middle of something else: then there is the button.
  const begun = useRef<File | null>(null);
  useEffect(() => {
    if (!canWatch || trouble || !file || !duration || begun.current === file) return;
    begun.current = file;
    if (watched && !more) setMakeNext(moments.length > 0); // back for the video of a match it has already seen
    else if (!askCode && !metered() && !playing && !now && !toolsOpen && (watched || !moments.length) && carriesOn(paidFor(reelKey(file), colours))) void watchForMe();
  });
  // Once nothing is left to ask, the highlights get the score: whether the last goal was settled by its question, in the
  // list, or by removing it. If that happens while the AI watches on, they follow when it stops, however it stops.
  const scored = useRef<{ file: File | null; known: boolean }>({ file: null, known: true });
  useEffect(() => {
    if (watch && scored.current.file === file) return;
    if (watched && known && scored.current.file === file && !scored.current.known && moments.length) setMakeNext(true);
    scored.current = { file, known };
  }, [file, known, watched, watch, moments.length]);

  /** One tap: the AI watches, the score and stats fill in, and the highlights are made. */
  async function watchForMe(tapped = false) {
    if (!file || !duration || watching.current) return;
    const clean = cleanAccessCode(code);
    if (!clean || !setVisionAccessCode(clean)) {
      setAskCode(true);
      return fail(clean ? ACCESS_CODE_CHARACTERS : "Enter the access code first.");
    }
    const controller = new AbortController();
    watching.current = controller;
    listening.current?.abort();
    setHeard(null);
    player.current?.pause();
    setError(null);
    setAskCode(false);
    setStatus("");
    setWatch({ done: 0, doing: "Getting ready" });
    setToolsOpen(false); // what comes next belongs in sight
    const paid = paidFor(reelKey(file), colours);
    if (tapped) paid.hopeless = []; // whoever asks for it gets another try
    // The rest goes the way round of what is already there. And who has said whose kit is whose is not asked again.
    turned.current = (watched || paid.called?.every((t, i) => t === teams[i]) ? paid.flipped : null) ?? null;
    loud.current = listenForMoments(file, duration, { signal: controller.signal }).catch(() => []);
    try {
      const free = await holdVideo(reelKey(file), controller.signal);
      if (!free) throw new WatchError("Another tab of this browser is already watching this video. Go on there, or close it and tap again.");
      // That tab has finished since this one was opened, and someone may have put things right there.
      if (!watched && !moments.length && loadReel(reelKey(file))?.watched) {
        begun.current = null;
        return choose(file);
      }
      const seen = await watchMatch(file, duration, {
        code: clean,
        paid,
        loud: loud.current,
        signal: controller.signal,
        onProgress: (done, doing) => { if (!controller.signal.aborted) setWatch({ done, doing }); },
        onKits: (kits) => {
          setTrouble(""); // it has just answered
          if (!controller.signal.aborted && latest.current.crossed(kits.colours) === null) setWhose(kits);
        },
      });
      if (controller.signal.aborted) return;
      latest.current.finish(seen);
      if (seen.refused) refusedBy(seen.refused);
    } catch (e) {
      if (controller.signal.aborted) return;
      setWhose(null);
      refusedBy(e);
    } finally {
      controller.abort(); // also lets go of the video for other tabs
      if (watching.current === controller) {
        watching.current = null;
        setWatch(null);
      }
    }
  }
  function refusedBy(e: unknown) {
    if (!(e instanceof WatchError)) console.error(e);
    if (e instanceof WatchError && e.code === "access") {
      setVisionAccessCode("");
      setCode("");
      setAskCode(true);
    }
    fail(e instanceof WatchError || e instanceof ReaderMissing ? e.message : "The AI could not watch this video in this browser.");
  }
  function answerKit(kit: 0 | 1) {
    remember(kit !== asked);
    setWhose(null);
    if (held.current) finish(held.current);
  }

  /** Finds clips by their noise and offers them. Tagging by hand works meanwhile. */
  async function listen(of: File, length: number) {
    listening.current?.abort();
    const controller = new AbortController();
    listening.current = controller;
    setError(null);
    setStatus("");
    setHeard(0);
    try {
      const times = await listenForMoments(of, length, { signal: controller.signal, onProgress: (p) => setHeard(p) });
      if (controller.signal.aborted) return;
      setMoments((all) => [
        ...all,
        // Not where someone already tagged something.
        ...times.filter((t) => all.every((m) => Math.abs(m.t - t) > CLIP_BEFORE + CLIP_AFTER))
          .map((t) => ({ id: crypto.randomUUID(), kind: "found" as const, side: 0 as const, t, player: "" })),
      ]);
      // Someone may have started tagging meanwhile: what they just did stays on screen.
      setStatus((now) => now || (times.length
        ? `Found ${times.length} loud moment${times.length === 1 ? "" : "s"}.`
        : "No moment was much louder than the rest. Tag them yourself."));
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof ReaderMissing) return fail(e.message);
      if (!(e instanceof CannotListen)) console.error(e);
      setStatus((now) => now || "This video's sound cannot be searched here. Tag the moments yourself.");
    } finally {
      if (listening.current === controller) {
        listening.current = null;
        setHeard(null);
      }
    }
  }

  /** Plays a found clip up to its end, then waits. */
  function show(moment: Moment) {
    const el = player.current;
    if (!el) return;
    if (speed !== 1) setRate(1);
    seek(moment.t - (moment.after ? CLIP_BEFORE_AFTERMATH : 6)); // the goal itself was a while before its celebration
    stopAt.current = Math.min(duration, moment.t + CLIP_AFTER);
    void el.play().catch(() => {});
  }
  function answer(moment: Moment, kind: MomentKind | null, to: Side) {
    setMoments((all) => (kind ? all.map((m) => (m.id === moment.id ? { ...m, kind, side: to } : m)) : all.filter((m) => m.id !== moment.id)));
    if (kind === "goal") setTicks((n) => swap(n, to, n[to] + 1));
    setStatus(kind === "goal" ? `Goal for ${names[to]} at ${clockTime(moment.t)}` : "");
    const next = toCheck.find((m) => m.id !== moment.id);
    if (next) show(next);
    else {
      stopAt.current = null;
      player.current?.pause();
      const left = kind !== null || moments.length > 1;
      // The score is known then, unless part of the match is still to be watched.
      setStatus(!left ? "Nothing left to show. Add a moment yourself."
        : !whole ? "All checked. Make your highlights."
        : watch ? "All checked. Your highlights with the score follow when the AI has finished."
        : "All checked. Making your highlights with the score.");
    }
  }

  function setRate(rate: number) {
    setSpeed(rate);
    if (player.current) player.current.playbackRate = rate;
  }

  function tag(kind: MomentKind) {
    if (moments.length >= MAX_MOMENTS) return setStatus(`A reel holds up to ${MAX_MOMENTS} moments.`);
    // Down, never up: a goal tagged when the video has ended must not lie after its end.
    const t = Math.floor((player.current?.currentTime ?? now) * 100) / 100;
    setMoments((all) => [...all, { id: crypto.randomUUID(), kind, side, t, player: "" }]);
    if (kind === "goal") setTicks((n) => swap(n, side, n[side] + 1));
    setStatus(`${kindLabel(kind)} for ${names[side]} at ${clockTime(t)}`);
  }
  const skip = (by: number) => seek((player.current?.currentTime ?? 0) + by);

  useEffect(() => {
    if (!file) return;
    const press = (e: KeyboardEvent) => {
      const on = e.target instanceof Element ? e.target : null;
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      // Typing a name, or playing the finished video with its own controls.
      if (on?.closest("input:not([type=range]):not([type=checkbox]):not([type=file]), textarea, select, video, [contenteditable]")) return;
      const key = e.key.toLowerCase();
      if (key === " ") {
        // Whoever moves around by keyboard presses the focused button with it.
        if (on?.closest("button, a, summary, input:not([type=range])")) return;
        if (!e.repeat) toggle();
      } else if (key === "arrowleft") skip(-10);
      else if (key === "arrowright") skip(30);
      else if (e.repeat || (tools.current && !tools.current.open)) return; // the buttons these stand for are folded away
      else if (key === "1" || key === "2") setSide(key === "1" ? 0 : 1);
      else if (TAG_KEYS[key] && duration) tag(TAG_KEYS[key]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  });

  const change = (id: string, patch: Partial<Moment>) =>
    setMoments((all) => all.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  /** `tapped`: from the button below the list, where the finished video is out of sight. */
  async function build(quality: ReelQuality, tapped = false) {
    if (!file || building.current) return;
    const controller = new AbortController();
    building.current = controller;
    underWay.current = { quality, made: contents[quality] };
    if (!question || tapped) player.current?.pause(); // the clip a question is about plays on
    setError(null);
    setProgress(0); // the one before stays on the page until this one is there
    setBelow(tapped);
    try {
      const made = await cutReel(file, clips, match, quality, {
        replays,
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      if (controller.signal.aborted) return;
      setReel({
        ...made,
        url: URL.createObjectURL(made.blob),
        file: new File([made.blob], reelFileName(names), { type: "video/mp4" }),
        quality,
        made: contents[quality],
      });
      again.current = false;
      setStatus(latest.current.question && latest.current.whole ? "Your highlights are ready. Answer the question and they get the score too." : "Your highlights are ready.");
      if (tapped) requestAnimationFrame(() => results.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } catch (e) {
      if (!controller.signal.aborted && watched && !tapped && !again.current && !(e instanceof ReelError || e instanceof ReaderMissing)) {
        // Nobody was watching: a phone that was locked or showed another app takes the encoder away. Once more, when it is back.
        console.warn(e);
        again.current = true;
        await inSight(controller.signal);
        if (!controller.signal.aborted) setMakeNext(true);
      } else if (!controller.signal.aborted) {
        console.error(e);
        setStatus("");
        // Said where the progress was: nobody looks below the list for a video that made itself.
        const by = watched && !tapped ? "video" : "make";
        fail(
          e instanceof ReelError || e instanceof ReaderMissing
            ? e.message
            : quality === "share"
              ? "The highlights could not be made in this browser. Try the original-quality version, or another browser."
              : "The highlights could not be made from this video in this browser.",
          by,
        );
      }
    } finally {
      if (building.current === controller) building.current = null;
      underWay.current = null;
      setProgress(null);
    }
  }
  /** The making has failed once by itself. */
  const again = useRef(false);

  useEffect(() => {
    if (!makeNext) return;
    if (progress !== null) {
      // What is being made is no longer what is wanted: finishing it would only keep people waiting.
      if (underWay.current?.made === contents.share) setMakeNext(false);
      else if (underWay.current?.quality === "share") building.current?.abort();
      return;
    }
    setMakeNext(false);
    if (clips.length) void build("share");
  });

  async function share() {
    if (!reel) return;
    try {
      await navigator.share({ files: [reel.file], text: reelSummary(match) });
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) fail("Sharing failed. Save the video and send it from your gallery.", "make");
    }
  }
  const canShare = !!reel && typeof navigator !== "undefined" && !!navigator.canShare?.({ files: [reel.file] });

  const picker = (label: string, className: string) => (
    <label className={`${className} cursor-pointer min-h-11 focus-within:ring-2 focus-within:ring-pitch-green`}>
      {label}
      <input
        type="file"
        accept="video/*,.mp4,.mov,.m4v,.webm"
        className="sr-only"
        aria-label="Match video"
        onChange={(e) => {
          if (e.target.files?.[0]) choose(e.target.files[0]);
          e.target.value = "";
          e.target.blur();
        }}
      />
    </label>
  );

  // Said wherever the person is: without it, the page would look like tagging by hand is all it can do.
  const noAnswer = unreached ? (
    <div role="alert" className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 space-y-3 text-sm text-amber-100">
      <p>This page could not reach the AI, so it cannot watch the match for you yet. Load the page again{file && " and choose the video again"}.</p>
      <button className="pitch-button-secondary min-h-11" onClick={() => location.reload()}>Load again</button>
    </div>
  ) : trouble && !error && (
    <p role="alert" className="rounded-xl border border-amber-400/30 bg-amber-400/10 p-4 text-sm text-amber-100">
      The AI cannot watch matches on this site right now. {trouble}
    </p>
  );

  if (!file) {
    return (
      <div className="max-w-6xl mx-auto pt-8 lg:pt-20">
        <div className="grid lg:grid-cols-[1.15fr_1fr] gap-12 lg:gap-16 items-center">
          <div className="space-y-6 min-w-0">
            <h1 className="text-4xl sm:text-6xl font-bold leading-[1.08] tracking-tight text-balance">
              {can ? "AI watches your match for you" : "Turn your match video into highlights"}
            </h1>
            <p className="text-lg text-pitch-muted leading-relaxed max-w-lg">
              {can
                ? "Choose the video. AI watches the match, counts the goals, shots and possession, and makes one short highlights video for the team chat."
                : "Pitchlens finds the loud moments for you. Say which were goals and get one short video with the score on screen, ready for the team chat."}
            </p>
            {picker("Choose match video", "pitch-button-primary w-full sm:w-auto py-4 px-10 text-lg")}
            {can && half.length > 0 && (
              <p className="text-sm max-w-lg">
                The AI has not finished <span className="font-semibold break-all">{half[0]}</span>. Choose it again and it carries on where it stopped.
              </p>
            )}
            <p className="text-sm text-pitch-muted max-w-lg">
              {can
                ? "Any length. The video stays on this device; only small pictures from it go to the AI."
                : "Free, any length. The video stays on this device: nothing is uploaded, so it uses no data."}
            </p>
            {noAnswer}
            {needs && (
              <p className="text-sm text-pitch-muted border-t border-white/10 pt-6">
                AI can do all of this by itself, but it is switched off on this site. For the owner: set{" "}
                <code className="text-white break-all">{needs}</code> in Vercel, then redeploy.
              </p>
            )}
          </div>
          {can && <ExampleResult />}
        </div>
        {children}
      </div>
    );
  }

  const alert = (by: "video" | "make") =>
    error?.by === by && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-200">{error.text}</p>;
  const tagging = (
    <>
      <div className="grid grid-cols-2 gap-2">
        {([0, 1] as const).map((s) => (
          <button
            key={s}
            aria-pressed={side === s}
            onClick={() => setSide(s)}
            className={`${side === s ? "bg-white/15 text-white ring-2 ring-inset ring-white/70" : "bg-white/5 text-pitch-muted hover:bg-white/10"} flex items-center gap-3 min-h-12 min-w-0 px-3 rounded-xl font-semibold transition-colors`}
          >
            <Stripe colour={colours[s]} className="w-1.5 h-6 rounded-sm" />
            <span className="truncate">{names[s]}</span>
          </button>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-2">
        {KINDS.map(({ kind, label }) => (
          <button key={kind} disabled={!duration} onClick={() => tag(kind)} className="pitch-button-secondary min-h-14 px-1 text-base">
            {label}
          </button>
        ))}
      </div>
      {/* Filming starts before the match does: goal minutes count from here. */}
      <div className="flex items-center gap-2 text-sm">
        {kickOff > 0 ? (
          <>
            <button className="flex items-center gap-2 min-h-11 px-2 text-left" onClick={() => seek(kickOff)}>
              <Flag size={16} className="text-pitch-green shrink-0" />
              <span>Kick-off at <span className="text-pitch-green tabular-nums">{clockTime(kickOff)}</span></span>
            </button>
            <button className="pitch-button-ghost min-h-11 px-3" onClick={() => setKickOff(0)}>Clear</button>
          </>
        ) : (
          <button
            className="pitch-button-ghost min-h-11 px-2"
            disabled={!duration}
            onClick={() => {
              const t = Math.floor(player.current?.currentTime ?? now);
              if (t < 1) return setStatus("Goal minutes already count from the start. Go to the kick-off, then tap this.");
              setKickOff(t);
              setStatus("Goal minutes now count from the kick-off.");
            }}
          >
            <Flag size={16} /> Kick-off is here
          </button>
        )}
      </div>
    </>
  );
  const offer = !watch && !whose && (watched ? partial : can) && (
    <form className="rounded-xl bg-white/5 p-4 space-y-3" onSubmit={(e) => { e.preventDefault(); void watchForMe(true); }}>
      {missed.length > 0 ? (
        <p>The AI has not seen <span className="font-semibold tabular-nums">{spans(missed)}</span> yet, so the score may miss goals.</p>
      ) : unlooked > 0 && (
        <p>The AI still has to look closely at {unlooked === 1 ? "one moment" : `${unlooked} moments`}, so the numbers may change.</p>
      )}
      {unread.length > 0 && (
        <p>
          The video cannot be read at <span className="font-semibold tabular-nums">{spans(unread)}</span>. If there was a goal, add it
          yourself, or choose a complete copy of the file.
        </p>
      )}
      {can && askCode && (!watched || more) && (
        <label className="block text-sm">
          Access code from the Pitchlens owner
          <input type="password" autoComplete="off" className="pitch-input w-full mt-2" value={code} onChange={(e) => setCode(e.target.value)} />
        </label>
      )}
      {can && (!watched || more) && (
        <button className="pitch-button-primary w-full py-4 text-base" disabled={!duration}>
          {watched ? "Watch the rest" : "Watch the match for me"}
        </button>
      )}
      {watched ? (
        <button
          type="button"
          className={`${can && more ? "pitch-button-ghost" : "pitch-button-primary"} w-full min-h-11`}
          onClick={() => {
            setWatched({ ...watched, missed: [], unread: [], unlooked: [] });
            setMakeNext(moments.length > 0);
          }}
        >
          The score is right as it is
        </button>
      ) : (
        <p className="text-sm text-pitch-muted">
          AI finds the goals, shots, saves and possession, then makes your highlights. It sends about {megabytesToSend(duration)} MB of
          small pictures to Anthropic&apos;s AI{metered() && ", and you are on mobile data"}; the video stays here. Only use footage you may share.
        </p>
      )}
    </form>
  );
  // Without the AI, tagging is what the page is for: open, with nothing to fold it away.
  const folds = can || !!watched || !toolsOpen;
  const toolbox = (
    <details ref={tools} open={toolsOpen} onToggle={(e) => setToolsOpen(e.currentTarget.open)} className={folds ? "group border-y border-white/10" : ""}>
      <summary className={folds ? "flex items-center justify-between min-h-12 cursor-pointer text-sm font-medium list-none [&::-webkit-details-marker]:hidden" : "hidden"}>
        {watch || watched ? "Add a moment yourself" : "Name the teams or add a moment yourself"} <ChevronDown size={18} className="text-pitch-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className={folds ? "space-y-3 pb-4" : "space-y-3"}>
        {!folds && toCheck.length > 0 && <p className="text-sm text-pitch-muted border-t border-white/10 pt-3">Something missing? Tag it yourself:</p>}
        {tagging}
      </div>
    </details>
  );
  const making = progress !== null && (
    <div className="space-y-3">
      <p className="flex items-center gap-2 text-sm">
        <Loader2 size={16} className="animate-spin" /> Making your highlights… {Math.floor(progress * 100)}%
      </p>
      <progress className="w-full accent-green-500" value={progress} max={1} />
      <p className="text-xs text-pitch-muted">Keep this page open.</p>
      <button className="pitch-button-secondary min-h-11" onClick={() => building.current?.abort()}>Cancel</button>
    </div>
  );
  const ready = reel && (
    <div ref={results} className="space-y-3 scroll-mt-24" data-testid="reel-ready">
      <video src={reel.url} controls playsInline className="w-full rounded-xl bg-black" aria-label="Your highlights" />
      {outdated && <p className="text-sm text-amber-200">This video is from before your last changes. {progress !== null ? "The new one is on its way." : "Make it again to update it."}</p>}
      {!reel.hasSound && <p className="text-xs text-pitch-muted">No sound: this recording has none that can be copied.</p>}
      <div className="grid grid-cols-2 gap-2">
        {canShare && (
          <button className="pitch-button-primary min-h-12" onClick={() => void share()}><Share2 size={18} /> Share</button>
        )}
        <a className={`${canShare ? "pitch-button-secondary" : "pitch-button-primary col-span-2"} min-h-12`} href={reel.url} download={reel.file.name}>
          <Download size={18} /> Save ({sizeLabel(Math.max(reel.blob.size, 1024 ** 2))})
        </a>
      </div>
    </div>
  );

  return (
    <div
      className="max-w-6xl mx-auto grid grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_380px] lg:grid-rows-[auto_1fr] gap-6 pt-2"
      onClick={(e) => {
        // A button keeps the focus after a mouse click, and Space would press it again instead of playing.
        const on = document.activeElement;
        if (e.detail && on instanceof HTMLElement && on.matches("button, summary, [type=checkbox]")) on.blur();
      }}
    >
      {/* On a phone the video stays in sight above what it is about; on a wide screen, beside it. */}
      <section className="space-y-3 min-w-0 lg:contents">
        <div className="sticky top-16 z-10 -mx-4 sm:mx-0 bg-pitch-black sm:rounded-2xl overflow-hidden lg:self-start lg:row-span-2">
          <video
            ref={player}
            src={url}
            playsInline
            preload="metadata"
            className="w-full max-h-[45vh] lg:max-h-[62vh] bg-black"
            onLoadedMetadata={(e) => void loaded(e.currentTarget, file)}
            onTimeUpdate={(e) => {
              const el = e.currentTarget;
              setNow(el.currentTime);
              if (stopAt.current !== null && !el.seeking && el.currentTime >= stopAt.current) {
                stopAt.current = null;
                el.pause();
              }
            }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onClick={toggle}
            onError={() => fail("This browser cannot play this video. Try Safari or Chrome, or save the video as an H.264 MP4.")}
          />
          <div className="px-4 pt-2 pb-3 space-y-1">
            <Scrubber now={now} duration={duration} moments={ordered} teams={names} colours={colours} onSeek={seek} />
            <div className="flex items-center gap-2">
              <button className="pitch-button-secondary min-h-11 px-3" onClick={() => skip(-10)}>−10 s</button>
              <button
                className="pitch-button-secondary min-h-11 px-4"
                aria-label={playing ? "Pause" : "Play"}
                onClick={toggle}
              >
                {playing ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button className="pitch-button-secondary min-h-11 px-3" onClick={() => skip(30)}>+30 s</button>
              <button
                className="pitch-button-secondary min-h-11 px-3"
                aria-label={`Playback speed ${speed}×`}
                onClick={() => setRate(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
              >
                {speed}×
              </button>
              <span className="ml-auto text-sm tabular-nums text-pitch-muted">{clockTime(now)} / {clockTime(duration)}</span>
            </div>
            <p className="hidden lg:block pt-1 text-xs text-pitch-muted">
              Keys: Space plays, ← → skip{toolsOpen && ", 1 2 pick the team, G goal, C chance, S save, K skill"}
            </p>
          </div>
        </div>

        <div className="space-y-3 min-w-0">
          {(!watched || more) && noAnswer}
          {alert("video")}
          {whose && <KitQuestion team={names[asked]} kits={whose.kits} colours={whose.colours} onAnswer={answerKit} />}
          {watch && (
            <div className="rounded-xl bg-white/5 p-4 space-y-3">
              <div className="flex items-baseline justify-between gap-4">
                <p className="flex items-center gap-2 font-semibold"><Loader2 size={16} className="animate-spin" /> {watch.doing}…</p>
                <span className="text-3xl font-bold tabular-nums">{Math.floor(watch.done * 100)}%</span>
              </div>
              <progress className="w-full accent-green-500" value={watch.done} max={1} aria-label="Watching" />
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-pitch-muted">
                  Keep this page open. The highlights follow by themselves. About {megabytesToSend(duration)} MB of small pictures go to
                  Anthropic&apos;s AI; the video stays here. Only use footage you may share.
                </p>
                <button className="pitch-button-ghost min-h-11 px-3 text-sm" onClick={() => { watching.current?.abort(); watching.current = null; setWatch(null); setWhose(null); }}>Stop</button>
              </div>
            </div>
          )}
          {offer}
          {heard !== null && (
            <div className="rounded-xl bg-white/5 p-4 space-y-3">
              <p className="flex items-center gap-2 font-semibold"><Loader2 size={16} className="animate-spin" /> Listening for the big moments… {Math.floor(heard * 100)}%</p>
              <progress className="w-full accent-green-500" value={heard} max={1} aria-label="Listening" />
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-pitch-muted">Shouting and cheering, found on this device.</p>
                <button className="pitch-button-ghost min-h-11 px-3 text-sm" onClick={() => { listening.current?.abort(); setHeard(null); }}>Stop</button>
              </div>
            </div>
          )}
          {toCheck.length > 0 && (
            <Checker
              moment={toCheck[0]}
              left={toCheck.length}
              teams={names}
              colours={colours}
              meanwhile={makeNext || progress !== null}
              onAnswer={(kind, to) => answer(toCheck[0], kind, to)}
              onAgain={() => show(toCheck[0])}
            />
          )}
          {toolbox}
          <p role="status" className="text-sm text-pitch-green min-h-5">{status}</p>
          {(can || error) && !watch && !whose && heard === null && !moments.length && (
            <button className="pitch-button-ghost w-full min-h-11" disabled={!duration} onClick={() => void listen(file, duration)}>
              {watched ? "Find the loud moments instead" : can ? "Only find the loud moments, without sending anything" : "Find the loud moments"}
            </button>
          )}
        </div>
      </section>

      <aside className="space-y-5 min-w-0">
        {/* After the AI has watched, what it made comes first. */}
        {watched && progress !== null && !below && making}
        {watched && ready}
        {full && (
          <Scoreboard
            teams={teams}
            names={names}
            colours={colours}
            score={score}
            ticks={ticks}
            onName={(s, name) => setTeams((t) => swap(t, s, name))}
            onColour={(s, hex) => setColours((c) => swap(c, s, hex))}
          />
        )}

        {watched && <MatchStats watched={watched} moments={ordered} teams={names} colours={colours} />}

        {ordered.length === 0 ? toolsOpen && !watch && (
          <p className="text-sm text-pitch-muted">
            To tag a moment yourself, pick the team, then tap Goal, Chance, Save or Skill just after it happens. Each clip starts {CLIP_BEFORE} seconds before your tap.
          </p>
        ) : (
          <MomentList
            moments={ordered}
            teams={names}
            colours={colours}
            kickOff={kickOff}
            onOpen={(m) => seek(m.t - CLIP_BEFORE)}
            onChange={change}
            onRemove={(id) => setMoments((all) => all.filter((m) => m.id !== id))}
          />
        )}
        {!saved && <p className="text-xs text-amber-200">This browser will not save your tags. Finish before closing the page.</p>}

        {progress !== null ? (!watched || below) && making : (clips.length > 0 || (toolsOpen && !watch)) && (
          <div className="space-y-3">
            <button className={`${reel && !outdated ? "pitch-button-secondary" : "pitch-button-primary"} w-full min-h-12 text-base`} disabled={!clips.length} onClick={() => void build("share", !!watched)}>
              <Film size={18} /> {reel ? "Make highlights again" : "Make highlights"}{clips.length > 0 && ` (${clockTime(shareSeconds(clips, { replays, extras, partial }))})`}
            </button>
            {toCheck.length > 0 && (
              <p className="text-sm text-pitch-muted">
                Ready now, with every clip found. The score appears once you have checked them.
              </p>
            )}
            {!extras && clips.length > 0 && (
              <p className="text-sm text-pitch-muted">
                This recording&apos;s sound cannot be paused, so the video has no opening or closing card and no replays.
              </p>
            )}
            {extras && hasGoal && (
              <label className="flex items-center justify-center gap-3 min-h-11 text-sm cursor-pointer">
                <input type="checkbox" className="size-5 accent-pitch-green" checked={replays} onChange={(e) => setReplays(e.target.checked)} />
                Slow-motion replays of goals
              </label>
            )}
            {clips.length > 0 && originalBytes <= MAX_ORIGINAL_BYTES && (
              <button className="pitch-button-ghost w-full min-h-11" onClick={() => void build("original", !!watched)}>
                Original quality, no score on screen ({sizeLabel(Math.max(originalBytes, 1024 ** 2))})
              </button>
            )}
          </div>
        )}
        {alert("make")}

        {!watched && progress === null && ready}
        {known && (hasGoal || reel) && <Poster match={match} onError={(text) => (text ? fail(text, "make") : setError(null))} />}
        {picker("Choose another video", "pitch-button-ghost w-full")}
      </aside>
    </div>
  );
}
