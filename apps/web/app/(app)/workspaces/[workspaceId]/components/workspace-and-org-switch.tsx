"use client";

import type { TOrganizationRole } from "@formbricks/types/memberships";
import { OrganizationBreadcrumb } from "@/app/(app)/workspaces/[workspaceId]/components/organization-breadcrumb";
import { WorkspaceBreadcrumb } from "@/app/(app)/workspaces/[workspaceId]/components/workspace-breadcrumb";
import { Breadcrumb, BreadcrumbList } from "@/modules/ui/components/breadcrumb";
import type { TWorkspaceLimitOffer } from "@/modules/workspaces/lib/workspace-limit-action";

interface WorkspaceAndOrgSwitchProps {
  currentOrganizationId: string;
  currentOrganizationName?: string; // Optional: for pages without context
  currentWorkspaceId?: string;
  currentWorkspaceName?: string; // Optional: for pages without context
  isMultiOrgEnabled: boolean;
  organizationWorkspacesLimit: number;
  // What the workspace-limit modal offers: add a workspace, the upsell, or nothing for a contract.
  workspaceLimitOffer: TWorkspaceLimitOffer;
  isFormbricksCloud: boolean;
  isNoLicense: boolean;
  isOwnerOrManager: boolean;
  isAccessControlAllowed: boolean;
  isMembershipPending: boolean;
  // Workspace-agnostic routes (/organizations/[organizationId]/settings, /account/settings) opt out:
  // there is no current workspace on those pages, so the breadcrumb must not claim one. The
  // organization breadcrumb still receives the resolved workspace id for its own menu.
  showWorkspaceBreadcrumb?: boolean;
  /** The person's role in the current organization: it decides where picking an organization leads. */
  membershipRole?: TOrganizationRole;
}

export const WorkspaceAndOrgSwitch = ({
  currentOrganizationId,
  currentOrganizationName,
  currentWorkspaceId,
  currentWorkspaceName,
  isMultiOrgEnabled,
  organizationWorkspacesLimit,
  workspaceLimitOffer,
  isFormbricksCloud,
  isNoLicense,
  isOwnerOrManager,
  isAccessControlAllowed,
  isMembershipPending,
  showWorkspaceBreadcrumb = true,
  membershipRole,
}: Readonly<WorkspaceAndOrgSwitchProps>) => {
  // Keep this as the id itself rather than a boolean: rendering the workspace crumb narrows it to a
  // defined string, which a separate boolean flag would not do.
  const workspaceCrumbId = showWorkspaceBreadcrumb ? currentWorkspaceId : undefined;

  return (
    <Breadcrumb>
      <BreadcrumbList className="gap-0">
        <OrganizationBreadcrumb
          currentOrganizationId={currentOrganizationId}
          currentOrganizationName={currentOrganizationName}
          currentWorkspaceId={currentWorkspaceId}
          isMultiOrgEnabled={isMultiOrgEnabled}
          isLastCrumb={!workspaceCrumbId}
          membershipRole={membershipRole}
        />
        {workspaceCrumbId && (
          <WorkspaceBreadcrumb
            currentWorkspaceId={workspaceCrumbId}
            currentWorkspaceName={currentWorkspaceName}
            currentOrganizationId={currentOrganizationId}
            isOwnerOrManager={isOwnerOrManager}
            organizationWorkspacesLimit={organizationWorkspacesLimit}
            workspaceLimitOffer={workspaceLimitOffer}
            isFormbricksCloud={isFormbricksCloud}
            isNoLicense={isNoLicense}
            isAccessControlAllowed={isAccessControlAllowed}
            isEnvironmentBreadcrumbVisible={false}
            isMembershipPending={isMembershipPending}
            membershipRole={membershipRole}
          />
        )}
      </BreadcrumbList>
    </Breadcrumb>
  );
};
