"use client";
import { useEffect, useRef, useState } from "react";
import { ImageDown } from "lucide-react";
import { drawClosing, posterBlob } from "@/lib/reel/graphics";
import { posterFileName, reelSummary, type ReelMatch } from "@/lib/reel/reel";

/** The full-time card as a picture: a live preview, and a button that shares or saves it. */
export function Poster({ match, onError }: { match: ReelMatch; onError: (message: string) => void }) {
  const preview = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ctx = preview.current?.getContext("2d", { alpha: false });
    if (ctx) drawClosing(ctx, ctx.canvas.width, ctx.canvas.height, match);
  }, [match]);

  async function save() {
    setBusy(true);
    onError("");
    try {
      const file = new File([await posterBlob(match)], posterFileName(match.teams), { type: "image/png" });
      if (navigator.canShare?.({ files: [file] })) {
        try {
          return await navigator.share({ files: [file], text: reelSummary(match) });
        } catch (e) {
          if (e instanceof Error && e.name === "AbortError") return;
          // The share sheet did not open: save the picture instead.
        }
      }
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      console.error(e);
      onError("The poster could not be made in this browser.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      className="w-full flex items-center gap-4 rounded-2xl border border-white/10 bg-white/[.03] p-2 text-left transition-colors hover:bg-white/[.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pitch-green"
      disabled={busy}
      onClick={() => void save()}
    >
      <canvas ref={preview} width={240} height={300} aria-hidden className="w-20 shrink-0 rounded-lg ring-1 ring-white/10" />
      <span className="flex-1 min-w-0 font-medium">Save match poster</span>
      <ImageDown size={18} aria-hidden className="mr-3 shrink-0 text-pitch-muted" />
    </button>
  );
}
