import Link from "next/link";
import { ArrowRight, Film, Flag, Share2 } from "lucide-react";
import { Navbar } from "@/components/ui/Navbar";
import { LivePitch } from "@/components/vision/LivePitch";
import { aiWatches } from "@/lib/server/guard";

export default function HomePage() {
  const ai = aiWatches();
  return (
    <>
      <Navbar />
      <main className="pt-32 pb-20 px-5">
        <div className="max-w-6xl mx-auto">
          <section className="grid lg:grid-cols-[1.2fr_1fr] gap-12 items-center py-12">
            <div>
              <p className="text-pitch-green text-xs uppercase tracking-[0.25em] font-semibold mb-6">
                For the game after the game
              </p>
              <h1 className="text-5xl sm:text-6xl font-bold tracking-tight leading-[1.08] mb-6">
                Your match,
                <br />
                <span className="text-pitch-green">ready for the group chat.</span>
              </h1>
              <p className="text-pitch-muted text-lg max-w-lg leading-relaxed mb-8">
                {ai
                  ? "Pick your match video. AI watches it and gives you the score, the stats and one short highlights video to share."
                  : "Pick your match video. Pitchlens finds the loud moments, you say which were goals, and you get one short highlights video with the score on screen. It is free and nothing is uploaded."}
              </p>
              <div className="flex flex-wrap gap-3">
                <Link href="/reel" className="pitch-button-primary py-3 px-6">
                  Make match highlights <ArrowRight size={18} />
                </Link>
                <Link
                  href="/upload"
                  className="pitch-button-secondary py-3 px-6"
                >
                  Get an AI report
                </Link>
              </div>
              <p className="text-sm text-pitch-muted mt-5">
                No account needed · Highlights are made on your own device
              </p>
            </div>
            <div className="rounded-3xl border border-pitch-indigo-soft/40 bg-pitch-indigo-deep/30 p-7">
              <div className="flex justify-between text-xs text-pitch-muted mb-6">
                <span>COMPUTER VISION</span>
                <span>LIVE TRACKING PREVIEW</span>
              </div>
              <LivePitch />
              <p className="font-semibold mt-6">
                The build-up matters as much as the finish.
              </p>
              <p className="text-sm text-pitch-muted mt-2">
                Inspect the detections behind each observation. See where the
                ball was visible and where the evidence is missing.
              </p>
            </div>
          </section>
          <section className="grid md:grid-cols-3 gap-8 mt-16 border-t border-pitch-indigo-soft/30 pt-10">
            {[
              {
                icon: Film,
                title: "Choose your video",
                text: "Any match video on your phone or laptop, however long. It stays on your device, so a 3 GB recording is never uploaded.",
              },
              {
                icon: Flag,
                title: ai ? "Let AI watch it" : "Check the moments",
                text: ai
                  ? "One tap. It finds the goals, shots, saves and corners, and asks you only when it is not sure of a goal."
                  : "The loud moments are found for you. Say which were goals, and add a scorer's name if you like. The score keeps itself.",
              },
              {
                icon: Share2,
                title: "Share it",
                text: "Get one video with the score and scorers on screen, sized for WhatsApp and Instagram.",
              },
            ].map(({ icon: Icon, title, text }) => (
              <div key={title}>
                <Icon className="text-pitch-green mb-5" size={24} />
                <h2 className="text-lg font-semibold mb-3">{title}</h2>
                <p className="text-pitch-muted text-sm leading-relaxed">
                  {text}
                </p>
              </div>
            ))}
          </section>
          <footer className="mt-20 text-sm text-pitch-muted border-t border-pitch-indigo-soft/30 pt-6">
            Pitchlens · Football review grounded in footage ·{" "}
            <Link href="/privacy" className="underline hover:text-pitch-white">
              Privacy
            </Link>
          </footer>
        </div>
      </main>
    </>
  );
}
