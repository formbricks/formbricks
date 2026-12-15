"use client";

import { DownloadIcon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { Language } from "@formbricks/database/prisma-browser";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { saveBlobAsFile } from "@/lib/utils/file-download";
import {
  TRANSLATIONS_CONTENT_TYPE,
  getTranslationsFileName,
} from "@/modules/survey/translations-excel/format";
import { Button } from "@/modules/ui/components/button";
import { TranslationsImportDialog } from "./translations-import-dialog";

interface TranslationsWorkbookActionsProps {
  readonly localSurvey: TSurvey;
  readonly persistedSurvey: TSurvey;
  readonly workspaceLanguages: Language[];
  /** The viewer may manage the workspace, which is what lets a translations upload create a language. */
  readonly canManageWorkspace: boolean;
  readonly onWorkspaceLanguageCreated: (language: Language) => void;
  /** A manual save or publish is in flight; its response would replace the survey an upload applies to. */
  readonly isWritePending: boolean;
  readonly locale: TUserLocale;
  readonly onApply: (survey: TSurvey) => void;
  /** Whether to offer the buttons. The upload dialog stays mounted either way, so an open preview survives. */
  readonly showButtons: boolean;
}

/**
 * The Language tab's translations workbook (ENG-4009): download every text as one Excel file, and upload
 * a translated one back into the editor through the preview dialog. Nothing is saved until Save.
 */
export const TranslationsWorkbookActions = ({
  localSurvey,
  persistedSurvey,
  workspaceLanguages,
  canManageWorkspace,
  onWorkspaceLanguageCreated,
  isWritePending,
  locale,
  onApply,
  showButtons,
}: TranslationsWorkbookActionsProps) => {
  const { t } = useTranslation();
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  // A hidden picker the Upload button opens: no shared component is a button that opens a file dialog
  // (`FileInput` uploads to storage, `FileDropZone` is a drop target), so this file is in RAW_CONTROL_FILES.
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleDownload = async () => {
    try {
      // Dynamic so the vendored xlsx bundle is fetched only when the user downloads, not with the editor.
      const { writeTranslationsWorkbook } = await import("@/modules/survey/translations-excel/write");
      const bytes = writeTranslationsWorkbook({ survey: localSurvey, t, locale });
      saveBlobAsFile(
        new Blob([bytes], { type: TRANSLATIONS_CONTENT_TYPE }),
        getTranslationsFileName(localSurvey.name)
      );
    } catch {
      toast.error(t("workspace.surveys.translations.import.download_failed"));
    }
  };

  return (
    <>
      <div className={showButtons ? "flex items-center gap-2" : "hidden"}>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void handleDownload()}
          data-testid="download-translations">
          <DownloadIcon className="mr-1 size-4" aria-hidden />
          {t("workspace.surveys.edit.download_translations")}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => fileInputRef.current?.click()}
          disabled={isWritePending}
          data-testid="upload-translations">
          <UploadIcon className="mr-1 size-4" aria-hidden />
          {t("workspace.surveys.edit.upload_translations")}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".xlsx"
          className="hidden"
          data-testid="upload-translations-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) setUploadFile(file);
            event.target.value = "";
          }}
        />
      </div>

      <TranslationsImportDialog
        open={uploadFile !== null}
        file={uploadFile}
        setOpen={(open) => {
          if (!open) setUploadFile(null);
        }}
        localSurvey={localSurvey}
        persistedSurvey={persistedSurvey}
        workspaceLanguages={workspaceLanguages}
        canManageWorkspace={canManageWorkspace}
        onWorkspaceLanguageCreated={onWorkspaceLanguageCreated}
        onApply={onApply}
      />
    </>
  );
};
