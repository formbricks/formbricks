"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Ref, useImperativeHandle, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { topicKeys } from "@/modules/ee/unify-feedback/topics-subtopics/hooks/use-topics";
import {
  readTopicAutomation,
  setTopicAutomation,
} from "@/modules/ee/unify-feedback/topics-subtopics/lib/topics-api-client";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { FormLabel } from "@/modules/ui/components/form";

export type TTopicTaxonomySettingsHandle = {
  /** Saves the switch, if changed. `false` when it failed; the section has already said why. */
  save: () => Promise<boolean>;
};

interface TopicTaxonomySettingsSectionProps {
  datasetId: string;
  /** A workspace the dataset is assigned to; Topics are read and written through it. */
  workspaceId: string;
  canEdit: boolean;
  /** The organization's AI tools are on. Off: the switch can still turn automation off, never on. */
  canEnable: boolean;
  ref?: Ref<TTopicTaxonomySettingsHandle>;
}

/** Dataset-level Topic settings, edited here and saved with the dataset settings dialog's Save. */
export const TopicTaxonomySettingsSection = ({
  datasetId,
  workspaceId,
  canEdit,
  canEnable,
  ref,
}: Readonly<TopicTaxonomySettingsSectionProps>) => {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const scope = useMemo(() => ({ workspaceId, datasetId }), [workspaceId, datasetId]);
  const automation = useQuery({
    queryKey: topicKeys.automation(scope),
    queryFn: ({ signal }) => readTopicAutomation(scope, signal),
  });
  const [draft, setDraft] = useState<boolean | null>(null);
  const enabled = draft ?? automation.data?.enabled ?? false;

  useImperativeHandle(
    ref,
    () => ({
      save: async () => {
        if (draft === null || !automation.data || draft === automation.data.enabled) return true;
        try {
          const saved = await setTopicAutomation(scope, draft, automation.data.updatedAt);
          // Cached at once: if the dataset save after this one fails, a retry compares against what the
          // server now has and sends its current token.
          queryClient.setQueryData(topicKeys.automation(scope), saved);
          return true;
        } catch (error) {
          toast.error(getV3ApiErrorMessage(error, t("workspace.unify.topic_management.automation_failed")));
          return false;
        }
      },
    }),
    [draft, automation.data, scope, t, queryClient]
  );

  return (
    <div className="space-y-2">
      <FormLabel>{t("workspace.settings.feedback_directories.topic_taxonomy_settings")}</FormLabel>
      <AdvancedOptionToggle
        htmlId={`topic-automation-${datasetId}`}
        isChecked={enabled}
        onToggle={setDraft}
        disabled={!canEdit || !automation.isSuccess || (!canEnable && !enabled)}
        title={t("workspace.unify.topic_management.automation")}
        description={
          automation.isError
            ? t("workspace.unify.topic_management.automation_failed")
            : t("workspace.unify.topic_management.automation_description")
        }
        customContainerClass="px-0 py-0"
      />
    </div>
  );
};
