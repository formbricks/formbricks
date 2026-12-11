"use client";

import Link from "next/link";
import { type ReactNode, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { capturePostHogClientEvent, capturePostHogClientEventWhenReady } from "@/lib/posthog/client";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { ProgressBar } from "@/modules/ui/components/progress-bar";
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
 * How much of a limit is used, said before the way out: "Workspaces · 1 of 1 used". At or past the limit
 * the bar is full; `tone="warning"` paints it amber for a limit that is close or reached but not blocking.
 */
export const UsageMeter = ({
  label,
  value,
  progress,
  tone = "default",
}: {
  readonly label: string;
  /** The count, already worded: "1 of 1 used", "812 of 1,000". */
  readonly value: string;
  /** 0 to 1. */
  readonly progress: number;
  readonly tone?: "default" | "warning";
}) => (
  <div className="flex flex-col gap-1.5">
    <div className="flex items-center justify-between gap-4 text-sm">
      <span className="text-slate-600">{label}</span>
      <span className="font-medium whitespace-nowrap text-slate-900">{value}</span>
    </div>
    <ProgressBar
      progress={progress}
      barColor={tone === "warning" ? "bg-amber-500" : "bg-slate-900"}
      height={2}
    />
  </div>
);

/**
 * A read-only field drawn like a real input, for pictures of a feature with sample data (UpsellCard's
 * `preview`, a locked editor card). It is not a control: the picture around it is `inert`.
 */
export const PreviewField = ({
  children,
  className,
}: {
  readonly children?: ReactNode;
  readonly className?: string;
}) => (
  <div
    className={cn(
      "flex h-9 items-center gap-2 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-700",
      className
    )}>
    {children}
  </div>
);

/** Wraps a picture of a feature: faded, and nothing in it can be reached, focused or clicked. */
export const PreviewPicture = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) => (
  <div inert className={cn("pointer-events-none opacity-60 select-none", className)}>
    {children}
  </div>
);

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
