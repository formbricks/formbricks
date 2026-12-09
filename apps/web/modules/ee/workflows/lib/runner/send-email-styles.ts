import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { logger } from "@formbricks/logger";
import { type TWorkflowExecutableDefinition, isSendEmailStep } from "@formbricks/workflows";
import { resolveEmailStyle } from "@/modules/brand-kits/lib/resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "@/modules/brand-kits/lib/respondent-email-branding";
import { getSendEmailStepKits } from "../send-email-kits";

/**
 * The email style each Send email step of a run sends in, by step id (ADR 0096): the kit
 * `getSendEmailStepKits` picks, resolved with the organization's respondent-email branding setting. A step
 * that falls back to the Workspace default kit is logged, so an email is never blocked by a missing kit.
 * Reads nothing for a run without a Send email step.
 */
export const loadSendEmailStyles = async ({
  workflowId,
  workspaceId,
  organizationId,
  definition,
}: {
  workflowId: string;
  workspaceId: string;
  /** The workspace's organization; unknown only for a workspace deleted mid-run, whose emails then show the line. */
  organizationId: string | undefined;
  definition: TWorkflowExecutableDefinition;
}): Promise<Map<string, TResolvedEmailStyle>> => {
  const steps = definition.nodes.filter(isSendEmailStep);
  if (steps.length === 0) return new Map();

  const [kits, showFormbricksBranding] = await Promise.all([
    getSendEmailStepKits(
      workspaceId,
      steps.map((step) => step.config.brandKitId)
    ),
    organizationId ? getShowFormbricksBrandingInRespondentEmails(organizationId) : true,
  ]);

  const styles = new Map<string, TResolvedEmailStyle>();
  for (const [index, step] of steps.entries()) {
    const { kit, isFallback } = kits[index];
    if (isFallback) {
      logger.warn(
        { workflowId, workspaceId, stepId: step.id, brandKitId: step.config.brandKitId ?? null },
        "Send email step's brand kit is missing or unavailable; sending in the Workspace default kit"
      );
    }
    styles.set(step.id, resolveEmailStyle(kit, showFormbricksBranding));
  }
  return styles;
};
