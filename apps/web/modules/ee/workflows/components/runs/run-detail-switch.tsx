"use client";

import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type { TRunDetailSwitchBranch, TRunDetailSwitchRow } from "@/modules/ee/workflows/lib/run-detail-rows";
import { Badge } from "@/modules/ui/components/badge";

/** Keep an unavailable definition distinct from a case the loaded Switch no longer contains. */
export const getSwitchBranchLabel = (branch: TRunDetailSwitchBranch, t: TFunction): string => {
  if (branch.isDefault) return t("workspace.workflows.switch_default");
  if (branch.definitionUnavailable) return t("workspace.workflows.run_case_definition_unavailable");
  if (branch.name) return branch.name;
  return branch.number === null
    ? t("workspace.workflows.run_case_unknown")
    : t("workspace.workflows.switch_case_name_default", { number: branch.number });
};

/** "Gold (not matched) · Silver (matched) → Silver": the cases tried, in words, then the case taken as a badge. */
export const SwitchBody = ({ row }: { readonly row: TRunDetailSwitchRow }) => {
  const { t } = useTranslation();
  if (row.cases.length === 0 && !row.taken) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
      {row.cases.length > 0 ? (
        <span>
          {row.cases
            .map(({ matched, ...branch }) => {
              const name = getSwitchBranchLabel({ ...branch, isDefault: false }, t);
              return matched
                ? t("workspace.workflows.run_condition_matched", { condition: name })
                : t("workspace.workflows.run_condition_not_matched", { condition: name });
            })
            .join(" · ")}
        </span>
      ) : null}
      {row.taken ? (
        <>
          <span aria-hidden="true">→</span>
          <span className="sr-only">{t("workspace.workflows.run_switch_case_taken")}</span>
          <Badge text={getSwitchBranchLabel(row.taken, t)} type="gray" size="tiny" />
        </>
      ) : null}
    </div>
  );
};
