"use client";

import { useTranslation } from "react-i18next";
import { AiIcon } from "@/modules/ui/components/ai";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";

export const TaxonomyControls = ({
  directoryMap,
  directoryId,
  onDirectoryChange,
  textRecordCount,
  hasActiveTree,
  canGenerate,
  canWrite,
  canStartOver,
  isGenerating,
  onGenerate,
  onStartOver,
  hasDraft,
}: Readonly<{
  directoryMap: Record<string, string>;
  directoryId: string;
  onDirectoryChange: (id: string) => void;
  textRecordCount: number;
  hasActiveTree: boolean;
  canGenerate: boolean;
  canWrite: boolean;
  canStartOver: boolean;
  isGenerating: boolean;
  onGenerate: () => void;
  onStartOver: () => void;
  hasDraft: boolean;
}>) => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          text={t("workspace.unify.topic_management.eligible_answers", { count: textRecordCount })}
          type="gray"
          size="tiny"
        />
        {!canWrite && <Badge text={t("workspace.unify.taxonomy_read_only")} type="warning" size="tiny" />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {Object.keys(directoryMap).length > 1 && (
          <Select value={directoryId} onValueChange={onDirectoryChange}>
            <SelectTrigger className="w-56">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(directoryMap).map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {canStartOver && hasActiveTree && (
          <Button variant="secondary" onClick={onStartOver}>
            {hasDraft
              ? t("workspace.unify.topic_management.review_draft")
              : t("workspace.unify.topic_management.start_over")}
          </Button>
        )}
        {canWrite && (
          <Button variant="ai-primary" disabled={!canGenerate} loading={isGenerating} onClick={onGenerate}>
            <AiIcon tone="ai-light" />
            {hasActiveTree
              ? t("workspace.unify.topic_management.refresh")
              : t("workspace.unify.taxonomy_generate")}
          </Button>
        )}
      </div>
    </div>
  );
};
