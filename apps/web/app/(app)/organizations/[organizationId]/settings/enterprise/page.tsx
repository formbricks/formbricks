import { notFound, redirect } from "next/navigation";
import { EnterpriseLicenseStatus } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/enterprise/components/EnterpriseLicenseStatus";
import { LicensePlanCards } from "@/app/(app)/workspaces/[workspaceId]/settings/organization/enterprise/components/LicensePlanCards";
import { can } from "@/lib/authorization";
import { withAuthorizationSurface } from "@/lib/authorization/context";
import { IS_FORMBRICKS_CLOUD } from "@/lib/constants";
import { getTranslate } from "@/lingodotdev/server";
import { GRACE_PERIOD_MS, getEnterpriseLicense } from "@/modules/ee/license-check/lib/license";
import { getLicensePageView } from "@/modules/ee/license-check/lib/license-page-view";
import { getLiteLicenseRequestUrl } from "@/modules/ee/license-check/lib/lite-license";
import { ExperienceSuiteBand } from "@/modules/entitlements/components/experience-suite-band";
import { ModuleList } from "@/modules/entitlements/components/module-list";
import { getFeatureAccessMap } from "@/modules/entitlements/lib/feature-access";
import { getOrganizationAuth } from "@/modules/organization/lib/utils";
import { getSettingsLayoutData } from "@/modules/settings/lib/navigation-data";
import { getOrganizationBillingPath } from "@/modules/settings/lib/routes";
import { PageContentWrapper } from "@/modules/ui/components/page-content-wrapper";
import { PageHeader } from "@/modules/ui/components/page-header";

const Page = async (props: Readonly<{ params: Promise<{ organizationId: string }> }>) => {
  const params = await props.params;
  const t = await getTranslate();
  const { session, isBilling } = await getOrganizationAuth(params.organizationId);

  // Not routed through can(), deliberately: this line does not decide access. On Cloud the next
  // block refuses everyone anyway, so all it chooses is whether a billing-role user gets a 302 to
  // their billing home or a 404. Expressing it centrally would need a "billing role only"
  // capability, and inventing one would encode a role name as a permission.
  if (isBilling && IS_FORMBRICKS_CLOUD) {
    redirect(getOrganizationBillingPath(params.organizationId, IS_FORMBRICKS_CLOUD));
  }

  if (IS_FORMBRICKS_CLOUD) {
    return notFound();
  }

  // ENG-2409: was `isMember -> notFound()`.
  //
  // `organization.manage_billing` (owner + manager + billing) is exactly `!isMember` — the caller
  // has a membership by now, since getOrganizationAuth throws otherwise, so the four roles partition
  // cleanly. It is NOT `organization.manage`, which is the mapping this gate invites: on self-hosted
  // `getOrganizationBillingPath(orgId, false)` resolves to this very page, so this is where the
  // billing role gets redirected TO. Gating on owner + manager would 404 that role on its own
  // landing page, and billing-role-access.spec.ts would not catch it — it asserts on URL, and a 404
  // keeps the URL.
  const hasBillingAccess = await withAuthorizationSurface("page", () =>
    can({ type: "user", id: session.user.id }, "organization.manage_billing", {
      type: "organization",
      id: params.organizationId,
    })
  );

  if (!hasBillingAccess) {
    return notFound();
  }

  const [licenseState, layoutData, featureAccess, canManage] = await Promise.all([
    getEnterpriseLicense(),
    getSettingsLayoutData(session.user.id, params.organizationId),
    getFeatureAccessMap(params.organizationId),
    // The page's buttons are for owners and managers (`organization.manage`); the billing role reads
    // the page without them.
    withAuthorizationSurface("page", () =>
      can({ type: "user", id: session.user.id }, "organization.manage", {
        type: "organization",
        id: params.organizationId,
      })
    ),
  ]);
  const hasLicense = licenseState.status !== "no-license";
  const workspaceId = layoutData?.currentWorkspace?.id ?? "";
  const view = getLicensePageView({
    active: licenseState.active,
    plan: licenseState.plan,
    isContract: featureAccess.contract === "on",
  });

  return (
    <PageContentWrapper>
      <PageHeader pageTitle={t("common.enterprise_license")} />
      <div className="flex max-w-5xl flex-col gap-8">
        {hasLicense && (
          <EnterpriseLicenseStatus
            status={licenseState.status}
            lastChecked={licenseState.lastChecked}
            gracePeriodEnd={
              licenseState.status === "unreachable"
                ? new Date(licenseState.lastChecked.getTime() + GRACE_PERIOD_MS)
                : undefined
            }
            workspaceId={workspaceId}
          />
        )}
        {view.liteCard === "request" && (
          <div className="relative isolate overflow-hidden rounded-lg bg-slate-900 px-3 py-8 shadow-2xl sm:px-8 md:py-12 lg:px-12 lg:py-16">
            <svg
              viewBox="0 0 1024 1024"
              className="absolute top-1/2 left-1/2 -z-10 size-256 -translate-y-1/2 mask-[radial-gradient(closest-side,white,transparent)] sm:left-full sm:-ml-80 lg:left-1/2 lg:ml-0 lg:-translate-x-1/2 lg:translate-y-0"
              aria-hidden="true">
              <circle
                cx={512}
                cy={512}
                r={512}
                fill="url(#759c1415-0410-454c-8f7c-9a820de03641)"
                fillOpacity="0.7"
              />
              <defs>
                <radialGradient id="759c1415-0410-454c-8f7c-9a820de03641">
                  <stop stopColor="#00E6CA" />
                  <stop offset={0} stopColor="#00C4B8" />
                </radialGradient>
              </defs>
            </svg>
            <div className="mx-auto text-center lg:mx-0 lg:text-left">
              <h2 className="text-2xl font-bold text-white sm:text-3xl">
                {t("workspace.settings.enterprise.surveys_hero_title")}
              </h2>
              <p className="text-md mt-6 leading-8 text-slate-300">
                {t("workspace.settings.enterprise.surveys_hero_description")}
              </p>
            </div>
          </div>
        )}
        <LicensePlanCards
          liteCard={view.liteCard}
          proCard={view.proCard}
          liteLicenseRequestUrl={getLiteLicenseRequestUrl("enterprise_settings")}
          showButtons={canManage}
        />
        {view.experienceSuiteBand && <ExperienceSuiteBand showButton={canManage} />}
        {view.moduleList && (
          <ModuleList featureAccess={featureAccess} deployment="self-hosted" canRequestFeature={canManage} />
        )}
      </div>
    </PageContentWrapper>
  );
};

export default Page;
