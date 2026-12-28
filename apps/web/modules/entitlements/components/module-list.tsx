"use client";

import type { TFunction } from "i18next";
import { ArrowUpRightIcon } from "lucide-react";
import Link from "next/link";
import { useTranslation } from "react-i18next";
import { SettingsCard } from "@/app/(app)/workspaces/[workspaceId]/settings/components/SettingsCard";
import type { TFeatureAccessMap } from "@/modules/entitlements/lib/feature-access-types";
import { type TDeployment, getRequestFeatureUrl } from "@/modules/entitlements/lib/go-links";
import {
  type TModuleListModule,
  type TModuleListRow,
  getModuleListRows,
} from "@/modules/entitlements/lib/module-list";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import { SettingsTable, type TSettingsTableColumn } from "@/modules/ui/components/settings-table";

interface ModuleListProps {
  /** The organization's access map, from `getFeatureAccessMap`. */
  readonly featureAccess: TFeatureAccessMap;
  /** Which request form "Request feature" opens: the License page passes self-hosted, Billing cloud. */
  readonly deployment: TDeployment;
  /** Owners and managers see "Request feature"; everyone else reads the list without it. */
  readonly canRequestFeature: boolean;
}

const getModuleCopy = (module: TModuleListModule, t: TFunction): { name: string; description: string } => {
  switch (module) {
    case "experience-suite-base":
      return {
        name: t("workspace.settings.feature_access.modules.experience_suite_base"),
        description: t("workspace.settings.feature_access.modules.experience_suite_base_description"),
      };
    case "unify-feedback":
      return {
        name: t("workspace.settings.feature_access.modules.unify_feedback"),
        description: t("workspace.settings.feature_access.modules.unify_feedback_description"),
      };
    case "dashboards":
      return {
        name: t("workspace.settings.feature_access.modules.dashboards"),
        description: t("workspace.settings.feature_access.modules.dashboards_description"),
      };
    case "workflows":
      return {
        name: t("workspace.settings.feature_access.modules.workflows"),
        description: t("workspace.settings.feature_access.modules.workflows_description"),
      };
    case "creatives":
      return {
        name: t("workspace.settings.feature_access.modules.creatives"),
        description: t("workspace.settings.feature_access.modules.creatives_description"),
      };
  }
  throw new Error("Unhandled module", { cause: module satisfies never });
};

const getModuleListColumns = (
  t: TFunction,
  deployment: TDeployment,
  canRequestFeature: boolean
): TSettingsTableColumn<TModuleListRow>[] => [
  {
    id: "module",
    header: t("workspace.settings.feature_access.module_list_module"),
    headerClassName: "w-[55%]",
    cell: ({ module }) => {
      const { name, description } = getModuleCopy(module, t);
      return (
        <>
          <p className="font-medium text-slate-900">{name}</p>
          <p className="mt-0.5 text-sm text-slate-500">{description}</p>
        </>
      );
    },
  },
  {
    id: "access",
    header: t("workspace.settings.feature_access.module_list_access"),
    headerClassName: "w-[20%]",
    cell: ({ included }) => (
      <Badge
        type={included ? "success" : "gray"}
        size="normal"
        text={
          included
            ? t("workspace.settings.feature_access.included")
            : t("workspace.settings.feature_access.not_included")
        }
      />
    ),
  },
  {
    id: "request",
    header: null,
    srLabel: t("workspace.settings.feature_access.request_feature"),
    align: "right",
    cell: ({ module, included }) =>
      !included && canRequestFeature ? (
        <Button asChild variant="secondary" size="sm">
          <Link href={getRequestFeatureUrl({ module, deployment })} target="_blank" rel="noopener noreferrer">
            {t("workspace.settings.feature_access.request_feature")}
            <ArrowUpRightIcon aria-hidden="true" />
          </Link>
        </Button>
      ) : null,
  },
];

/**
 * The module list a contract sees on the self-hosted License page and on Cloud Billing (product decision
 * D2): each module Included or Not included, with "Request feature" on Not included rows only. No price,
 * plan or upgrade.
 */
export const ModuleList = ({ featureAccess, deployment, canRequestFeature }: ModuleListProps) => {
  const { t } = useTranslation();

  return (
    <SettingsCard
      title={t("workspace.settings.feature_access.module_list_title")}
      description={t("workspace.settings.feature_access.module_list_description")}
      bodyVariant="flush">
      <SettingsTable
        columns={getModuleListColumns(t, deployment, canRequestFeature)}
        rows={getModuleListRows(featureAccess)}
        getRowId={(row) => row.module}
        // Unreachable: the module list is a compile-time constant, never empty.
        emptyMessage={t("common.no_results")}
      />
    </SettingsCard>
  );
};
