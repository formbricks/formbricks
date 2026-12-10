"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { getAIUnavailableAction, getAIUnavailableMessage } from "@/lib/ai/availability";
import type { TAIUnavailableReason } from "@/lib/ai/service";
import { Alert, AlertButton, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { useFeatureUpsellContext } from "@/modules/upsell/components/feature-upsell-context";
import { UpsellInline } from "@/modules/upsell/components/upsell-inline";

interface AIUnavailableAlertProps {
  /** Names the blocked capability, e.g. "AI chart generation". The reason copy is shared. */
  title: string;
  reason?: TAIUnavailableReason;
}

/**
 * The one way to say "AI smart tools are unavailable here". Every surface that gates on AI shows this
 * same alert, so the reason copy and the action behind it are resolved once (`lib/ai/availability`)
 * instead of per feature. While AI smart tools are for sale, the plan reason becomes their upsell, with
 * its events and its member variant; a contract without them reads Hidden and gets no offer (ADR 0096).
 */
export const AIUnavailableAlert = ({ title, reason }: Readonly<AIUnavailableAlertProps>) => {
  const { t } = useTranslation();
  const { featureAccess, organizationId, isFormbricksCloud, isOwnerOrManager } = useFeatureUpsellContext();
  const action = getAIUnavailableAction(reason, organizationId, featureAccess["ai-smart-tools"]);
  const message = getAIUnavailableMessage(reason, t);

  if (action?.type === "upsell") {
    return (
      <UpsellInline
        feature="ai-smart-tools"
        organizationId={organizationId}
        isFormbricksCloud={isFormbricksCloud}
        isOwnerOrManager={isOwnerOrManager}
        description={message}
      />
    );
  }

  return (
    <Alert variant="info" alertRole="status">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
      {action?.type === "enable_ai" && (
        <AlertButton asChild>
          <Link href={action.href}>{t("common.ai_unavailable.enable_in_settings")}</Link>
        </AlertButton>
      )}
    </Alert>
  );
};
