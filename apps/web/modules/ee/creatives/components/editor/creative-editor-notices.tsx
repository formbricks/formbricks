"use client";

import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { useCreativeWarningText } from "../../hooks/use-creative-warning-text";
import type { TCreativeResource } from "../../lib/editor-form";

/**
 * The notes above the editor's tabs: what the saved creative needs (`warnings[]`), whichever tab fixes
 * it, and why nothing saves (archived, or a member who can only read).
 */
export const CreativeEditorNotices = ({
  creative,
  isReadOnly,
}: Readonly<{ creative: TCreativeResource; isReadOnly: boolean }>) => {
  const { t } = useTranslation();
  const toWarningText = useCreativeWarningText();
  const isArchived = creative.archivedAt !== null;
  return (
    <>
      {creative.warnings.length > 0 && (
        <Alert variant="warning" size="small" alertRole="status">
          <AlertDescription>
            <ul className="space-y-1">
              {creative.warnings.map((warning) => (
                <li key={warning.code}>{toWarningText(warning)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {(isArchived || isReadOnly) && (
        <Alert variant="info" size="small" alertRole="status">
          <AlertDescription>
            {isArchived
              ? t("workspace.creatives.editor.archived_read_only")
              : t("workspace.creatives.editor.member_read_only")}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
};
