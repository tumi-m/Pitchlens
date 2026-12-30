import { statRows, type StatRow, type Watched } from "@/lib/reel/watched";
import { scoreKnown, type Moment } from "@/lib/reel/reel";
import { Stripe, kitFill } from "./Kit";

/** Both sides' numbers facing each other. */
export function StatBars({ rows, colours }: { rows: StatRow[]; colours: [string, string] }) {
  return (
    <dl className="space-y-3">
      {rows.map(({ label, values, percent }) => {
        const total = values[0] + values[1];
        return (
          <div key={label} className="grid grid-cols-[3rem_1fr_3rem] items-center gap-y-1 text-sm">
            <dd className="font-semibold tabular-nums">{values[0]}{percent && "%"}</dd>
            <dt className="text-center text-pitch-muted">{label}</dt>
            <dd className="font-semibold tabular-nums text-right">{values[1]}{percent && "%"}</dd>
            <div aria-hidden className="col-span-3 flex gap-1 h-1.5">
              {total > 0
                ? values.map((v, i) => v > 0 && <span key={i} className="rounded-full" style={{ ...kitFill(colours[i]), flexGrow: v }} />)
                : <span className="rounded-full bg-white/10 grow" />}
            </div>
          </div>
        );
      })}
    </dl>
  );
}

/** The numbers from the AI's watch-through. */
export function MatchStats({ watched, moments, teams, colours }: {
  watched: Watched;
  moments: Moment[];
  teams: [string, string];
  colours: [string, string];
}) {
  return (
    <section aria-label="Match stats" className="space-y-3">
      <div className="flex items-center justify-between gap-3 font-semibold">
        <span className="flex items-center gap-2 min-w-0"><Stripe colour={colours[0]} className="w-1.5 h-5 rounded-sm" /><span className="truncate">{teams[0]}</span></span>
        <span className="flex items-center gap-2 min-w-0"><span className="truncate">{teams[1]}</span><Stripe colour={colours[1]} className="w-1.5 h-5 rounded-sm" /></span>
      </div>
      <StatBars rows={statRows(watched, moments)} colours={colours} />
      <p className="text-xs text-pitch-muted">
        Counted by AI from pictures of the match, so expect some misses. Goals, shots and saves follow the list below: tap one to correct it.
        {!scoreKnown({ moments }) && " Some moments still need your answer."}
        {watched.seen < 1 && ` It could watch ${Math.floor(watched.seen * 100)}% of the video.`}
      </p>
    </section>
  );
}
