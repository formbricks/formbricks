import { redirect } from "next/navigation";
import { AuthenticationError } from "@formbricks/types/errors";
import { WorkspaceContextWrapper } from "@/app/(app)/workspaces/[workspaceId]/context/workspace-context";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { CreativesAccessProvider } from "@/modules/ee/creatives/components/creatives-access-provider";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { FeatureUpsellProvider } from "@/modules/upsell/components/feature-upsell-context";
import { getWorkspaceAuth, workspaceIdLayoutChecks } from "@/modules/workspaces/lib/utils";

const SurveyEditorWorkspaceLayout = async (props: {
  readonly params: Promise<{ workspaceId: string }>;
  readonly children: React.ReactNode;
}) => {
  const params = await props.params;

  const { children } = props;

  const { t, session, user } = await workspaceIdLayoutChecks(params.workspaceId);

  if (!session) {
    return redirect(`/auth/login`);
  }

  if (!user) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  // This route group sits outside (app)/workspaces/[workspaceId]/layout.tsx, so it has to mount the
  // workspace context itself. Without it useWorkspace() returns null and every link built from it
  // in the editor points at /workspaces/undefined/... (ENG-2601).
  // The workspace comes from getWorkspaceAuth, not the navigation check above: that check admits the
  // billing role, and getWorkspaceAuth redirects billing away before the workspace reaches the client.
  // Every page under this layout calls it too, so the request cache makes it free.
  const { workspace, organization, isOwner, isManager } = await getWorkspaceAuth(params.workspaceId);
  const [creativesAccess, featureAccess] = await Promise.all([
    // The survey editor's creative UI ("Opened by", the dialogs naming linked creatives) reads it.
    getCreativesAccess({ organizationId: organization.id, workspaceId: workspace.id }),
    // The upsells on these pages (the AI unavailable alert on Templates) read it.
    getFeatureAccessMap(organization.id),
  ]);

  return (
    <WorkspaceContextWrapper workspace={workspace} organization={organization}>
      <div className="flex h-screen flex-col">
        <div className="h-full overflow-y-auto bg-slate-50">
          {/* Nothing here is prefetched on the server, so queries keep refetching on mount (staleTime 0). */}
          <ApiQueryClientProvider staleTime={0}>
            <CreativesAccessProvider access={creativesAccess}>
              <FeatureUpsellProvider
                value={{
                  featureAccess,
                  organizationId: organization.id,
                  isFormbricksCloud: IS_FORMBRICKS_CLOUD,
                  isOwnerOrManager: isOwner || isManager,
                }}>
                {children}
              </FeatureUpsellProvider>
            </CreativesAccessProvider>
          </ApiQueryClientProvider>
        </div>
      </div>
    </WorkspaceContextWrapper>
  );
};

export default SurveyEditorWorkspaceLayout;
