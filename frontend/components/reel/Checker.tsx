"use client";
import { clockTime } from "@/lib/review/vision";
import type { Moment, MomentKind, Side } from "@/lib/reel/reel";
import { Stripe } from "./Kit";

/** One question per found clip, while it plays above: whose goal, worth keeping, or nothing. */
export function Checker({ moment, left, teams, colours, meanwhile, onAnswer, onAgain }: {
  moment: Moment;
  left: number;
  teams: [string, string];
  colours: [string, string];
  /** Nothing waits for the answer. */
  meanwhile: boolean;
  onAnswer: (kind: MomentKind | null, side: Side) => void;
  onAgain: () => void;
}) {
  return (
    <section aria-label="Check the clips" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">
          What happened at <span className="text-pitch-green tabular-nums">{clockTime(moment.t)}</span>?
        </h2>
        <button className="pitch-button-ghost min-h-11 px-3 text-sm" onClick={onAgain}>Play the clip</button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {([0, 1] as const).map((s) => (
          <button key={s} onClick={() => onAnswer("goal", s)} className="flex items-center gap-3 min-h-14 min-w-0 px-3 rounded-xl font-semibold bg-white/10 hover:bg-white/15">
            <Stripe colour={colours[s]} className="w-1.5 h-7 rounded-sm" />
            <span className="truncate">Goal {teams[s]}</span>
          </button>
        ))}
        <button onClick={() => onAnswer("kept", 0)} className="pitch-button-secondary min-h-14 text-base">Keep it</button>
        <button onClick={() => onAnswer(null, 0)} className="pitch-button-secondary min-h-14 text-base">Nothing</button>
      </div>
      <p className="text-sm text-pitch-muted">{left === 1 ? "Last one." : `${left} clips to check.`}{meanwhile && " Your highlights are made meanwhile."}</p>
    </section>
  );
}
