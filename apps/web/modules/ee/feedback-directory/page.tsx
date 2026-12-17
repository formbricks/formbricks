import { notFound } from "next/navigation";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { getTranslate } from "@/lingodotdev/server";
import { FeedbackDirectoryView } from "@/modules/ee/feedback-directory/components/feedback-directory-view";
import { getIsFeedbackDirectoriesEnabled } from "@/modules/ee/license-check/lib/utils";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { redirectBillingRoleFromRestrictedOrgSettings } from "@/modules/settings/lib/redirect-billing-role";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

export const FeedbackDirectoriesPage = async (props: {
  readonly params: Promise<{ organizationId: string }>;
}) => {
  const params = await props.params;
  const t = await getTranslate();

  await redirectBillingRoleFromRestrictedOrgSettings(params.organizationId);

  const { currentUserMembership, organization, session } = await getOrganizationAuth(params.organizationId);

  // ENG-2409: was a second `getAccessFlags(currentUserMembership.role)` on a role this page had
  // already been handed, then `!isOwner && !isManager`. `organization.manage` is the same set.
  // `membershipRole` below still comes from the row — that is a rendering prop, retained by design.
  //
  // Run alongside the license lookup rather than before it: the two are independent (one asks about
  // the caller's role, the other about the organization's plan), and the flag test this replaced was
  // synchronous, so awaiting them in series would have made every load of this page pay for both
  // round trips end to end. The *branches* below keep their original order — an organization
  // without the feature gets not found rather than a no-access message.
  const [canManageOrganization, isFeedbackDirectoriesAllowed] = await Promise.all([
    withAuthorizationSurface("page", () =>
      can({ type: "user", id: session.user.id }, "organization.manage", {
        type: "organization",
        id: organization.id,
      })
    ),
    getIsFeedbackDirectoriesEnabled(organization.id),
  ]);

  const pageTitle = t("workspace.settings.feedback_directories.title");

  // Feedback directories are never for sale online: without them the page is not found (ADR 0105).
  if (!isFeedbackDirectoriesAllowed) notFound();

  if (!canManageOrganization) {
    return (
      <PageContentWrapper>
        <PageHeader pageTitle={pageTitle} />
        <p className="text-sm text-slate-500">{t("workspace.settings.feedback_directories.no_access")}</p>
      </PageContentWrapper>
    );
  }

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={pageTitle} />
      <FeedbackDirectoryView organizationId={organization.id} membershipRole={currentUserMembership.role} />
    </PageContentWrapper>
  );
};
