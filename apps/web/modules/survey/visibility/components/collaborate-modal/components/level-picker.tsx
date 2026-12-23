"use client";

import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TSurveyCollaborator, TSurveyCollaboratorPermission } from "@/modules/survey/visibility/types";
import { InputCombobox } from "@/modules/ui/components/input-combo-box";

interface LevelPickerProps {
  id: string;
  value: TSurveyCollaboratorPermission;
  onChange: (permission: TSurveyCollaboratorPermission) => void;
  "aria-label": string;
  /** The row being changed. A capped one keeps showing Read when Write is picked. */
  collaborator?: TSurveyCollaborator;
}

/** Read or Write, for the add field and for each collaborator's row. */
export const LevelPicker = ({
  id,
  value,
  onChange,
  collaborator,
  "aria-label": ariaLabel,
}: Readonly<LevelPickerProps>) => {
  const { t } = useTranslation();
  const options = useMemo(
    () => [
      { value: "read", label: t("workspace.surveys.visibility.level_read") },
      { value: "write", label: t("workspace.surveys.visibility.level_write") },
    ],
    // The combobox shows what was picked until its options change: new ones put a capped row back on Read.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `collaborator` is that change
    [t, collaborator]
  );

  return (
    <div className="w-28 shrink-0">
      <InputCombobox
        id={id}
        aria-label={ariaLabel}
        options={options}
        value={value}
        onChangeValue={(next) => {
          if (next === "read" || next === "write") onChange(next);
        }}
        showSearch={false}
        comboboxClasses="h-9 w-full"
      />
    </div>
  );
};
