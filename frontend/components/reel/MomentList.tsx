"use client";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { clockTime } from "@/lib/review/vision";
import { KINDS, hasSide, kindLabel, minuteOf, type Moment, type MomentKind, type Side } from "@/lib/reel/reel";
import { Stripe } from "./Kit";

/** Every moment in match order. Tapping one plays it and lets a wrong team or kind be put right. */
export function MomentList({ moments, teams, colours, kickOff, onOpen, onChange, onRemove }: {
  moments: Moment[];
  teams: [string, string];
  colours: [string, string];
  kickOff: number;
  onOpen: (moment: Moment) => void;
  onChange: (id: string, patch: Partial<Moment>) => void;
  onRemove: (id: string) => void;
}) {
  const [open, setOpen] = useState("");
  const choice = (on: boolean) =>
    `${on ? "bg-white/15 text-white ring-2 ring-inset ring-white/70" : "bg-white/5 text-pitch-muted hover:bg-white/10"} flex items-center justify-center gap-2 min-h-11 min-w-0 px-2 rounded-lg text-sm font-medium`;
  return (
    <ul className="divide-y divide-white/10" aria-label="Tagged moments">
      {moments.map((m) => {
        const name = `${kindLabel(m.kind)} at ${clockTime(m.t)}`;
        // A save is the goalkeeper's, a goal or chance the other side's.
        const crosses = (kind: MomentKind) => (m.kind === "save" && (kind === "goal" || kind === "chance")) || (kind === "save" && (m.kind === "goal" || m.kind === "chance"));
        const set = (kind: MomentKind, side: Side) => onChange(m.id, { kind, side });
        return (
          <li key={m.id} className="py-2 space-y-2">
            <div className="flex items-center gap-2">
              {hasSide(m) ? <Stripe colour={colours[m.side]} className="w-1 h-9 rounded-sm" /> : <span className="w-1 h-9 rounded-sm bg-white/20" />}
              <button
                className="min-h-11 text-left text-sm shrink-0 w-28"
                aria-expanded={open === m.id}
                onClick={() => {
                  setOpen(open === m.id ? "" : m.id);
                  if (open !== m.id) onOpen(m);
                }}
              >
                <span className="block font-medium">{kindLabel(m.kind)} <span className="text-pitch-green tabular-nums">{clockTime(m.t)}</span></span>
                <span className="block text-xs text-pitch-muted truncate">{minuteOf(m.t, kickOff)} {hasSide(m) ? teams[m.side] : ""}</span>
              </button>
              <input
                className="pitch-input flex-1 min-w-0 py-2 px-3"
                aria-label={`Player for ${name}`}
                placeholder="Player"
                value={m.player}
                maxLength={40}
                onChange={(e) => onChange(m.id, { player: e.target.value })}
              />
              <button className="pitch-button-ghost min-h-11 min-w-11 px-0" aria-label={`Remove ${name}`} onClick={() => onRemove(m.id)}>
                <Trash2 size={16} />
              </button>
            </div>
            {open === m.id && (
              <div role="group" aria-label={`Change ${name}`} className="grid grid-cols-4 gap-2 pb-1">
                {KINDS.map(({ kind, label }) => (
                  <button key={kind} aria-pressed={m.kind === kind} className={choice(m.kind === kind)} onClick={() => set(kind, crosses(kind) ? ((1 - m.side) as Side) : m.side)}>{label}</button>
                ))}
                {([0, 1] as const).map((s) => (
                  <button
                    key={s}
                    aria-pressed={hasSide(m) && m.side === s}
                    className={`${choice(hasSide(m) && m.side === s)} col-span-2`}
                    onClick={() => set(hasSide(m) ? m.kind : "goal", s)}
                  >
                    <Stripe colour={colours[s]} className="w-1 h-5 rounded-sm" /> <span className="truncate">{teams[s]}</span>
                  </button>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
