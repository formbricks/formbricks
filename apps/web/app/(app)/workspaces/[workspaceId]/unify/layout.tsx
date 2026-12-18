import type { ReactNode } from "react";
import { notFoundWhenFeatureHidden } from "@/modules/entitlements/lib/hidden-feature";

/** Feedback Data answers not found when the organization has it Hidden (ADR 0105). */
const UnifyLayout = async ({
  params,
  children,
}: Readonly<{ params: Promise<{ workspaceId: string }>; children: ReactNode }>) => {
  const { workspaceId } = await params;
  await notFoundWhenFeatureHidden(workspaceId, "feedback-directories");

  return children;
};

export default UnifyLayout;
