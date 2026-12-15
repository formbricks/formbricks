"use client";

import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { LinkIcon, MessageCircleIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import {
  useWorkflowSurvey,
  workflowSurveySearchQueryOptions,
} from "@/modules/ee/workflows/hooks/use-trigger-survey-picker";
import { withPickedSurvey } from "@/modules/ee/workflows/lib/workflow-survey-search";
import { isSurveyVisibilityEnabledAtom } from "@/modules/ee/workflows/state/editor";
import { isRestrictedSurveyPick } from "@/modules/survey/visibility/lib/outbound";
import { InputCombobox, type TComboboxOption } from "@/modules/ui/components/input-combo-box";

/** Wait this long after the last keystroke before searching, as the Creatives survey picker does. */
const SEARCH_DEBOUNCE_MS = 250;

interface WorkflowSurveySelectProps {
  /** The picker's element id, for the field's label and the problems dialog's jump. */
  id: string;
  workspaceId: string;
  /** The picked survey's id; "" when none is picked. */
  value: string;
  /** List link surveys only (the Create invite step). */
  linkOnly?: boolean;
  disabled: boolean;
  isInvalid: boolean;
  /** The field error's id, linked to the picker while the field is invalid. */
  errorId?: string;
  placeholder: string;
  /** Shown when the workspace has no survey to pick at all, not when a search matched nothing. */
  emptyText: string;
  onValueChange: (surveyId: string) => void;
}

/**
 * The survey picker of the Response completed trigger and the Create invite step. It searches the
 * workspace's surveys by name on the server, a page at a time, so a workspace with thousands of surveys
 * opens it as fast as one with ten. The picked survey is read by its id and stays listed. A restricted
 * survey is disabled and marked while survey visibility is enforced (ENG-3395); the picked one stays
 * selectable, so a step bound to one that became restricted can be replaced.
 */
export const WorkflowSurveySelect = ({
  id,
  workspaceId,
  value,
  linkOnly = false,
  disabled,
  isInvalid,
  errorId,
  placeholder,
  emptyText,
  onValueChange,
}: Readonly<WorkflowSurveySelectProps>) => {
  const { t } = useTranslation();
  const isSurveyVisibilityEnabled = useAtomValue(isSurveyVisibilityEnabledAtom);
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const searchQuery = useQuery(
    workflowSurveySearchQueryOptions({ workspaceId, search: debouncedSearch, linkOnly })
  );
  const picked = useWorkflowSurvey(value || null);
  const surveys = withPickedSurvey(searchQuery.data ?? [], picked.survey);
  const attachedSurveyIds = value ? [value] : [];

  const options = surveys.map((survey): TComboboxOption => {
    const isRestrictedPick = isRestrictedSurveyPick(isSurveyVisibilityEnabled, survey, attachedSurveyIds);
    return {
      value: survey.id,
      label: survey.name,
      icon: survey.type === "link" ? LinkIcon : MessageCircleIcon,
      disabled: isRestrictedPick,
      ...(isRestrictedPick && { meta: { badge: t("workspace.surveys.visibility.restricted") } }),
    };
  });
  const isEmptyWorkspace =
    searchQuery.isSuccess && !searchQuery.isPlaceholderData && debouncedSearch === "" && surveys.length === 0;
  const getEmptyText = () => {
    if (searchQuery.isError) return t("common.something_went_wrong_please_try_again");
    if (searchQuery.isFetching) return t("common.loading");
    return isEmptyWorkspace ? emptyText : t("common.no_surveys_found");
  };

  return (
    <InputCombobox
      id={id}
      aria-invalid={isInvalid || undefined}
      aria-describedby={isInvalid ? errorId : undefined}
      searchPlaceholder={t("common.search")}
      placeholder={value && picked.isLoading ? t("common.loading") : placeholder}
      options={options}
      value={value || null}
      onChangeValue={(next) => {
        if (typeof next === "string" && next !== value) onValueChange(next);
      }}
      onSearchChange={setSearch}
      emptyDropdownText={getEmptyText()}
      disabled={disabled}
      showCheckIcon
      iconClassName="size-4 shrink-0 text-slate-500"
      comboboxClasses={cn("h-10 max-w-none bg-white", isInvalid && "border-red-500")}
    />
  );
};
