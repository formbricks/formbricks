"use client";

import type { TResponseOutcome } from "@formbricks/types/responses";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";

/** The outcome as a status badge. Renders nothing while the response has none: complete is the unmarked state. */
export const OutcomeBadge = ({ outcome }: Readonly<{ outcome: TResponseOutcome | null | undefined }>) => {
  if (outcome !== "lowQuality") return null;
  return <StatusBadge kind="response" status="lowQuality" size="normal" />;
};
