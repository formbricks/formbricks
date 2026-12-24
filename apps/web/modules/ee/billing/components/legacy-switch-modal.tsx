"use client";

import type { TFunction } from "i18next";
import { XCircleIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import {
  type TLimitShortfall,
  type TPlanFeature,
  type TProPlanShortfall,
  hasProPlanShortfall,
} from "../lib/pro-plan-shortfall";

const getPlanFeatureLabel = (feature: TPlanFeature, t: TFunction): string => {
  switch (feature) {
    case "contacts":
      return t("workspace.settings.billing.legacy_switch_feature_contacts");
    case "hide-branding":
      return t("workspace.settings.billing.legacy_switch_feature_hide_branding");
    case "ai-smart-tools":
      return t("workspace.settings.billing.legacy_switch_feature_ai_smart_tools");
    case "spam-protection":
      return t("workspace.settings.billing.legacy_switch_feature_spam_protection");
    case "follow-ups":
      return t("workspace.settings.billing.legacy_switch_feature_follow_ups");
    case "custom-links-in-surveys":
      return t("workspace.settings.billing.legacy_switch_feature_custom_links_in_surveys");
    case "custom-redirect-url":
      return t("workspace.settings.billing.legacy_switch_feature_custom_redirect_url");
    case "custom-css":
      return t("workspace.settings.billing.legacy_switch_feature_custom_css");
    case "bulk-invite":
      return t("workspace.settings.billing.legacy_switch_feature_bulk_invite");
    case "uploads-1gb":
      return t("workspace.settings.billing.legacy_switch_feature_uploads_1gb");
    case "brand-kits":
      return t("workspace.settings.billing.legacy_switch_feature_brand_kits");
    case "quota-management":
      return t("workspace.settings.billing.legacy_switch_feature_quota_management");
    case "rbac":
      return t("workspace.settings.billing.legacy_switch_feature_rbac");
    case "topic-labeling":
      return t("workspace.unify.topics_and_subtopics");
    case "feedback-directories":
      return t("workspace.settings.billing.legacy_switch_feature_feedback_directories");
    case "dashboards":
      return t("workspace.settings.billing.legacy_switch_feature_dashboards");
    case "workflows":
      return t("workspace.settings.billing.legacy_switch_feature_workflows");
    case "data-retention":
      return t("workspace.settings.billing.legacy_switch_feature_data_retention");
    case "creatives":
      return t("workspace.settings.billing.legacy_switch_feature_creatives");
  }
  throw new Error("Unhandled plan feature", { cause: feature satisfies never });
};

const formatLimit = (value: number | null, unlimitedLabel: string, locale: string): string =>
  value === null ? unlimitedLabel : value.toLocaleString(locale);

interface LegacySwitchModalProps {
  /** The legacy plan's name, such as "Scale (legacy)". */
  readonly currentPlanLabel: string;
  readonly shortfall: TProPlanShortfall;
  readonly locale: string;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}

/**
 * The warning before a legacy plan switches to Pro (product decision "A legacy plan switching to the new
 * Pro"): what the old plan has that Pro lacks, and that there is no way back.
 */
export const LegacySwitchModal = ({
  currentPlanLabel,
  shortfall,
  locale,
  onConfirm,
  onClose,
}: LegacySwitchModalProps) => {
  const { t } = useTranslation();
  const unlimited = t("workspace.settings.billing.legacy_switch_unlimited");

  const limitRow = (label: string, limit: TLimitShortfall | null) =>
    limit && (
      <li key={label} className="flex items-center gap-2 text-sm text-slate-700">
        <XCircleIcon className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
        <span>
          {label}:{" "}
          <span className="text-slate-400 line-through">{formatLimit(limit.current, unlimited, locale)}</span>{" "}
          <span aria-hidden="true">→</span>
          <span className="sr-only">{t("workspace.settings.billing.legacy_switch_becomes")}</span>{" "}
          {limit.pro.toLocaleString(locale)}
        </span>
      </li>
    );

  return (
    <ConfirmationModal
      open
      setOpen={(value) => {
        if (!value) onClose();
      }}
      title={t("workspace.settings.billing.legacy_switch_title")}
      description={t("workspace.settings.billing.legacy_switch_no_way_back", { plan: currentPlanLabel })}
      body={
        hasProPlanShortfall(shortfall) ? (
          <div>
            <p className="text-sm text-slate-600">
              {t("workspace.settings.billing.legacy_switch_pro_lacks", { plan: currentPlanLabel })}
            </p>
            <ul className="mt-3 space-y-1.5">
              {limitRow(t("common.workspaces"), shortfall.workspaces)}
              {limitRow(
                t("workspace.settings.billing.legacy_switch_responses_per_month"),
                shortfall.monthlyResponses
              )}
              {shortfall.features.map((feature) => (
                <li key={feature} className="flex items-center gap-2 text-sm text-slate-700">
                  <XCircleIcon className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
                  <span>{getPlanFeatureLabel(feature, t)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          t("workspace.settings.billing.legacy_switch_nothing_lost", { plan: currentPlanLabel })
        )
      }
      buttonText={t("workspace.settings.billing.legacy_switch_confirm")}
      cancelButtonText={t("common.cancel")}
      onConfirm={onConfirm}
    />
  );
};
