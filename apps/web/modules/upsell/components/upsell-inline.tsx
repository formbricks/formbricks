"use client";

import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { getUpsellAction } from "../lib/upsell";
import { FormbricksProLabel, UpsellAction, useUpsellViewed } from "./upsell-parts";

export interface UpsellInlineProps {
  /** The setting's feature; its access must be "upsell". Sent with the upgrade events. */
  readonly feature: TFeature;
  readonly organizationId: string;
  readonly isFormbricksCloud: boolean;
  /** Only an Owner or Manager can buy: everyone else sees the row without the button. */
  readonly isOwnerOrManager: boolean;
  /** One line on what the setting does. */
  readonly description: string;
}

/**
 * The upsell (GLOSSARY "Upsell") for a setting whose access is "upsell", in place of its control: one
 * row with the "Formbricks Pro" label, one line and the button on the right, which wraps under the text
 * on narrow cards. No steps, no animation, no price. Never shown for "on" or "hidden".
 */
export const UpsellInline = ({
  feature,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  description,
}: UpsellInlineProps) => {
  useUpsellViewed(feature);
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-slate-200 p-4">
      <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <FormbricksProLabel />
          <p className="text-sm text-slate-700">{description}</p>
        </div>
        {action.type === "ask-owner-or-manager" && <UpsellAction action={action} feature={feature} />}
      </div>
      {action.type !== "ask-owner-or-manager" && (
        <UpsellAction action={action} feature={feature} size="sm" className="shrink-0" />
      )}
    </div>
  );
};
