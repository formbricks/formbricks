import "server-only";
import type { TUserLocale } from "@formbricks/types/user";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { getTranslate } from "@/lingodotdev/server";
import {
  getUsableBrandKitEmailSources,
  getWorkspaceDefaultBrandKitEmailSource,
} from "@/modules/brand-kits/lib/email-source";
import { resolveEmailStyle } from "@/modules/brand-kits/lib/resolve-email-style";
import { getShowFormbricksBrandingInRespondentEmails } from "@/modules/brand-kits/lib/respondent-email-branding";
import { buildWorkflowEmailHtml } from "@/modules/email/lib/survey-response-email";
import { toWorkflowEmailPreviewContent } from "./email-preview-content";

// Line breaks and other control characters (C0, C1, the Unicode line and paragraph separators), stripped
// from the subject as a send strips them.
const CONTROL_CHARS_PATTERN = /[\p{Cc}\p{Zl}\p{Zp}]/gu;

/**
 * A Send email step's Preview (ENG-7915): its subject and body with placeholders for every Variable
 * (`toWorkflowEmailPreviewContent`), rendered on the server into the HTML a send produces, in the step's
 * kit. A kit not available in the workspace (or none picked yet) previews in the Workspace default kit, as
 * the step would send. Never reads a run, a response or a contact: the email holds sample content only.
 */
export const renderWorkflowEmailPreview = async ({
  workspaceId,
  brandKitId,
  subject,
  body,
  labels,
  locale,
}: {
  workspaceId: string;
  brandKitId: string | undefined;
  subject: string;
  body: string;
  /** The editor's names for the tokens in the subject and body, by token id. */
  labels: ReadonlyMap<string, string>;
  locale: TUserLocale;
}): Promise<{ subject: string; html: string }> => {
  const [usableKits, organizationId, t] = await Promise.all([
    getUsableBrandKitEmailSources(workspaceId, brandKitId ? [brandKitId] : []),
    getOrganizationIdFromWorkspaceId(workspaceId),
    getTranslate(locale),
  ]);
  const kit =
    (brandKitId ? usableKits.get(brandKitId) : undefined) ??
    (await getWorkspaceDefaultBrandKitEmailSource(workspaceId));
  const emailStyle = resolveEmailStyle(
    kit,
    await getShowFormbricksBrandingInRespondentEmails(organizationId)
  );

  const content = toWorkflowEmailPreviewContent({
    subject,
    body,
    labels,
    inviteLinkLabel: t("workspace.workflows.create_invite_output_link"),
  });
  return {
    subject: content.subject.replace(CONTROL_CHARS_PATTERN, ""),
    html: await buildWorkflowEmailHtml({ body: content.body, emailStyle, locale }),
  };
};
