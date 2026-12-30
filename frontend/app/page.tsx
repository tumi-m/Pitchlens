import Link from "next/link";
import { Navbar } from "@/components/ui/Navbar";
import { ReelMaker } from "@/components/reel/ReelMaker";
import { aiWatches } from "@/lib/server/guard";

export default function HomePage() {
  const ai = aiWatches();
  const steps = [
    ["Choose your video", "Any match video on your phone or laptop, however long. It stays on your device, so a 3 GB recording is never uploaded."],
    ai
      ? ["Let AI watch it", "It finds the goals, shots, saves and corners, makes the highlights, and asks you only when it is not sure."]
      : ["Check the moments", "The loud moments are found for you. Say which were goals, and the score keeps itself."],
    ["Share it", "One video with the score on screen, sized for WhatsApp and Instagram."],
  ];
  return (
    <>
      <Navbar />
      <main className="min-h-screen pt-20 pb-16 px-4">
        <ReelMaker ai={ai}>
          <ol className="grid md:grid-cols-3 gap-8 mt-20 border-t border-white/10 pt-10">
            {steps.map(([title, text], i) => (
              <li key={title}>
                <p className="text-3xl font-bold text-pitch-green tabular-nums mb-3">{i + 1}</p>
                <h2 className="text-lg font-semibold mb-2">{title}</h2>
                <p className="text-pitch-muted text-sm leading-relaxed">{text}</p>
              </li>
            ))}
          </ol>
          <footer className="mt-20 flex flex-wrap justify-between gap-x-6 gap-y-2 text-sm text-pitch-muted border-t border-white/10 pt-6">
            <span>
              Pitchlens · <Link href="/privacy" className="underline hover:text-pitch-white">Privacy</Link>
            </span>
            {/* The page is made once per release, so this is when the site last changed. */}
            <span>Updated {new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}</span>
          </footer>
        </ReelMaker>
      </main>
    </>
  );
}
