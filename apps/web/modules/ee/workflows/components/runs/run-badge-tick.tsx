import { CheckCheckIcon, CheckIcon, SkipForwardIcon } from "lucide-react";

/**
 * The mark in a run badge: a green check for a step that succeeded (or would have, in a Test run), two
 * for a completed run, and a skip icon for a Schedule firing that started no run (ADR 0084). Nothing
 * for any other result.
 */
export const RunBadgeTick = ({ tick }: Readonly<{ tick?: "single" | "double" | "skip" }>) => {
  if (tick === "double") return <CheckCheckIcon className="text-green-600" aria-hidden="true" />;
  if (tick === "single") return <CheckIcon className="text-green-600" aria-hidden="true" />;
  if (tick === "skip") return <SkipForwardIcon className="text-slate-500" aria-hidden="true" />;
  return null;
};
