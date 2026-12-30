"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { finalScore, scoreKnown, watchedReels } from "@/lib/reel/reel";
import { statRows, unfinished } from "@/lib/reel/watched";
import { StatBars } from "./MatchStats";
import { Stripe } from "./Kit";

/** Matches the AI has watched on this device. Their numbers are kept; the video itself is not. */
export function WatchedMatches({ onCount }: { onCount: (n: number) => void }) {
  const [reels, setReels] = useState<ReturnType<typeof watchedReels>>([]);
  useEffect(() => {
    const found = watchedReels();
    setReels(found);
    onCount(found.length);
  }, [onCount]);
  if (!reels.length) return null;
  return (
    <section aria-label="Watched by AI" className="space-y-4">
      <h2 className="text-xl font-semibold">Watched by AI</h2>
      <ul className="grid md:grid-cols-2 gap-4 items-start">
        {reels.map(({ key, video, match }) => {
          const score = finalScore(match.moments);
          return (
            <li key={key}>
              <details className="rounded-2xl border border-white/10 bg-white/[.03]">
                <summary className="p-4 space-y-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  {([0, 1] as const).map((s) => (
                    <span key={s} className="flex items-center gap-3">
                      <Stripe colour={match.colours[s]} className="w-1.5 h-6 rounded-sm" />
                      <span className="flex-1 min-w-0 truncate font-semibold">{match.teams[s]}</span>
                      <span className="text-2xl font-bold tabular-nums">{score[s]}</span>
                    </span>
                  ))}
                  <span className="flex justify-between gap-4 text-sm text-pitch-muted">
                    <span className="truncate">{video}</span>
                    <span className="shrink-0 text-pitch-green">Stats</span>
                  </span>
                  {!scoreKnown({ moments: match.moments, partial: unfinished(match.watched, match.moments).partial }) && <span className="block text-sm text-amber-200">Not finished, so the score may change.</span>}
                </summary>
                <div className="p-4 pt-0 space-y-4">
                  <StatBars rows={statRows(match.watched!, match.moments)} colours={match.colours} />
                  <p className="text-sm text-pitch-muted">
                    Counted by AI, so expect some misses.{" "}
                    <Link href="/reel" className="text-pitch-green font-medium hover:underline">Choose this video again</Link> to correct
                    them or make the highlights.
                  </p>
                </div>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
