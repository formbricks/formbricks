"use client";

import { useTranslation } from "react-i18next";
import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import { isVisibilityOptionDisabled } from "@/modules/survey/visibility/lib/collaborate";
import type { TSurveyVisibilityState } from "@/modules/survey/visibility/types";
import { Label } from "@/modules/ui/components/label";
import { TabToggle } from "@/modules/ui/components/tab-toggle";

interface VisibilityChoiceProps {
  id: string;
  /** Undefined while loading: nothing is selected yet. */
  state: TSurveyVisibilityState | undefined;
  current: TSurveyVisibility | null;
  selected: TSurveyVisibility | null;
  disabled: boolean;
  onChange: (visibility: TSurveyVisibility) => void;
}

/** Restricted or Visible to workspace, and what the selected one means. */
export const VisibilityChoice = ({
  id,
  state,
  current,
  selected,
  disabled,
  onChange,
}: Readonly<VisibilityChoiceProps>) => {
  const { t } = useTranslation();
  const isUnavailable = (value: TSurveyVisibility) =>
    state !== undefined && isVisibilityOptionDisabled({ value, current, state });

  return (
    <div className="space-y-2">
      <Label id={`${id}-toggle-label`}>{t("common.visibility")}</Label>
      <TabToggle<TSurveyVisibility>
        id={id}
        // Remounted once loaded: without a value the toggle would keep its own.
        key={selected === null ? "loading" : "loaded"}
        value={selected ?? undefined}
        disabled={!state || disabled}
        options={[
          {
            value: "restricted",
            label: t("workspace.surveys.visibility.restricted"),
            disabled: isUnavailable("restricted"),
          },
          {
            value: "workspace",
            label: t("workspace.surveys.visibility.visible_to_workspace"),
            disabled: isUnavailable("workspace"),
          },
        ]}
        onChange={onChange}
      />
      {selected && (
        <p className="text-sm text-slate-500">
          {selected === "restricted"
            ? t("workspace.surveys.visibility.restricted_description")
            : t("workspace.surveys.visibility.workspace_description")}
        </p>
      )}
      {isUnavailable("restricted") && state?.owner === null && (
        <p className="text-sm text-slate-500">{t("workspace.surveys.visibility.author_gone_notice")}</p>
      )}
    </div>
  );
};
