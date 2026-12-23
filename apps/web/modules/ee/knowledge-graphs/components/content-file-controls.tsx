"use client";

import { DownloadIcon, UploadIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { FieldError, getFieldErrorAria } from "@/modules/ui/components/field-error";
import { Input } from "@/modules/ui/components/input";
import {
  KnowledgeGraphContentFileError,
  getKnowledgeGraphImportErrorMessage,
  knowledgeGraphContentFileName,
  readKnowledgeGraphContentFile,
  serializeKnowledgeGraphContentFile,
} from "../lib/content-file";
import type { TKnowledgeGraphDocument } from "../lib/document";

export const KnowledgeGraphContentFiles = ({
  savedDocument,
  savedName,
  disabled,
  onImport,
  onBusyChange,
}: Readonly<{
  savedDocument?: TKnowledgeGraphDocument;
  /** Names the export file: "<name>_formbricks_knowledge_graph.json". */
  savedName?: string;
  disabled: boolean;
  onImport: (document: TKnowledgeGraphDocument) => void;
  onBusyChange: (busy: boolean) => void;
}>) => {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [error, setError] = useState<KnowledgeGraphContentFileError["code"] | null>(null);
  const errorMessage = error ? getKnowledgeGraphImportErrorMessage(error, t) : null;
  const importFile = async (file: File) => {
    setError(null);
    onBusyChange(true);
    try {
      onImport(await readKnowledgeGraphContentFile(file));
    } catch (importError) {
      setError(importError instanceof KnowledgeGraphContentFileError ? importError.code : "invalid_content");
    } finally {
      onBusyChange(false);
    }
  };
  const exportFile = () => {
    if (!savedDocument) return;
    const url = URL.createObjectURL(
      new Blob([serializeKnowledgeGraphContentFile({ document: savedDocument })], {
        type: "application/json",
      })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = knowledgeGraphContentFileName(savedName);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1">
        <Input
          ref={input}
          type="file"
          accept=".json,application/json"
          aria-label={t("knowledge_graphs.import_json")}
          {...getFieldErrorAria(errorId, errorMessage)}
          // The shared Input's w-full and padding outlast `sr-only` in the cascade; the explicit size
          // replaces them, or the hidden input spans the dialog and scrolls it sideways on focus.
          className="sr-only h-px w-px border-0 p-0"
          disabled={disabled}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (file) void importFile(file);
          }}
        />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-describedby={errorMessage ? errorId : undefined}
          disabled={disabled}
          onClick={() => input.current?.click()}>
          <UploadIcon />
          {t("knowledge_graphs.import_json")}
        </Button>
        {savedDocument && (
          <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={exportFile}>
            <DownloadIcon />
            {t("knowledge_graphs.export_json")}
          </Button>
        )}
      </div>
      <p className="text-xs text-slate-500">{t("knowledge_graphs.file_help")}</p>
      <FieldError id={errorId} message={errorMessage} />
    </div>
  );
};
