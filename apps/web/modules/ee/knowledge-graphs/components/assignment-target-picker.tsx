"use client";

import { useTranslation } from "react-i18next";
import {
  type TKnowledgeGraphGroupTarget,
  knowledgeGraphKeys,
  listKnowledgeGraphAssignmentTargets,
} from "../lib/api-client";
import { KnowledgeGraphSelectionPicker } from "./selection-picker";

export const KnowledgeGraphAssignmentTargetPicker = ({
  organizationId,
  disabled,
  onReview,
}: Readonly<{
  organizationId: string;
  disabled: boolean;
  onReview: (target: TKnowledgeGraphGroupTarget) => void;
}>) => {
  const { t } = useTranslation();
  return (
    <KnowledgeGraphSelectionPicker<TKnowledgeGraphGroupTarget["type"]>
      types={[
        { value: "workspace", label: t("knowledge_graphs.workspace") },
        { value: "dataset", label: t("knowledge_graphs.dataset") },
      ]}
      labels={{
        type: t("knowledge_graphs.target_type"),
        search: t("knowledge_graphs.search_targets"),
        empty: t("knowledge_graphs.no_targets"),
        selection: t("knowledge_graphs.select_target"),
        review: t("knowledge_graphs.review_group"),
      }}
      disabled={disabled}
      queryKey={({ type, search, after }) => knowledgeGraphKeys.targets(organizationId, type, search, after)}
      load={({ type, search, after }, signal) =>
        listKnowledgeGraphAssignmentTargets(organizationId, type, search, after, signal)
      }
      onReview={({ type, id }) => onReview({ type, id })}
    />
  );
};
