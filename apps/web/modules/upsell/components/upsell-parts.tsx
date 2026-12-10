"use client";

import Link from "next/link";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { capturePostHogClientEvent, capturePostHogClientEventWhenReady } from "@/lib/posthog/client";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import type { TUpsellAction, TUpsellFeature } from "../lib/upsell";

/**
 * The badge that marks a feature of the Pro plan or license, wherever it shows: beside a setting's name,
 * on a gated page, in a limit dialog. Teal outline, never button-like.
 */
export const ProBadge = ({ className }: { readonly className?: string }) => {
  const { t } = useTranslation();
  return <Badge type="pro" size="normal" text={t("common.pro")} className={cn("w-fit", className)} />;
};

/** The badge of a feature the free Lite license unlocks on a self-hosted instance. */
export const LiteBadge = ({ className }: { readonly className?: string }) => {
  const { t } = useTranslation();
  return (
    <Badge
      type="outline"
      size="normal"
      text={t("common.free_with_lite")}
      className={cn("w-fit", className)}
    />
  );
};

/**
 * Reports the impression behind `upgrade_cta_clicked`, so the upsell funnel has a denominator. Deferred
 * until PostHog is ready: the layout that initialises the SDK runs its effect after this one.
 */
export const useUpsellViewed = (feature: TUpsellFeature) => {
  useEffect(() => capturePostHogClientEventWhenReady("upgrade_prompt_viewed", { feature }), [feature]);
};

/**
 * The one button to the plan page (or, at the workspace limit, to add a workspace), or for a member who
 * cannot buy, one line asking an owner or manager.
 */
export const UpsellAction = ({
  action,
  feature,
  size = "default",
  className,
}: {
  readonly action: TUpsellAction;
  readonly feature: TUpsellFeature;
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

  const label: Record<Exclude<TUpsellAction["type"], "ask-owner-or-manager">, string> = {
    "upgrade-to-pro": t("common.upgrade_to_pro"),
    "get-pro-license": t("common.get_a_pro_license"),
    "add-workspace": t("common.add_a_workspace"),
  };

  return (
    <Button asChild size={size} className={className}>
      <Link
        href={action.href}
        {...(action.type === "add-workspace" && action.isExternal
          ? { target: "_blank", rel: "noopener noreferrer" }
          : {})}
        onClick={() => capturePostHogClientEvent("upgrade_cta_clicked", { feature })}>
        {label[action.type]}
      </Link>
    </Button>
  );
};
