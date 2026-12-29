import { KIT_COLOURS } from "@/lib/reel/reel";
import { Stripe } from "./Kit";

/** The one thing pictures cannot tell: which of the two kits belongs to the team someone named. */
export function KitQuestion({ team, kits, colours, onAnswer }: {
  team: string;
  kits: [string, string];
  colours: [string, string];
  onAnswer: (kit: 0 | 1) => void;
}) {
  return (
    <section aria-label="Which kit" className="rounded-xl bg-white/5 p-4 space-y-3">
      <h2 className="font-semibold">Which kit is {team}?</h2>
      <div className="grid grid-cols-2 gap-2">
        {([0, 1] as const).map((i) => (
          <button key={i} onClick={() => onAnswer(i)} className="flex items-center gap-3 min-h-14 min-w-0 p-3 rounded-xl text-left bg-white/10 hover:bg-white/15">
            <Stripe colour={colours[i]} className="w-1.5 h-9 rounded-sm" />
            <span className="min-w-0">
              <span className="block font-semibold">{KIT_COLOURS.find((k) => k.hex === colours[i])?.name}</span>
              <span className="block text-xs text-pitch-muted">{kits[i]}</span>
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}
