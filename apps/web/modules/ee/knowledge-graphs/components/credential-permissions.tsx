"use client";

import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/modules/ui/components/button";
import { Label } from "@/modules/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import type { TKnowledgeGraphSummary } from "../lib/api-client";
import type { TKnowledgeGraphCredentialGrant } from "../lib/credential-schemas";

const PAGE_SIZE = 20;

export const KnowledgeGraphCredentialPermissions = ({
  graphs,
  grants,
  disabled,
  onChange,
}: Readonly<{
  graphs: TKnowledgeGraphSummary[];
  grants: TKnowledgeGraphCredentialGrant[];
  disabled: boolean;
  onChange: (grants: TKnowledgeGraphCredentialGrant[]) => void;
}>) => {
  const { t } = useTranslation();
  const prefix = useId();
  const [page, setPage] = useState(0);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(graphs.length / PAGE_SIZE) - 1));
  const start = currentPage * PAGE_SIZE;
  const changePermission = (graphId: string, permission: string) => {
    if (permission !== "none" && permission !== "read" && permission !== "manage") return;
    const remaining = grants.filter((grant) => grant.graphId !== graphId);
    onChange(permission === "none" ? remaining : [...remaining, { graphId, permission }]);
  };
  return (
    <div className="space-y-3">
      {graphs.slice(start, start + PAGE_SIZE).map((graph) => (
        <div key={graph.id} className="space-y-2">
          <Label htmlFor={`${prefix}-${graph.id}`}>
            {t("knowledge_graphs.credential_graph_access", { name: graph.name })}
          </Label>
          <Select
            value={grants.find(({ graphId }) => graphId === graph.id)?.permission ?? "none"}
            onValueChange={(permission) => changePermission(graph.id, permission)}
            disabled={disabled}>
            <SelectTrigger id={`${prefix}-${graph.id}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("knowledge_graphs.no_access")}</SelectItem>
              <SelectItem value="read">{t("knowledge_graphs.read_access")}</SelectItem>
              <SelectItem value="manage">{t("knowledge_graphs.manage_access")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ))}
      {graphs.length > PAGE_SIZE && (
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
              end: Math.min(start + PAGE_SIZE, graphs.length),
              total: graphs.length,
            })}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={start + PAGE_SIZE >= graphs.length}
            onClick={() => setPage(currentPage + 1)}>
            {t("common.next")}
          </Button>
        </div>
      )}
    </div>
  );
};
