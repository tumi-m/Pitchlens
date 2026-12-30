import type { Metadata } from "next";
import { Navbar } from "@/components/ui/Navbar";
import { ReelMaker } from "@/components/reel/ReelMaker";
import { aiWatches } from "@/lib/server/guard";

export const metadata: Metadata = {
  title: "New match",
  description: "Score, stats and highlights from your match video. The video stays on your device.",
};

export default function ReelPage() {
  return (
    <>
      <Navbar />
      <main className="min-h-screen pt-20 pb-16 px-4">
        <ReelMaker ai={aiWatches()} />
      </main>
    </>
  );
}
