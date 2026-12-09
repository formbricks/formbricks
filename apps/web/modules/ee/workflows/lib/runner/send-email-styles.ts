import "server-only";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { logger } from "@formbricks/logger";
import {
  type TWorkflowExecutableDefinition,
  type TWorkflowSendEmailActionNode,
  WORKFLOW_ACTIONS,
} from "@formbricks/workflows";
import {
  type TBrandKitEmailSource,
  getUsableBrandKitEmailSources,
  getWorkspaceDefaultBrandKitEmailSource,
} from "@/modules/brand-kits/lib/email-source";
import { resolveEmailStyle } from "@/modules/brand-kits/lib/resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "@/modules/brand-kits/lib/respondent-email-branding";

const isSendEmailStep = (
  node: TWorkflowExecutableDefinition["nodes"][number]
): node is TWorkflowSendEmailActionNode =>
  node.type === "action" && node.actionType === WORKFLOW_ACTIONS.SEND_EMAIL;

/**
 * The email style each Send email step of a run sends in, by step id (ADR 0096): its own brand kit, resolved
 * with the organization's respondent-email branding setting. A step whose kit is gone or no longer available
 * in the workspace, or that has none (saved by an earlier release), sends in the Workspace default kit, which
 * every workspace has, and is logged, so an email is never blocked by a missing kit. Reads nothing for a run
 * without a Send email step.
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

  const kitIds = [
    ...new Set(steps.flatMap((step) => (step.config.brandKitId ? [step.config.brandKitId] : []))),
  ];
  const [usableKits, showFormbricksBranding] = await Promise.all([
    getUsableBrandKitEmailSources(workspaceId, kitIds),
    organizationId ? getShowFormbricksBrandingInRespondentEmails(organizationId) : true,
  ]);

  let defaultKit: Promise<TBrandKitEmailSource> | undefined;
  const styles = new Map<string, TResolvedEmailStyle>();
  for (const step of steps) {
    const brandKitId = step.config.brandKitId;
    let kit = brandKitId ? usableKits.get(brandKitId) : undefined;
    if (!kit) {
      logger.warn(
        { workflowId, workspaceId, stepId: step.id, brandKitId: brandKitId ?? null },
        "Send email step's brand kit is missing or unavailable; sending in the Workspace default kit"
      );
      defaultKit ??= getWorkspaceDefaultBrandKitEmailSource(workspaceId);
      kit = await defaultKit;
    }
    styles.set(step.id, resolveEmailStyle(kit, showFormbricksBranding));
  }
  return styles;
};
