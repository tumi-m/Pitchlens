import type { Metadata } from "next";
import { Navbar } from "@/components/ui/Navbar";
import { ReelMaker } from "@/components/reel/ReelMaker";

export const metadata: Metadata = {
  title: "Match highlights",
  description: "Turn your match video into highlights to share. The video stays on your device.",
};

export default function ReelPage() {
  return (
    <>
      <Navbar />
      <main className="min-h-screen pt-20 pb-16 px-4">
        <ReelMaker />
      </main>
    </>
  );
}
