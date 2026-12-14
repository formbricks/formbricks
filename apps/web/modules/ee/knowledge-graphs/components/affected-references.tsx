"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { KnowledgeGraphAssignmentReferenceZodType } from "@formbricks/api-v3-schemas";
import { Button } from "@/modules/ui/components/button";

const PAGE_SIZE = 20;

const ReferenceList = ({
  title,
  references,
}: Readonly<{
  title: string;
  references: KnowledgeGraphAssignmentReferenceZodType[];
}>) => {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(references.length / PAGE_SIZE) - 1));
  const start = currentPage * PAGE_SIZE;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">
        {title} ({references.length})
      </h3>
      {references.length === 0 && (
        <p className="text-sm text-slate-500">{t("knowledge_graphs.no_references")}</p>
      )}
      <ul className="max-h-48 space-y-2 overflow-y-auto rounded-md border border-slate-200 p-3">
        {references.slice(start, start + PAGE_SIZE).map((reference) => (
          <li key={reference.id} className="text-sm break-words">
            <span>{reference.name}</span>
            <span className="block text-xs text-slate-500">{reference.id}</span>
          </li>
        ))}
      </ul>
      {references.length > PAGE_SIZE && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={currentPage === 0}
            onClick={() => setPage(currentPage - 1)}>
            {t("common.back")}
          </Button>
          <span className="text-xs">
            {t("knowledge_graphs.reference_page", {
              start: start + 1,
              end: Math.min(start + PAGE_SIZE, references.length),
              total: references.length,
            })}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={start + PAGE_SIZE >= references.length}
            onClick={() => setPage(currentPage + 1)}>
            {t("common.next")}
          </Button>
        </div>
      )}
    </section>
  );
};

export const KnowledgeGraphAffectedReferences = ({
  workspaces,
  datasets,
}: Readonly<{
  workspaces: KnowledgeGraphAssignmentReferenceZodType[];
  datasets: KnowledgeGraphAssignmentReferenceZodType[];
}>) => {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <ReferenceList title={t("knowledge_graphs.affected_workspaces")} references={workspaces} />
      <ReferenceList title={t("knowledge_graphs.affected_datasets")} references={datasets} />
    </div>
  );
};
