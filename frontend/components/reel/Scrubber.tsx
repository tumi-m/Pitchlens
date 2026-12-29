"use client";
import { useRef, type CSSProperties } from "react";
import { clockTime } from "@/lib/review/vision";
import { CLIP_BEFORE, captionOf, kindLabel, type Moment } from "@/lib/reel/reel";
import { kitFill } from "./Kit";

/** The position in the match, with a dot above the line for every tagged moment. */
export function Scrubber({ now, duration, moments, teams, colours, onSeek }: {
  now: number;
  duration: number;
  moments: Moment[];
  teams: [string, string];
  colours: [string, string];
  onSeek: (t: number) => void;
}) {
  const lane = useRef<HTMLDivElement>(null);
  const share = (t: number) => (duration ? Math.min(1, t / duration) : 0);

  /** Dots can sit closer than a fingertip: a tap goes to the dot nearest to it, not the one on top. */
  function nearest(x: number, fallback: Moment) {
    const box = lane.current?.getBoundingClientRect();
    if (!box?.width) return fallback;
    const t = ((x - box.left) / box.width) * duration;
    return moments.reduce((best, m) => (Math.abs(m.t - t) < Math.abs(best.t - t) ? m : best), fallback);
  }

  return (
    <div>
      {/* Above the line, not on it: a drag that starts on a dot would never reach the slider. */}
      <div ref={lane} className="relative h-5 mx-2.5">
        {duration > 0 && moments.map((m) => (
          <button
            key={m.id}
            // The list of moments does the same from the keyboard, without 100 stops on the way to Play.
            tabIndex={-1}
            aria-label={`Go to ${kindLabel(m.kind)} at ${clockTime(m.t)}`}
            title={`${clockTime(m.t)} ${captionOf(m, teams)}`}
            className={`absolute -top-1 h-7 w-7 -translate-x-1/2 grid place-items-center ${m.kind === "goal" ? "z-10" : ""}`}
            style={{ left: `${share(m.t) * 100}%` }}
            onClick={(e) => onSeek((e.detail ? nearest(e.clientX, m) : m).t - CLIP_BEFORE)}
          >
            <span className={`rounded-full ${m.kind === "goal" ? "size-3.5" : "size-2"}`} style={kitFill(colours[m.side])} />
          </button>
        ))}
      </div>
      <input
        type="range"
        aria-label="Position in the match"
        aria-valuetext={`${clockTime(now)} of ${clockTime(duration)}`}
        className="reel-scrub"
        style={{ "--at": share(now) } as CSSProperties}
        min={0}
        max={duration || 1}
        step={0.1}
        value={Math.min(now, duration || 1)}
        onChange={(e) => onSeek(Number(e.target.value))}
      />
    </div>
  );
}
