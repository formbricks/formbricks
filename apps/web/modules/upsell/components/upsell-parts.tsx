"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { capturePostHogClientEvent, capturePostHogClientEventWhenReady } from "@/lib/posthog/client";
import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { Button } from "@/modules/ui/components/button";
import type { TUpsellAction } from "../lib/upsell";

/** The "Formbricks Pro" label: outlined, never button-like. */
export const FormbricksProLabel = () => {
  const { t } = useTranslation();
  return (
    <span className="inline-flex w-fit items-center rounded-full border border-slate-300 px-2.5 py-0.5 text-xs font-medium text-slate-700">
      {t("common.formbricks_pro")}
    </span>
  );
};

/**
 * Reports the impression behind `upgrade_cta_clicked`, so the upsell funnel has a denominator. Deferred
 * until PostHog is ready: the layout that initialises the SDK runs its effect after this one.
 */
export const useUpsellViewed = (feature: TFeature) => {
  useEffect(() => capturePostHogClientEventWhenReady("upgrade_prompt_viewed", { feature }), [feature]);
};

/** The one button to the plan page, or for a member who cannot buy, one line asking an owner or manager. */
export const UpsellAction = ({
  action,
  feature,
  size = "default",
  className,
}: {
  readonly action: TUpsellAction;
  readonly feature: TFeature;
  readonly size?: "default" | "sm";
  readonly className?: string;
}) => {
  const { t } = useTranslation();

  if (action.type === "ask-owner-or-manager") {
    return (
      <p className={cn("text-sm text-slate-500", className)}>
        {t("common.ask_an_owner_or_manager_to_upgrade")}
      </p>
    );
  }

  return (
    <Button asChild size={size} className={className}>
      <Link href={action.href} onClick={() => capturePostHogClientEvent("upgrade_cta_clicked", { feature })}>
        {action.type === "upgrade-to-pro" ? t("common.upgrade_to_pro") : t("common.get_a_pro_license")}
      </Link>
    </Button>
  );
};
