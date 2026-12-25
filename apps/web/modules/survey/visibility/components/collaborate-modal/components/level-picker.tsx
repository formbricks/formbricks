"use client";

import { useTranslation } from "react-i18next";
import type { TSurveyCollaboratorPermission } from "@/modules/survey/visibility/types";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

interface LevelPickerProps {
  id: string;
  value: TSurveyCollaboratorPermission;
  onChange: (permission: TSurveyCollaboratorPermission) => void;
  "aria-label": string;
}

/** Read or Write, for the add field and for each collaborator's row. */
export const LevelPicker = ({ id, value, onChange, "aria-label": ariaLabel }: Readonly<LevelPickerProps>) => {
  const { t } = useTranslation();

  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next === "read" || next === "write") onChange(next);
      }}>
      <SelectTrigger id={id} aria-label={ariaLabel} className="w-32 shrink-0 bg-white">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="read">{t("workspace.surveys.visibility.level_read")}</SelectItem>
        <SelectItem value="write">{t("workspace.surveys.visibility.level_write")}</SelectItem>
      </SelectContent>
    </Select>
  );
};
