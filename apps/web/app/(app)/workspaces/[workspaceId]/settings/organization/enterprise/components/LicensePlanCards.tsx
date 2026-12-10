"use client";

import { ArrowUpRightIcon, CheckIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TLicensePageView } from "@/modules/ee/license-check/lib/license-page-view";
import { PlanCardShell } from "@/modules/entitlements/components/plan-card";
import { PRO_LICENSE_CHECKOUT_URL, PRO_LICENSE_PORTAL_URL } from "@/modules/entitlements/lib/go-links";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { LiteBadge, ProBadge } from "@/modules/upsell/components/upsell-parts";

interface LicensePlanCardsProps {
  readonly liteCard: TLicensePageView["liteCard"];
  readonly proCard: TLicensePageView["proCard"];
  /** From `getLiteLicenseRequestUrl`, which only the server can build. */
  readonly liteLicenseRequestUrl: string;
  /** Owners and managers see the buttons; everyone else reads the cards without them. */
  readonly showButtons: boolean;
}

const BenefitList = ({ heading, benefits }: Readonly<{ heading: string; benefits: string[] }>) => (
  <>
    <p className="mt-4 text-sm font-semibold text-slate-700">{heading}</p>
    <ul className="mt-3 grow space-y-3">
      {benefits.map((benefit) => (
        <li key={benefit} className="flex items-start gap-2">
          <CheckIcon className="mt-0.5 size-4 shrink-0 text-teal-700" aria-hidden="true" />
          <span className="text-sm text-slate-700">{benefit}</span>
        </li>
      ))}
    </ul>
  </>
);

const PlanCard = ({
  badge,
  title,
  isCurrent,
  children,
}: Readonly<{
  badge: ReactNode;
  title: string;
  isCurrent: boolean;
  children: ReactNode;
}>) => {
  const { t } = useTranslation();

  return (
    <PlanCardShell className="flex flex-col">
      <div className="flex items-start justify-between gap-3">
        {badge}
        {isCurrent && (
          <Badge type="success" size="normal" text={t("workspace.settings.enterprise.your_license")} />
        )}
      </div>
      <h3 className="mt-3 text-xl font-semibold text-slate-900">{title}</h3>
      {children}
    </PlanCardShell>
  );
};

/**
 * The self-serve licenses on the License page: the free Lite license first, the Pro license beside it.
 * The app shows no price; "Buy Pro license" and "Add a workspace" link out through `/go` redirects.
 */
export const LicensePlanCards = ({
  liteCard,
  proCard,
  liteLicenseRequestUrl,
  showButtons,
}: LicensePlanCardsProps) => {
  const { t } = useTranslation();

  if (!liteCard && !proCard) return null;

  const everythingInCommunity = t("workspace.settings.enterprise.everything_in_community_plus");

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {liteCard && (
        <PlanCard
          badge={<LiteBadge />}
          title={t("workspace.settings.enterprise.lite_license_title")}
          isCurrent={liteCard === "current"}>
          <p className="mt-2 text-sm text-slate-500">
            {t("workspace.settings.enterprise.lite_license_description")}
          </p>
          <BenefitList
            heading={everythingInCommunity}
            benefits={[
              t("workspace.settings.enterprise.two_factor_authentication"),
              t("workspace.settings.enterprise.spam_protection"),
              t("workspace.settings.enterprise.uploads_1gb"),
              t("workspace.settings.enterprise.a_second_workspace"),
              t("workspace.settings.enterprise.unlimited_responses_and_seats"),
            ]}
          />
          {liteCard === "request" && (
            <>
              <p className="mt-6 text-sm text-slate-500">
                {t("workspace.settings.enterprise.lite_license_footnote")}
              </p>
              {showButtons && (
                <Button asChild className="mt-3 w-fit">
                  <Link
                    href={liteLicenseRequestUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    referrerPolicy="no-referrer">
                    {t("workspace.settings.enterprise.request_lite_license")}
                  </Link>
                </Button>
              )}
            </>
          )}
        </PlanCard>
      )}
      {proCard && (
        <PlanCard
          badge={<ProBadge />}
          title={t("workspace.settings.enterprise.pro_license_title")}
          isCurrent={proCard === "add-workspace"}>
          <p className="mt-2 text-sm text-slate-500">
            {t("workspace.settings.enterprise.pro_license_description")}
          </p>
          <BenefitList
            heading={everythingInCommunity}
            benefits={[
              t("workspace.settings.enterprise.contacts_segments_and_identification"),
              t("workspace.settings.enterprise.hide_formbricks_branding"),
              t("workspace.settings.enterprise.ai_translations"),
              t("workspace.settings.enterprise.oidc_sso"),
              t("workspace.settings.enterprise.two_factor_spam_protection_and_uploads"),
            ]}
          />
          <p className="mt-6 text-sm text-slate-500">
            {proCard === "buy"
              ? t("workspace.settings.enterprise.pro_license_footnote")
              : t("workspace.settings.enterprise.add_a_workspace_description")}
          </p>
          {showButtons && (
            <Button asChild variant="outline" className="mt-3 w-fit bg-white">
              <Link
                href={proCard === "buy" ? PRO_LICENSE_CHECKOUT_URL : PRO_LICENSE_PORTAL_URL}
                target="_blank"
                rel="noopener noreferrer">
                {proCard === "buy"
                  ? t("workspace.settings.enterprise.buy_pro_license")
                  : t("workspace.settings.enterprise.add_a_workspace")}
                <ArrowUpRightIcon aria-hidden="true" />
              </Link>
            </Button>
          )}
        </PlanCard>
      )}
    </div>
  );
};
