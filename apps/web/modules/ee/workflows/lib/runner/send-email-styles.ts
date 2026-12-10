import "server-only";
import { prisma } from "@formbricks/database";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { logger } from "@formbricks/logger";
import { type TWorkflowExecutableDefinition, isSendEmailStep } from "@formbricks/workflows";
import { resolveEmailStyle } from "@/modules/brand-kits/lib/resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "@/modules/brand-kits/lib/respondent-email-branding";
import { getSendEmailStepKits } from "../send-email-kits";

/**
 * What a Send email step sends in: the resolved email style, and the kit it came from by id and name, which
 * the step keeps in its output so run detail names the kit as it was at send time (ENG-7915). `brandKit` is
 * null only for a kit deleted between the two reads: the email still goes out in its style.
 */
export type TSendEmailStepStyle = {
  style: TResolvedEmailStyle;
  brandKit: { id: string; name: string } | null;
};

/** The names of the kits picked for a run's steps; the email sources `getSendEmailStepKits` reads carry none. */
const getBrandKitNames = async (brandKitIds: string[]): Promise<Map<string, string>> => {
  const rows = await prisma.brandKit.findMany({
    where: { id: { in: [...new Set(brandKitIds)] } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((row) => [row.id, row.name]));
};

/**
 * The email style each Send email step of a run sends in, by step id (ADR 0096): the kit
 * `getSendEmailStepKits` picks, resolved with the organization's respondent-email branding setting, with
 * that kit's id and name. A step that falls back to the Workspace default kit is logged, so an email is
 * never blocked by a missing kit. Reads nothing for a run without a Send email step.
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
}): Promise<Map<string, TSendEmailStepStyle>> => {
  const steps = definition.nodes.filter(isSendEmailStep);
  if (steps.length === 0) return new Map();

  const [kits, showFormbricksBranding] = await Promise.all([
    getSendEmailStepKits(
      workspaceId,
      steps.map((step) => step.config.brandKitId)
    ),
    organizationId ? getShowFormbricksBrandingInRespondentEmails(organizationId) : true,
  ]);
  // The kits were picked within the workspace above, so their ids need no further scoping here.
  const names = await getBrandKitNames(kits.map(({ kit }) => kit.id));

  const styles = new Map<string, TSendEmailStepStyle>();
  for (const [index, step] of steps.entries()) {
    const { kit, isFallback } = kits[index];
    if (isFallback) {
      logger.warn(
        { workflowId, workspaceId, stepId: step.id, brandKitId: step.config.brandKitId ?? null },
        "Send email step's brand kit is missing or unavailable; sending in the Workspace default kit"
      );
    }
    const name = names.get(kit.id);
    styles.set(step.id, {
      style: resolveEmailStyle(kit, showFormbricksBranding),
      brandKit: name === undefined ? null : { id: kit.id, name },
    });
  }
  return styles;
};
