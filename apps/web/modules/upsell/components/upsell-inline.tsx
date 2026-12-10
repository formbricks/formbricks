"use client";

import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { Switch } from "@/modules/ui/components/switch";
import { getUpsellAction } from "../lib/upsell";
import { ProBadge, UpsellAction, useUpsellViewed } from "./upsell-parts";

export interface UpsellInlineProps {
  /** The setting's feature; its access must be "upsell". Sent with the upgrade events. */
  readonly feature: TFeature;
  readonly organizationId: string;
  readonly isFormbricksCloud: boolean;
  /** Only an Owner or Manager can buy: everyone else sees the row without the button. */
  readonly isOwnerOrManager: boolean;
  /** One line on what the setting does. */
  readonly description: string;
  /**
   * The setting's own name. With it the row shows the setting as it would be, switched off: a disabled
   * switch, the name and the badge, then the line. Without it the row is the badge and the line.
   */
  readonly title?: string;
}

/**
 * The upsell (GLOSSARY "Upsell") for a setting whose access is "upsell", in place of its control: the
 * setting shown switched off with the "Pro" badge, one line, and the button on the right, which wraps
 * under the text on narrow cards. No steps, no animation, no price. Never shown for "on" or "hidden".
 */
export const UpsellInline = ({
  feature,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  description,
  title,
}: UpsellInlineProps) => {
  useUpsellViewed(feature);
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });
  const canBuy = action.type !== "ask-owner-or-manager";

  return (
    <div
      data-testid={`upsell-inline-${feature}`}
      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg border border-slate-200 bg-white p-4">
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        {title && (
          // A picture of the setting, switched off: it shows what Pro turns on and does nothing, so it is
          // hidden from assistive tech, which reads the name and the line instead.
          <Switch disabled checked={false} aria-hidden="true" tabIndex={-1} className="mt-0.5 shrink-0" />
        )}
        <div className="flex min-w-0 flex-col gap-1">
          {title ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-slate-800">{title}</span>
              <ProBadge />
            </div>
          ) : (
            <ProBadge />
          )}
          <p className="text-sm text-slate-500">{description}</p>
          {!canBuy && <UpsellAction action={action} feature={feature} />}
        </div>
      </div>
      {canBuy && <UpsellAction action={action} feature={feature} size="sm" className="shrink-0" />}
    </div>
  );
};
