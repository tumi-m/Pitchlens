"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { visionJson } from "@/lib/review/vision";

type Summary = { balance: number; configured: boolean; priceCents: number | null };

/** What this report costs, said before a long upload rather than after it. */
export function CreditNote() {
  const [summary, setSummary] = useState<Summary | null>(null);
  useEffect(() => {
    const read = () => void visionJson<Summary>("billing/summary").then(setSummary).catch(() => {});
    read();
    // Back from buying a credit in another tab.
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, []);
  if (!summary) return null;
  if (summary.balance > 0)
    return (
      <p className="text-sm" data-testid="credit-note">
        This report uses 1 of your {summary.balance} match {summary.balance === 1 ? "credit" : "credits"}. It comes back if the analysis fails.
      </p>
    );
  const price = summary.priceCents
    ? new Intl.NumberFormat("en-ZA", { style: "currency", currency: "ZAR" }).format(summary.priceCents / 100)
    : null;
  return (
    <div className="rounded-xl border border-pitch-green/40 p-4 text-sm space-y-3" data-testid="credit-note">
      <p>A full-match report costs one match credit{price ? ` (${price})` : ""}. The 20-second test and match highlights are free.</p>
      <div className="flex flex-wrap gap-2">
        <Link href="/billing" className="pitch-button-primary min-h-11">{summary.configured ? "Buy a credit" : "Match credits"}</Link>
        <Link href="/reel" className="pitch-button-secondary min-h-11">Make free highlights</Link>
      </div>
    </div>
  );
}
