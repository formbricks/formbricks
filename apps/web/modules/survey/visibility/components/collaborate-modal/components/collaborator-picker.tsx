"use client";

import { LockIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { useCollaboratorCandidates } from "@/modules/survey/visibility/hooks/use-collaborator-candidates";
import {
  type TCandidateOption,
  getCandidateOptions,
  getCollaboratorKey,
} from "@/modules/survey/visibility/lib/collaborators";
import { MAX_SURVEY_COLLABORATORS } from "@/modules/survey/visibility/lib/constants";
import type {
  TSurveyCollaborator,
  TSurveyCollaboratorCandidate,
  TSurveyCollaboratorPermission,
} from "@/modules/survey/visibility/types";
import { Button } from "@/modules/ui/components/button";
import { FieldError } from "@/modules/ui/components/field-error";
import { InfoTooltipContent } from "@/modules/ui/components/info-tooltip";
import { InputCombobox } from "@/modules/ui/components/input-combo-box";
import { Tooltip, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { LevelPicker } from "./level-picker";

interface CollaboratorPickerProps {
  id: string;
  surveyId: string;
  collaborators: readonly TSurveyCollaborator[];
  /** Picked, not yet added. The dialog holds it, so a save can't drop it silently. */
  picked: TSurveyCollaboratorCandidate | null;
  onPick: (candidate: TSurveyCollaboratorCandidate | null) => void;
  /** Set once the user tried to save with someone picked but not added. */
  isAddMissing: boolean;
  onAdd: (candidate: TSurveyCollaboratorCandidate, permission: TSurveyCollaboratorPermission) => void;
}

/** "Add teams or people": one field for both, the level they get, and Add. */
export const CollaboratorPicker = ({
  id,
  surveyId,
  collaborators,
  picked,
  onPick,
  isAddMissing,
  onAdd,
}: Readonly<CollaboratorPickerProps>) => {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [permission, setPermission] = useState<TSurveyCollaboratorPermission>("read");
  const { data: candidates, error, isFetching } = useCollaboratorCandidates({ surveyId, search });
  const isFull = collaborators.length >= MAX_SURVEY_COLLABORATORS;

  const { teams, people } = useMemo(
    () => getCandidateOptions({ candidates: candidates ?? [], collaborators, picked }),
    [candidates, collaborators, picked]
  );

  const groupedOptions = useMemo(() => {
    const toOption = ({ candidate, hasAccess }: TCandidateOption) => ({
      value: getCollaboratorKey(candidate),
      label: candidate.name,
      disabled: hasAccess,
      meta: {
        hint:
          candidate.type === "team"
            ? t("common.count_members", { count: candidate.memberCount })
            : candidate.email,
        ...(hasAccess && { badge: t("workspace.surveys.visibility.has_access") }),
      },
    });
    return [
      { label: t("common.teams"), value: "teams", options: teams.map(toOption) },
      { label: t("workspace.surveys.visibility.people"), value: "people", options: people.map(toOption) },
    ].filter((group) => group.options.length > 0);
  }, [teams, people, t]);

  const handleAdd = () => {
    if (!picked || isFull) return;
    onAdd(picked, permission);
    onPick(null);
    setPermission("read");
    // Add turns off with the field empty: the keyboard goes back to the field, for the next one.
    document.getElementById(id)?.focus();
  };

  const addButton = (
    <Button
      type="button"
      variant="secondary"
      disabled={!isFull && !picked}
      aria-disabled={isFull || undefined}
      onClick={handleAdd}>
      {isFull && <LockIcon aria-hidden="true" />}
      {t("common.add")}
    </Button>
  );

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <InputCombobox
            id={id}
            aria-label={t("workspace.surveys.visibility.add_teams_or_people")}
            placeholder={t("workspace.surveys.visibility.add_teams_or_people")}
            searchPlaceholder={t("common.search")}
            emptyDropdownText={isFetching ? t("common.loading") : t("workspace.surveys.edit.no_option_found")}
            groupedOptions={groupedOptions}
            value={picked && getCollaboratorKey(picked)}
            onChangeValue={(value) => {
              const option = [...teams, ...people].find(
                ({ candidate }) => getCollaboratorKey(candidate) === value
              );
              onPick(option?.candidate ?? null);
            }}
            onSearchChange={setSearch}
            clearable={picked !== null}
            comboboxClasses="h-9 w-full"
            // Wider than the field: a name, "Has access" and an email address share a row.
            dropdownClassName="w-96 max-w-[calc(100vw-2rem)]"
          />
        </div>
        <LevelPicker
          id={`${id}-level`}
          aria-label={t("workspace.surveys.visibility.access_level")}
          value={permission}
          onChange={setPermission}
        />
        <TooltipProvider>
          <Tooltip open={isFull ? undefined : false}>
            <TooltipTrigger asChild>{addButton}</TooltipTrigger>
            <InfoTooltipContent align="end">
              {t("workspace.surveys.visibility.collaborator_limit_reached", {
                limit: MAX_SURVEY_COLLABORATORS,
              })}
            </InfoTooltipContent>
          </Tooltip>
        </TooltipProvider>
      </div>
      <FieldError
        message={
          isAddMissing && picked
            ? t("workspace.surveys.visibility.add_picked_first", { name: picked.name })
            : null
        }
      />
      {error && (
        <FieldError
          message={getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"))}
        />
      )}
    </div>
  );
};
