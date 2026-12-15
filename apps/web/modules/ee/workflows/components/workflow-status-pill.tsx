"use client";

import type { TWorkflowStatus } from "@formbricks/workflows";
import { StatusBadge } from "@/modules/ui/components/survey-status-indicator";

interface WorkflowStatusPillProps {
  status: TWorkflowStatus;
  size?: "tiny" | "normal";
}

/** The status badge workflows share with surveys, creatives and responses. */
export const WorkflowStatusPill = ({ status, size = "tiny" }: Readonly<WorkflowStatusPillProps>) => (
  <StatusBadge kind="workflow" status={status} size={size} />
);
