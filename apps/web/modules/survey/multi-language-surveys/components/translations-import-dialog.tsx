"use client";

import { useTranslation } from "react-i18next";
import type { Language } from "@formbricks/database/prisma-browser";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { TranslationsImportLoader } from "./translations-import-preview";

interface TranslationsImportDialogProps {
  open: boolean;
  file: File | null;
  setOpen: (open: boolean) => void;
  localSurvey: TSurvey;
  persistedSurvey: TSurvey;
  workspaceLanguages: Language[];
  canManageWorkspace: boolean;
  onWorkspaceLanguageCreated: (language: Language) => void;
  onApply: (survey: TSurvey) => void;
}

/**
 * The translations upload (ENG-4009): a modal shell around one file's preview. The loader is keyed by the
 * file, so choosing another file starts a fresh parse and a fresh preview state.
 */
export const TranslationsImportDialog = ({
  open,
  file,
  setOpen,
  localSurvey,
  persistedSurvey,
  workspaceLanguages,
  canManageWorkspace,
  onWorkspaceLanguageCreated,
  onApply,
}: Readonly<TranslationsImportDialogProps>) => {
  const { t } = useTranslation();

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => (nextOpen ? undefined : setOpen(false))}>
      <DialogContent width="wide" className="max-h-[85dvh]" disableCloseOnOutsideClick>
        <DialogHeader>
          <DialogTitle>{t("workspace.surveys.translations.import.title")}</DialogTitle>
          <DialogDescription>{t("workspace.surveys.translations.import.description")}</DialogDescription>
        </DialogHeader>
        {file ? (
          <TranslationsImportLoader
            key={`${file.name}:${file.size}:${file.lastModified}`}
            file={file}
            setOpen={setOpen}
            localSurvey={localSurvey}
            persistedSurvey={persistedSurvey}
            workspaceLanguages={workspaceLanguages}
            canManageWorkspace={canManageWorkspace}
            onWorkspaceLanguageCreated={onWorkspaceLanguageCreated}
            onApply={onApply}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};
