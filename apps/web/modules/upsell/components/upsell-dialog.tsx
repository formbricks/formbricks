"use client";

import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFeature } from "@/modules/entitlements/lib/feature-access-types";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { getUpsellAction } from "../lib/upsell";
import { ProBadge, UpsellAction, UsageMeter, useUpsellViewed } from "./upsell-parts";

export interface TUpsellMeter {
  readonly label: string;
  /** The count, already worded: "1 of 1 used". */
  readonly value: string;
  /** 0 to 1. */
  readonly progress: number;
  readonly tone?: "default" | "warning";
}

/**
 * The inside of every upsell modal, built from the app's standard modal parts so it reads like any other
 * dialog: the badge, title and line in the header, the usage meter (and anything else) in the body, and
 * the footer with the main button on the right and the secondary one beside it.
 */
export const UpsellDialogLayout = ({
  badge,
  title,
  description,
  meter,
  children,
  primaryAction,
  secondaryAction,
}: {
  readonly badge?: ReactNode;
  readonly title: string;
  readonly description?: string;
  readonly meter?: TUpsellMeter;
  readonly children?: ReactNode;
  readonly primaryAction?: ReactNode;
  readonly secondaryAction?: ReactNode;
}) => (
  <>
    <DialogHeader className="gap-y-2">
      {badge}
      <DialogTitle>{title}</DialogTitle>
      {description && <DialogDescription>{description}</DialogDescription>}
    </DialogHeader>
    {(Boolean(meter) || Boolean(children)) && (
      <DialogBody className="flex flex-col gap-3">
        {meter && (
          <UsageMeter label={meter.label} value={meter.value} progress={meter.progress} tone={meter.tone} />
        )}
        {children}
      </DialogBody>
    )}
    {(Boolean(primaryAction) || Boolean(secondaryAction)) && (
      <DialogFooter>
        {secondaryAction}
        {primaryAction}
      </DialogFooter>
    )}
  </>
);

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
  /** The limit they reached. */
  readonly meter?: TUpsellMeter;
}

/** The upsell for a limit met mid-action, such as a second brand kit: Pro badge, meter, Cancel and the button. */
export const UpsellDialog = ({ open, onOpenChange, ...props }: UpsellDialogProps) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent width="narrow">
      {open && <UpsellDialogBody {...props} onClose={() => onOpenChange(false)} />}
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
  onClose,
}: Omit<UpsellDialogProps, "open" | "onOpenChange"> & { readonly onClose: () => void }) => {
  const { t } = useTranslation();
  useUpsellViewed(feature);
  const action = getUpsellAction({ organizationId, isFormbricksCloud, isOwnerOrManager });
  const canBuy = action.type !== "ask-owner-or-manager";

  return (
    <UpsellDialogLayout
      badge={<ProBadge />}
      title={title}
      description={description}
      meter={meter}
      secondaryAction={
        <Button type="button" variant="secondary" onClick={onClose}>
          {canBuy ? t("common.cancel") : t("common.close")}
        </Button>
      }
      primaryAction={canBuy ? <UpsellAction action={action} feature={feature} /> : undefined}>
      {!canBuy && <UpsellAction action={action} feature={feature} />}
    </UpsellDialogLayout>
  );
};
