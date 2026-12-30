import { StatBars } from "./MatchStats";
import { Stripe } from "./Kit";

const COLOURS: [string, string] = ["#facc15", "#3b82f6"];
const TEAMS = [
  { name: "Yellow", goals: 3, when: "12′, 31′, 38′" },
  { name: "Blue", goals: 2, when: "19′, 26′" },
];

/** What comes back after a match, with made-up numbers and marked as such. */
export function ExampleResult() {
  return (
    <figure className="rounded-3xl border border-white/10 bg-white/[.03] p-5 sm:p-7 space-y-6">
      <figcaption className="text-sm text-pitch-muted">Example of what you get</figcaption>
      <div className="space-y-4">
        {TEAMS.map(({ name, goals, when }, i) => (
          <div key={name} className="flex items-center gap-4">
            <Stripe colour={COLOURS[i]} className="w-2 h-12 rounded-sm" />
            <div className="min-w-0 flex-1">
              <p className="text-xl font-bold">{name}</p>
              <p className="text-sm text-pitch-muted tabular-nums">Goals {when}</p>
            </div>
            <span className="text-5xl font-bold tabular-nums">{goals}</span>
          </div>
        ))}
      </div>
      <StatBars
        colours={COLOURS}
        rows={[
          { label: "Possession", values: [54, 46], percent: true },
          { label: "Shots", values: [9, 7] },
          { label: "Saves", values: [3, 4] },
          { label: "Corners", values: [4, 2] },
        ]}
      />
    </figure>
  );
}
