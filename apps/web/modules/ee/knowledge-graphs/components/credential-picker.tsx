"use client";

import { useTranslation } from "react-i18next";
import {
  type TKnowledgeGraphCredentialChoice,
  knowledgeGraphKeys,
  listKnowledgeGraphCredentialOptions,
} from "../lib/api-client";
import { KnowledgeGraphSelectionPicker } from "./selection-picker";

export const KnowledgeGraphCredentialPicker = ({
  organizationId,
  disabled,
  onReview,
}: Readonly<{
  organizationId: string;
  disabled: boolean;
  onReview: (target: TKnowledgeGraphCredentialChoice) => void;
}>) => {
  const { t } = useTranslation();
  return (
    <KnowledgeGraphSelectionPicker<TKnowledgeGraphCredentialChoice["type"]>
      types={[
        { value: "apiKey", label: t("knowledge_graphs.api_key") },
        { value: "mcpGrant", label: t("knowledge_graphs.mcp_connection") },
      ]}
      labels={{
        type: t("knowledge_graphs.credential_type"),
        search: t("knowledge_graphs.search_credentials"),
        empty: t("knowledge_graphs.no_credentials"),
        selection: t("knowledge_graphs.select_credential"),
        review: t("knowledge_graphs.edit_credential"),
      }}
      disabled={disabled}
      queryKey={({ type, search, after }) =>
        knowledgeGraphKeys.credentialOptions(organizationId, type, search, after)
      }
      load={({ type, search, after }, signal) =>
        listKnowledgeGraphCredentialOptions(organizationId, type, search, after, signal)
      }
      onReview={onReview}
    />
  );
};
