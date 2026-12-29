"use client";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Check } from "lucide-react";
import { KIT_COLOURS, inkOn, type Side } from "@/lib/reel/reel";
import { kitFill } from "./Kit";

type Pair = [string, string];

/** Both teams as the finished video's last card shows them: kit, name, goals. */
export function Scoreboard({ teams, names, colours, score, ticks, onName, onColour }: {
  teams: Pair;
  names: Pair;
  colours: Pair;
  score: [number, number];
  /** Goals tagged since the video was opened, per side: a new one plays the score's reaction. */
  ticks: [number, number];
  onName: (side: Side, name: string) => void;
  onColour: (side: Side, hex: string) => void;
}) {
  const [open, setOpen] = useState<Side | null>(null);
  const swatches = useRef<(HTMLButtonElement | null)[]>([]);
  const close = (side: Side) => {
    setOpen(null);
    swatches.current[side]?.focus();
  };
  // Opened with the mouse, nothing in the row has the focus and the key goes to the page.
  useEffect(() => {
    if (open === null) return;
    const press = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(null); };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, [open]);

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[.03] divide-y divide-white/10">
      {([0, 1] as const).map((s) => (
        <div key={s} onKeyDown={(e) => { if (e.key === "Escape" && open === s) close(s); }}>
          <div className="flex items-center gap-1 p-2">
            <button
              ref={(el) => { swatches.current[s] = el; }}
              className="grid place-items-center size-11 shrink-0 rounded-xl hover:bg-white/5"
              aria-label={`Colour for ${names[s]}, now ${KIT_COLOURS.find((k) => k.hex === colours[s])?.name ?? "custom"}`}
              aria-expanded={open === s}
              onClick={() => setOpen(open === s ? null : s)}
            >
              <span className="size-7 rounded-full" style={kitFill(colours[s])} />
            </button>
            <input
              className="flex-1 min-w-0 min-h-11 rounded-lg bg-pitch-black/60 px-3 text-lg font-semibold border border-white/10 hover:border-white/25 focus:outline-none focus:ring-2 focus:ring-pitch-green"
              aria-label={`Team ${s + 1}`}
              placeholder={`Team ${s + 1}`}
              value={teams[s]}
              maxLength={40}
              onChange={(e) => onName(s, e.target.value)}
            />
            <span
              key={ticks[s]}
              data-testid="reel-score"
              className={`${ticks[s] ? "score-tick" : ""} grid place-items-center min-w-11 h-11 px-2 rounded-lg text-3xl font-bold tabular-nums`}
              style={{ "--kit": colours[s], "--ink": inkOn(colours[s]) } as CSSProperties}
            >
              {score[s]}
            </span>
          </div>
          {open === s && (
            <div role="group" aria-label={`Colours for ${names[s]}`} className="grid grid-cols-4 min-[390px]:grid-cols-8 pb-2">
              {KIT_COLOURS.map(({ name, hex }) => (
                <button
                  key={hex}
                  aria-label={name}
                  aria-pressed={colours[s] === hex}
                  className="grid place-items-center h-11 rounded-xl hover:bg-white/5"
                  onClick={() => { onColour(s, hex); close(s); }}
                >
                  <span className="grid place-items-center size-7 rounded-full" style={kitFill(hex)}>
                    {colours[s] === hex && <Check size={16} strokeWidth={3} color={inkOn(hex)} />}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
