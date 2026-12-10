import { AuthenticationError } from "@formbricks/types/errors";
import { AccountSecurity } from "@/app/(app)/workspaces/[workspaceId]/settings/account/profile/components/AccountSecurity";
import { DeleteAccount } from "@/app/(app)/workspaces/[workspaceId]/settings/account/profile/components/DeleteAccount";
import { EditProfileDetailsForm } from "@/app/(app)/workspaces/[workspaceId]/settings/account/profile/components/EditProfileDetailsForm";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import { EMAIL_VERIFICATION_DISABLED, IS_FORMBRICKS_CLOUD, PASSWORD_RESET_DISABLED } from "@/lib/constants";
import { getOrganizationsWhereUserIsSingleOwner } from "@/lib/organization/service";
import { getUser } from "@/lib/user/service";
import { getTwoFactorAccount, hasPendingTwoFactorSetup } from "@/lib/user/two-factor-account";
import { getTranslate } from "@/lingodotdev/server";
import { requiresPasswordConfirmationForAccountDeletion } from "@/modules/account/lib/account-deletion-auth";
import { ApiQueryClientProvider } from "@/modules/api/components/api-query-client-provider";
import { getSession } from "@/modules/auth/lib/session";
import { getIsMultiOrgEnabled, getIsTwoFactorAuthEnabled } from "@/modules/ee/license-check/lib/utils";
import { getSettingsLayoutData } from "@/modules/settings/lib/navigation-data";
import { IdBadge } from "@/modules/ui/components/id-badge";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";
import { UpsellInline } from "@/modules/upsell/components/upsell-inline";

const Page = async () => {
  const isTwoFactorAuthEnabled = await getIsTwoFactorAuthEnabled();
  const isMultiOrgEnabled = await getIsMultiOrgEnabled();
  const t = await getTranslate();
  const session = await getSession();
  if (!session?.user) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  const organizationsWithSingleOwner = await getOrganizationsWhereUserIsSingleOwner(session.user.id);
  // Tells the 2FA switch this is a new server read (see `useTwoFactorStatus`): each render stamps its own.
  const twoFactorStatusReadAt = Date.now();
  const [user, twoFactorAccount] = await Promise.all([
    getUser(session.user.id),
    getTwoFactorAccount(session.user.id),
  ]);
  if (!user || !twoFactorAccount) {
    throw new AuthenticationError(t("common.not_authenticated"));
  }

  // The two-factor upsell is made for the user's active organization (its plan page and role).
  const layoutData = await getSettingsLayoutData(session.user.id);

  // The 2FA values all come from `getTwoFactorAccount`, never mixed with `getUser`'s: a change committed
  // between two independent reads could show 2FA off with no setup pending while it is on.
  const canUseTwoFactorAuth = isTwoFactorAuthEnabled || twoFactorAccount.twoFactorEnabled;

  let securityContent: React.ReactNode;
  if (canUseTwoFactorAuth) {
    securityContent = (
      <ApiQueryClientProvider>
        <AccountSecurity
          email={user.email}
          twoFactorEnabled={twoFactorAccount.twoFactorEnabled}
          hasPendingTwoFactorSetup={hasPendingTwoFactorSetup(twoFactorAccount)}
          twoFactorStatusReadAt={twoFactorStatusReadAt}
        />
      </ApiQueryClientProvider>
    );
  } else if (layoutData?.featureAccess["two-factor"] === "upsell") {
    // Self-hosted: "Get a Pro license" leads to the License page, which also explains the free Lite license.
    securityContent = (
      <UpsellInline
        feature="two-factor"
        organizationId={layoutData.organization.id}
        isFormbricksCloud={IS_FORMBRICKS_CLOUD}
        isOwnerOrManager={layoutData.isOwnerOrManager}
        title={t("workspace.settings.enterprise.two_factor_authentication")}
        description={t("workspace.settings.profile.two_factor_authentication_description")}
      />
    );
  }

  const isPasswordResetEnabled = !PASSWORD_RESET_DISABLED && user.identityProvider === "email";
  const requiresPasswordConfirmation = requiresPasswordConfirmationForAccountDeletion(user);

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.profile")} />
      <div>
        <SettingsCard
          title={t("workspace.settings.profile.personal_information")}
          description={t("workspace.settings.profile.update_personal_info")}>
          <EditProfileDetailsForm
            user={user}
            emailVerificationDisabled={EMAIL_VERIFICATION_DISABLED}
            isPasswordResetEnabled={isPasswordResetEnabled}
          />
        </SettingsCard>
        {/* 2FA protects password sign-in, so an account without a password has nothing to set here.
            Without 2FA and with no upsell (two-factor hidden) there is no card either. */}
        {twoFactorAccount.hasPassword && securityContent && (
          <SettingsCard
            title={t("common.security")}
            description={t("workspace.settings.profile.security_description")}>
            {securityContent}
          </SettingsCard>
        )}

        <SettingsCard
          title={t("workspace.settings.profile.delete_account")}
          description={t("workspace.settings.profile.confirm_delete_account")}>
          <DeleteAccount
            session={session}
            IS_FORMBRICKS_CLOUD={IS_FORMBRICKS_CLOUD}
            user={user}
            organizationsWithSingleOwner={organizationsWithSingleOwner}
            isMultiOrgEnabled={isMultiOrgEnabled}
            requiresPasswordConfirmation={requiresPasswordConfirmation}
          />
        </SettingsCard>
        <IdBadge id={user.id} label={t("common.profile_id")} variant="column" />
      </div>
    </PageContentWrapper>
  );
};

export default Page;
