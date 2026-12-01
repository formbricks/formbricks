"use client";

import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";

/**
 * The kit editor's Settings tab: Workspaces (Available in, and a Default switch per workspace) and Survey
 * overrides (the lock). ENG-7666 builds both panels here.
 */
export const SettingsTab = () => {
  const { t } = useTranslation();
  return (
    <Alert variant="info" size="small" alertRole="status">
      <AlertDescription>{t("workspace.settings.brand_kits.editor.settings_coming")}</AlertDescription>
    </Alert>
  );
};
