import type { Metadata } from "next";
import { Navbar } from "@/components/ui/Navbar";
import { ReelMaker } from "@/components/reel/ReelMaker";

export const metadata: Metadata = {
  title: "Match highlights",
  description: "Tag the goals in your match video and get a highlights video to share. Nothing is uploaded.",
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
