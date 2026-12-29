import type { CSSProperties } from "react";
import { luminance } from "@/lib/reel/reel";

/** A kit colour as a fill. A black kit gets a thin edge, or it would vanish on the dark page. */
export const kitFill = (hex: string): CSSProperties => ({
  backgroundColor: hex,
  boxShadow: luminance(hex) > 0.03 ? undefined : "inset 0 0 0 1px rgba(255,255,255,.55)",
});

export const Stripe = ({ colour, className }: { colour: string; className: string }) => (
  <span aria-hidden className={`${className} shrink-0`} style={kitFill(colour)} />
);
