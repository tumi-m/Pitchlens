"use client";
import { VisionJobs } from "@/components/vision/VisionJobs";
import { SavedMatches } from "@/components/reel/SavedMatches";
import { ImportReview } from "@/components/review/ImportReview";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import {
  Plus,
  Clock,
  CheckCircle2,
  AlertCircle,
  Loader2,
  BarChart3,
  Info,
  X,
} from "lucide-react";
import { Navbar } from "@/components/ui/Navbar";
import { useAuthContext } from "@/components/auth/AuthProvider";
import { useUserMatches } from "@/lib/hooks/useMatch";
import { LEGACY_PURGED_KEY } from "@/lib/firebase/firestore";
import { cn } from "@/lib/utils/cn";
import { format } from "date-fns";
import { AuthModal } from "@/components/auth/AuthModal";
import type { Match } from "@/lib/types";

export default function DashboardIndexPage() {
  const { user, loading: authLoading } = useAuthContext();
  const { matches, loading } = useUserMatches(user?.uid ?? "guest");
  // Vision analyses count as matches too: null until their list has been read.
  const [visionCount, setVisionCount] = useState<number | null>(null);
  const [savedCount, setSavedCount] = useState(0);

  if (authLoading) return <LoadingScreen />;

  return (
    <>
      <Navbar />
      <main className="min-h-screen pt-20 pb-16 px-4">
        <div className="max-w-6xl mx-auto space-y-8">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h1 className="text-3xl font-bold text-pitch-white">
                Your Matches
              </h1>
              <p className="text-pitch-muted mt-1">
                {savedCount > 0 && `${savedCount} with a score · `}
                {visionCount !== null && (visionCount > 0 || !savedCount) && `${visionCount} ${visionCount === 1 ? "analysis" : "analyses"} · `}
                {matches.length} manual review{matches.length !== 1 ? "s" : ""} · This device
              </p>
            </div>
            <div className="flex flex-wrap gap-3 items-start">
              <ImportReview userId={user?.uid ?? "guest"} />
              <Link href="/reel" className="pitch-button-primary gap-2">
                <Plus size={16} /> New Match
              </Link>
            </div>
          </div>

          <LegacyPurgedNotice />
          <SavedMatches onCount={setSavedCount} />
          <VisionJobs onCount={setVisionCount} />
          {loading ? (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="glass-card p-5 h-40 animate-pulse" />
              ))}
            </div>
          ) : matches.length === 0 ? (
            visionCount === 0 && !savedCount ? <EmptyState /> : null
          ) : (
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {matches.map((match, i) => (
                <motion.div
                  key={match.id}
                  initial={{ opacity: 0, y: 16 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.06 }}
                >
                  <MatchCard match={match} />
                </motion.div>
              ))}
            </div>
          )}
        </div>
      </main>
    </>
  );
}

function MatchCard({ match }: { match: Match }) {
  const statusConfig = {
    uploading: {
      icon: Clock,
      color: "text-yellow-400",
      bg: "bg-yellow-500/10",
      label: "Uploading",
    },
    processing: {
      icon: Loader2,
      color: "text-blue-400",
      bg: "bg-blue-500/10",
      label: "Processing",
    },
    completed: {
      icon: CheckCircle2,
      color: "text-green-400",
      bg: "bg-green-500/10",
      label: "Completed",
    },
    error: {
      icon: AlertCircle,
      color: "text-red-400",
      bg: "bg-red-500/10",
      label: "Error",
    },
  };
  const { icon: Icon, color, bg, label } = statusConfig[match.status];

  return (
    <Link
      href={`/dashboard/${match.id}`}
      className="block glass-card p-5 hover:border-pitch-indigo-glow/30 transition-all group"
    >
      <div className="flex items-start justify-between mb-4">
        <div
          className={cn(
            "w-8 h-8 rounded-lg flex items-center justify-center",
            bg,
          )}
        >
          <Icon
            size={16}
            className={cn(
              color,
              match.status === "processing" && "animate-spin",
            )}
          />
        </div>
        <span className={cn("text-xs font-medium", color)}>{label}</span>
      </div>

      <h3 className="font-semibold text-pitch-white group-hover:text-pitch-green transition-colors line-clamp-1">
        {match.title}
      </h3>

      {match.review && (
        <p className="text-sm text-pitch-muted mt-3">
          {Math.floor(match.review.duration / 60)}:
          {String(Math.floor(match.review.duration % 60)).padStart(2, "0")} ·{" "}
          {match.review.events.length} tagged moments
        </p>
      )}

      <div className="mt-3 flex items-center justify-between">
        <p className="text-pitch-muted text-xs">
          {match.createdAt?.toDate
            ? format(match.createdAt.toDate(), "dd MMM yyyy")
            : match.createdAt?.seconds
              ? format(new Date(match.createdAt.seconds * 1000), "dd MMM yyyy")
              : format(new Date(), "dd MMM yyyy")}
        </p>
        {match.status === "completed" && (
          <span className="text-pitch-green text-xs font-medium group-hover:underline">
            View Analysis →
          </span>
        )}
      </div>
    </Link>
  );
}

function readPurgedCount(): number {
  try {
    return Number(localStorage.getItem(LEGACY_PURGED_KEY)) || 0;
  } catch {
    return 0;
  }
}

/** One-time notice after legacy simulated-statistics records were purged. */
function LegacyPurgedNotice() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const read = () => setCount(readPurgedCount());
    read();
    window.addEventListener("pitchlens-legacy-purged", read);
    return () => window.removeEventListener("pitchlens-legacy-purged", read);
  }, []);
  if (count <= 0) return null;
  const dismiss = () => {
    try {
      localStorage.removeItem(LEGACY_PURGED_KEY);
    } catch {
      // Storage unavailable; hiding the notice for this view is enough.
    }
    setCount(0);
  };
  return (
    <div
      role="status"
      className="flex items-start gap-3 p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-200 text-sm"
    >
      <Info size={16} className="shrink-0 mt-0.5" />
      <p className="flex-1">
        Removed {count} {count === 1 ? "match" : "matches"} created by an older
        Pitchlens version that used simulated statistics.
      </p>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss notice"
        className="shrink-0 text-amber-200/70 hover:text-amber-100 transition-colors"
      >
        <X size={16} />
      </button>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="text-center py-20">
      <div className="w-20 h-20 bg-pitch-indigo-soft/10 rounded-2xl flex items-center justify-center mx-auto mb-6">
        <BarChart3 size={36} className="text-pitch-indigo-glow/40" />
      </div>
      <h2 className="text-pitch-white font-semibold text-xl mb-2">
        No matches yet
      </h2>
      <p className="text-pitch-muted mb-6">
        Choose a match video. Its score and stats are kept here, on this device.
      </p>
      <Link href="/reel" className="pitch-button-primary">
        Choose match video
      </Link>
    </div>
  );
}

function LoadingScreen() {
  return (
    <>
      <Navbar />
      <main className="min-h-screen pt-20 flex items-center justify-center">
        <Loader2 className="animate-spin text-pitch-indigo-glow" size={40} />
      </main>
    </>
  );
}
