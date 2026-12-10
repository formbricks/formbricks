"use client";

import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/modules/ui/components/dialog";
import { getUpsellAction } from "../lib/upsell";
import { ProBadge, UpsellAction, UsageMeter, useUpsellViewed } from "./upsell-parts";

export interface UpsellDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** The feature on offer; its access must be "upsell". Sent with the upgrade events. */
  readonly feature: TFeature;
  readonly organizationId: string;
  readonly isFormbricksCloud: boolean;
  readonly isOwnerOrManager: boolean;
  /** What the person tried to do, as the outcome: "Add another brand kit". */
  readonly title: string;
  /** One line on what Pro adds. */
  readonly description: string;
  /** The limit they reached, said before the way out. */
  readonly meter?: { readonly label: string; readonly value: string; readonly progress: number };
}

/**
 * The upsell (GLOSSARY "Upsell") for a limit met mid-action, such as a second brand kit: the same shape as
 * the workspace limit dialog. Pro badge, title, the usage meter, one line and one button.
 */
export const UpsellDialog = ({ open, onOpenChange, ...props }: UpsellDialogProps) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent width="narrow" className="p-8">
      {open && <UpsellDialogBody {...props} />}
    </DialogContent>
  </Dialog>
);

/** Mounted only while open, so the impression is reported once per opening. */
const UpsellDialogBody = ({
  feature,
  organizationId,
  isFormbricksCloud,
  isOwnerOrManager,
  title,
  description,
  meter,
}: Omit<UpsellDialogProps, "open" | "onOpenChange">) => {
  useUpsellViewed(feature);
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });

  return (
    <div className="flex flex-col gap-5">
      <ProBadge />
      <DialogTitle className="text-xl leading-7 font-semibold text-slate-900">{title}</DialogTitle>
      {meter && <UsageMeter label={meter.label} value={meter.value} progress={meter.progress} />}
      <DialogDescription className="text-sm leading-6 text-slate-600">{description}</DialogDescription>
      <UpsellAction action={action} feature={feature} className="w-fit" />
    </div>
  );
};
