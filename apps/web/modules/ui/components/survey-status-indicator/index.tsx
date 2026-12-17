"use client";

import { useTranslation } from "react-i18next";
import { Badge } from "@/modules/ui/components/badge";
import { type TStatusBadgeStatus, getStatusBadge } from "./lib/status-badge";

export { type TStatusBadge, type TStatusBadgeStatus, getStatusBadge } from "./lib/status-badge";
export { StatusActionButton, type StatusActionButtonItem } from "./status-action-button";

interface StatusBadgeProps {
  /** The feature's status, named as one of the shared statuses. */
  readonly status: TStatusBadgeStatus;
  /** `tiny` in a table row, `normal` beside a page title. */
  readonly size?: "tiny" | "normal";
  readonly className?: string;
}

/**
 * Where a survey, creative, workflow or response stands, as a Badge with the same word and colour on every
 * screen (`getStatusBadge`). Where the status can change, a button beside it names the change.
 */
export const StatusBadge = ({ status, size = "tiny", className }: StatusBadgeProps) => {
  const { t } = useTranslation();
  const badge = getStatusBadge(status, t);
  return <Badge text={badge.label} type={badge.type} size={size} className={className} />;
};
