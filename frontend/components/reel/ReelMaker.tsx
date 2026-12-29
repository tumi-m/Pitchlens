"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Film, Loader2, Pause, Play, Share2, Trash2 } from "lucide-react";
import { clockTime, sizeLabel } from "@/lib/review/vision";
import { ReelError, cutReel, measureSeconds, type ReelFile, type ReelQuality } from "@/lib/reel/cut";
import {
  KINDS, MAX_MOMENTS, byTime, clipsFor, finalScore, kindLabel, loadReel, reelFileName, reelKey, reelSeconds, reelSummary, saveReel,
  type Moment, type MomentKind, type Side,
} from "@/lib/reel/reel";

const SPEEDS = [1, 2, 4];
/** The original-quality reel is built in memory: past this a phone runs out. */
const MAX_ORIGINAL_BYTES = 400 * 1024 * 1024;
const DEFAULT_TEAMS: [string, string] = ["Home", "Away"];

export function ReelMaker() {
  const player = useRef<HTMLVideoElement>(null);
  const building = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [duration, setDuration] = useState(0);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [teams, setTeams] = useState<[string, string]>(DEFAULT_TEAMS);
  const [moments, setMoments] = useState<Moment[]>([]);
  const [side, setSide] = useState<Side>(0);
  const [saved, setSaved] = useState(true);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [reel, setReel] = useState<(ReelFile & { url: string; file: File; made: string }) | null>(null);

  const names = useMemo<[string, string]>(
    () => [teams[0].trim() || DEFAULT_TEAMS[0], teams[1].trim() || DEFAULT_TEAMS[1]],
    [teams],
  );
  const ordered = useMemo(() => byTime(moments), [moments]);
  const clips = useMemo(() => clipsFor(moments, duration), [moments, duration]);
  const seconds = reelSeconds(clips);
  const score = finalScore(moments);
  const originalBytes = file && duration ? (file.size / duration) * seconds : 0;
  // What the finished video shows: change it and the video on screen is out of date.
  const contents = JSON.stringify([names, ordered]);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);
  useEffect(() => () => { if (reel) URL.revokeObjectURL(reel.url); }, [reel]);
  useEffect(() => () => building.current?.abort(), []);
  useEffect(() => {
    if (file) setSaved(saveReel(reelKey(file), { teams, moments }));
  }, [file, teams, moments]);

  function choose(next: File | undefined) {
    if (!next) return;
    building.current?.abort();
    const earlier = loadReel(reelKey(next));
    setFile(next);
    setUrl(URL.createObjectURL(next));
    setDuration(0);
    setNow(0);
    setPlaying(false); // changing the video stops it without a pause event
    setTeams(earlier?.teams ?? DEFAULT_TEAMS);
    setMoments(earlier?.moments ?? []);
    setReel(null);
    setError("");
    setStatus(earlier?.moments.length ? `Your ${earlier.moments.length} tagged moments are back.` : "");
  }

  const seek = useCallback((t: number) => {
    const el = player.current;
    if (!el) return;
    el.currentTime = Math.min(el.duration || 0, Math.max(0, t));
    setNow(el.currentTime);
  }, []);

  function toggle() {
    const el = player.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  }

  async function loaded(el: HTMLVideoElement, of: File) {
    el.playbackRate = speed;
    let length = el.duration;
    if (!Number.isFinite(length)) length = await measureSeconds(of).catch(() => 0);
    if (player.current !== el || el.src !== url) return; // another video was chosen meanwhile
    setDuration(length);
    if (!length) setError("This recording does not say how long it is. Save it again as an MP4 and choose that.");
  }

  function setRate(rate: number) {
    setSpeed(rate);
    if (player.current) player.current.playbackRate = rate;
  }

  function tag(kind: MomentKind) {
    if (moments.length >= MAX_MOMENTS) return setStatus(`A reel holds up to ${MAX_MOMENTS} moments.`);
    const t = Math.round((player.current?.currentTime ?? now) * 100) / 100;
    setMoments((all) => [...all, { id: crypto.randomUUID(), kind, side, t, player: "" }]);
    setStatus(`${kindLabel(kind)} for ${names[side]} at ${clockTime(t)}`);
  }
  const change = (id: string, patch: Partial<Moment>) =>
    setMoments((all) => all.map((m) => (m.id === id ? { ...m, ...patch } : m)));

  async function build(quality: ReelQuality) {
    if (!file || building.current) return;
    const controller = new AbortController();
    building.current = controller;
    player.current?.pause();
    setError("");
    setReel(null);
    setProgress(0);
    try {
      const made = await cutReel(file, clips, { teams: names, moments: ordered }, quality, {
        signal: controller.signal,
        onProgress: (p) => setProgress(p),
      });
      if (controller.signal.aborted) return;
      setReel({
        ...made,
        url: URL.createObjectURL(made.blob),
        file: new File([made.blob], reelFileName(names), { type: "video/mp4" }),
        made: contents,
      });
      setStatus("Your highlights are ready.");
    } catch (e) {
      if (!controller.signal.aborted) {
        console.error(e);
        setError(
          e instanceof ReelError
            ? e.message
            : quality === "share"
              ? "The highlights could not be made in this browser. Try the original-quality version, or another browser."
              : "The highlights could not be made from this video in this browser.",
        );
      }
    } finally {
      if (building.current === controller) building.current = null;
      setProgress(null);
    }
  }

  async function share() {
    if (!reel) return;
    try {
      await navigator.share({ files: [reel.file], text: reelSummary({ teams: names, moments }) });
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) setError("Sharing failed. Save the video and send it from your gallery.");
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
          choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
    </label>
  );

  if (!file)
    return (
      <div className="max-w-xl mx-auto pt-12 space-y-6">
        <h1 className="text-4xl font-bold leading-tight">Turn your match video into highlights</h1>
        <p className="text-pitch-muted leading-relaxed">
          Watch it back, tap when something good happens, and get one short video with the score on screen, ready for the team chat.
        </p>
        {picker("Choose match video", "pitch-button-primary w-full sm:w-auto py-4 px-8 text-base")}
        <p className="text-sm text-pitch-muted">
          Free, any length. The video stays on this device: nothing is uploaded, so it uses no data.
        </p>
      </div>
    );

  return (
    <div className="max-w-6xl mx-auto grid lg:grid-cols-[minmax(0,1fr)_380px] gap-6 pt-2">
      <section className="space-y-3 min-w-0">
        <div className="sticky top-16 z-10 -mx-4 sm:mx-0 bg-pitch-black sm:rounded-2xl overflow-hidden">
          <video
            ref={player}
            src={url}
            playsInline
            preload="metadata"
            className="w-full max-h-[45vh] lg:max-h-[62vh] bg-black"
            onLoadedMetadata={(e) => void loaded(e.currentTarget, file)}
            onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onClick={toggle}
            onError={() => setError("This browser cannot play this video. Try Safari or Chrome, or save the video as an H.264 MP4.")}
          />
          <div className="px-4 pt-2 pb-3 space-y-2">
            <input
              type="range"
              aria-label="Position in the match"
              className="w-full h-6 accent-green-500"
              min={0}
              max={duration || 1}
              step={0.1}
              value={Math.min(now, duration || 1)}
              onChange={(e) => seek(Number(e.target.value))}
            />
            <div className="flex items-center gap-2">
              <button className="pitch-button-secondary min-h-11 px-3" onClick={() => seek((player.current?.currentTime ?? 0) - 10)}>−10 s</button>
              <button
                className="pitch-button-secondary min-h-11 px-4"
                aria-label={playing ? "Pause" : "Play"}
                onClick={toggle}
              >
                {playing ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <button className="pitch-button-secondary min-h-11 px-3" onClick={() => seek((player.current?.currentTime ?? 0) + 30)}>+30 s</button>
              <button
                className="pitch-button-secondary min-h-11 px-3"
                aria-label={`Playback speed ${speed}×`}
                onClick={() => setRate(SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length])}
              >
                {speed}×
              </button>
              <span className="ml-auto text-sm tabular-nums text-pitch-muted">{clockTime(now)} / {clockTime(duration)}</span>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          {([0, 1] as const).map((s) => (
            <button
              key={s}
              aria-pressed={side === s}
              onClick={() => setSide(s)}
              className={`${side === s ? "pitch-button-primary" : "pitch-button-secondary"} min-h-12 min-w-0`}
            >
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
        <p role="status" className="text-sm text-pitch-green min-h-5">{status}</p>
      </section>

      <aside className="space-y-5 min-w-0">
        <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-3">
          {([0, 1] as const).map((s) => (
            <label key={s} className={`text-xs text-pitch-muted ${s === 1 ? "order-3" : ""}`}>
              Team {s + 1}
              <input
                className="pitch-input w-full mt-1"
                value={teams[s]}
                maxLength={40}
                onChange={(e) => setTeams((t) => (s === 0 ? [e.target.value, t[1]] : [t[0], e.target.value]))}
              />
            </label>
          ))}
          <p className="order-2 text-3xl font-bold tabular-nums pb-2" data-testid="reel-score">{score[0]}–{score[1]}</p>
        </div>

        {ordered.length === 0 ? (
          <p className="text-sm text-pitch-muted">
            Pick the team, then tap Goal, Chance, Save or Skill just after it happens. Each clip starts 9 seconds before your tap.
          </p>
        ) : (
          <ul className="divide-y divide-white/10" aria-label="Tagged moments">
            {ordered.map((m) => (
              <li key={m.id} className="py-2 flex items-center gap-2">
                <button className="min-h-11 text-left text-sm shrink-0 w-28" onClick={() => seek(m.t - 9)}>
                  <span className="block font-medium">{kindLabel(m.kind)} <span className="text-pitch-green tabular-nums">{clockTime(m.t)}</span></span>
                  <span className="block text-xs text-pitch-muted truncate">{names[m.side]}</span>
                </button>
                <input
                  className="pitch-input flex-1 min-w-0 py-2 px-3"
                  aria-label={`Player for ${kindLabel(m.kind)} at ${clockTime(m.t)}`}
                  placeholder="Player"
                  value={m.player}
                  maxLength={40}
                  onChange={(e) => change(m.id, { player: e.target.value })}
                />
                <button
                  className="pitch-button-ghost min-h-11 min-w-11 px-0"
                  aria-label={`Remove ${kindLabel(m.kind)} at ${clockTime(m.t)}`}
                  onClick={() => setMoments((all) => all.filter((x) => x.id !== m.id))}
                >
                  <Trash2 size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
        {!saved && <p className="text-xs text-amber-200">This browser will not save your tags. Finish before closing the page.</p>}

        {progress !== null ? (
          <div className="space-y-3">
            <p className="flex items-center gap-2 text-sm">
              <Loader2 size={16} className="animate-spin" /> Making your highlights… {Math.floor(progress * 100)}%
            </p>
            <progress className="w-full accent-green-500" value={progress} max={1} />
            <p className="text-xs text-pitch-muted">Keep this page open.</p>
            <button className="pitch-button-secondary min-h-11" onClick={() => building.current?.abort()}>Cancel</button>
          </div>
        ) : (
          <div className="space-y-3">
            <button className={`${reel?.made === contents ? "pitch-button-secondary" : "pitch-button-primary"} w-full min-h-12 text-base`} disabled={!clips.length} onClick={() => void build("share")}>
              <Film size={18} /> {reel ? "Make highlights again" : "Make highlights"}{clips.length > 0 && ` (${clockTime(seconds)})`}
            </button>
            {clips.length > 0 && originalBytes <= MAX_ORIGINAL_BYTES && (
              <button className="pitch-button-ghost w-full min-h-11" onClick={() => void build("original")}>
                Original quality, no score on screen ({sizeLabel(Math.max(originalBytes, 1024 ** 2))})
              </button>
            )}
          </div>
        )}
        {error && <p role="alert" className="rounded-xl border border-red-400/30 bg-red-400/10 p-4 text-sm text-red-200">{error}</p>}

        {reel && (
          <div className="space-y-3" data-testid="reel-ready">
            <video src={reel.url} controls playsInline className="w-full rounded-xl bg-black" aria-label="Your highlights" />
            {reel.made !== contents && <p className="text-sm text-amber-200">You changed the tags since this video was made. Make it again to update it.</p>}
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
        )}
        {picker("Choose another video", "pitch-button-ghost w-full")}
      </aside>
    </div>
  );
}
