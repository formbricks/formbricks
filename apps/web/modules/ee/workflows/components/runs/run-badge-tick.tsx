import { CheckCheckIcon, CheckIcon } from "lucide-react";

/**
 * The green check in a run badge: one for a step that succeeded (or would have, in a Test run), two
 * for a completed run. Nothing for any other result.
 */
export const RunBadgeTick = ({ tick }: Readonly<{ tick?: "single" | "double" }>) => {
  if (tick === "double") return <CheckCheckIcon className="text-green-600" aria-hidden="true" />;
  if (tick === "single") return <CheckIcon className="text-green-600" aria-hidden="true" />;
  return null;
};
