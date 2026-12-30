"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { finalScore, savedReels, scoreKnown } from "@/lib/reel/reel";
import { statRows, unfinished } from "@/lib/reel/watched";
import { StatBars } from "./MatchStats";
import { Stripe } from "./Kit";

/** Scores and stats made on this device. The numbers are kept; the video itself is not. */
export function SavedMatches({ onCount }: { onCount: (n: number) => void }) {
  const [reels, setReels] = useState<ReturnType<typeof savedReels>>([]);
  useEffect(() => {
    const found = savedReels();
    setReels(found);
    onCount(found.length);
  }, [onCount]);
  if (!reels.length) return null;
  return (
    <section aria-label="Scores and stats" className="space-y-4">
      <h2 className="text-xl font-semibold">Scores and stats</h2>
      <ul className="grid md:grid-cols-2 gap-4 items-start">
        {reels.map(({ key, video, match: { teams, colours, moments, watched } }) => {
          const score = finalScore(moments);
          return (
            <li key={key}>
              <details className="rounded-2xl border border-white/10 bg-white/[.03]">
                <summary className="p-4 space-y-2 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  {([0, 1] as const).map((s) => (
                    <span key={s} className="flex items-center gap-3">
                      <Stripe colour={colours[s]} className="w-1.5 h-6 rounded-sm" />
                      <span className="flex-1 min-w-0 truncate font-semibold">{teams[s]}</span>
                      <span className="text-2xl font-bold tabular-nums">{score[s]}</span>
                    </span>
                  ))}
                  <span className="flex justify-between gap-4 text-sm text-pitch-muted">
                    <span className="truncate">{video}</span>
                    <span className="shrink-0 text-pitch-green">{watched ? "Stats" : "Open"}</span>
                  </span>
                  {!scoreKnown({ moments, partial: unfinished(watched, moments).partial }) && <span className="block text-sm text-amber-200">Not finished, so the score may change.</span>}
                </summary>
                <div className="p-4 pt-0 space-y-4">
                  {watched && <StatBars rows={statRows(watched, moments)} colours={colours} />}
                  <p className="text-sm text-pitch-muted">
                    {watched && "Counted by AI, so expect some misses. "}
                    <Link href="/reel" className="text-pitch-green font-medium hover:underline">Choose this video again</Link> to correct
                    something or make the highlights.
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
