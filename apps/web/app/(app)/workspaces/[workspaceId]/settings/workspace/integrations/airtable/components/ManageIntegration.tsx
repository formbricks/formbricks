"use client";

import { RefreshCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TIntegrationItem } from "@formbricks/types/integration";
import { TIntegrationAirtable } from "@formbricks/types/integration/airtable";
import { TSurvey } from "@formbricks/types/surveys/types";
import { TUserLocale } from "@formbricks/types/user";
import { AddIntegrationModal } from "@/app/(app)/workspaces/[workspaceId]/settings/workspace/integrations/airtable/components/AddIntegrationModal";
import { disconnectIntegration } from "@/app/(app)/workspaces/[workspaceId]/settings/workspace/integrations/lib/api-client";
import { timeSince } from "@/lib/time";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { RestrictedSurveyHint } from "@/modules/survey/visibility/components/restricted-survey-hint";
import { hasRestrictedAttachedSurvey } from "@/modules/survey/visibility/lib/outbound";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import { EmptyState } from "@/modules/ui/components/empty-state";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/modules/ui/components/tooltip";
import { IntegrationModalInputs } from "../lib/types";

interface ManageIntegrationProps {
  airtableIntegration: TIntegrationAirtable;
  workspaceId: string;
  setIsConnected: (data: boolean) => void;
  surveys: TSurvey[];
  surveyVisibilityEnabled: boolean;
  airtableArray: TIntegrationItem[];
  locale: TUserLocale;
  showReconnectButton: boolean;
  handleAirtableAuthorization: () => Promise<void>;
}

export const ManageIntegration = ({
  airtableIntegration,
  workspaceId,
  setIsConnected,
  surveys,
  surveyVisibilityEnabled,
  airtableArray,
  showReconnectButton,
  handleAirtableAuthorization,
  locale,
}: Readonly<ManageIntegrationProps>) => {
  const { t } = useTranslation();

  const tableHeaders = [
    t("common.survey"),
    t("workspace.integrations.airtable.table_name"),
    t("common.questions"),
    t("common.updated_at"),
  ];
  const [isDeleting, setisDeleting] = useState(false);
  const [isDeleteIntegrationModalOpen, setIsDeleteIntegrationModalOpen] = useState(false);
  const [defaultValues, setDefaultValues] = useState<(IntegrationModalInputs & { index: number }) | null>(
    null
  );
  const [isModalOpen, setIsModalOpen] = useState(false);

  const integrationData = airtableIntegration?.config?.data ?? [];

  const handleDeleteIntegration = async () => {
    setisDeleting(true);

    try {
      await disconnectIntegration(airtableIntegration.workspaceId, airtableIntegration.type);
      toast.success(t("workspace.integrations.integration_removed_successfully"));
      setIsConnected(false);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }

    setisDeleting(false);
    setIsDeleteIntegrationModalOpen(false);
  };

  const handleModal = (val: boolean) => {
    setIsModalOpen(val);
  };

  const data = defaultValues
    ? { isEditMode: true as const, defaultData: defaultValues }
    : { isEditMode: false as const };
  return (
    <div className="mt-6 flex w-full flex-col items-center justify-center p-6">
      {showReconnectButton && (
        <Alert variant="warning" size="small" className="mb-4 w-full" alertRole="status">
          <AlertDescription>{t("workspace.integrations.reconnect_button_description")}</AlertDescription>
          <AlertButton onClick={handleAirtableAuthorization}>
            {t("workspace.integrations.reconnect_button")}
          </AlertButton>
        </Alert>
      )}
      <div className="flex w-full justify-end gap-x-2">
        <div className="mr-6 flex items-center">
          <span className="mr-4 size-4 rounded-full bg-green-600"></span>
          <span className="text-slate-500">
            {t("workspace.integrations.connected_with_email", {
              email: airtableIntegration.config.email,
            })}
          </span>
        </div>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="outline" onClick={handleAirtableAuthorization}>
                <RefreshCcwIcon className="mr-2 size-4" />
                {t("workspace.integrations.reconnect_button")}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{t("workspace.integrations.reconnect_button_tooltip")}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <Button
          onClick={() => {
            setDefaultValues(null);
            handleModal(true);
          }}>
          {t("workspace.integrations.airtable.link_new_table")}
        </Button>
      </div>

      {integrationData.length ? (
        <div className="mt-6 w-full rounded-lg border border-slate-200">
          <div className="grid h-12 grid-cols-8 content-center rounded-lg bg-slate-100 text-left text-sm font-semibold text-slate-900">
            {tableHeaders.map((header) => (
              <div key={header} className={`col-span-2 hidden text-center sm:block`}>
                {header}
              </div>
            ))}
          </div>

          {integrationData.map((integrationItem, index) => (
            <button
              type="button"
              key={`${index}-${integrationItem.baseId}-${integrationItem.tableId}-${integrationItem.surveyId}`}
              className="grid h-16 w-full grid-cols-8 content-center rounded-lg p-2 hover:bg-slate-100"
              onClick={() => {
                setDefaultValues({
                  base: integrationItem.baseId,
                  elements: integrationItem.elementIds,
                  survey: integrationItem.surveyId,
                  table: integrationItem.tableId,
                  includeVariables: !!integrationItem.includeVariables,
                  includeHiddenFields: !!integrationItem.includeHiddenFields,
                  includeMetadata: !!integrationItem.includeMetadata,
                  includeCreatedAt: !!integrationItem.includeCreatedAt,
                  includeContactAttributes: !!integrationItem.includeContactAttributes,
                  index,
                });
                setIsModalOpen(true);
              }}>
              <div className="col-span-2 flex items-center justify-center gap-x-2 text-center">
                {integrationItem.surveyName}
                {hasRestrictedAttachedSurvey(
                  surveyVisibilityEnabled,
                  [integrationItem.surveyId],
                  surveys
                ) && <RestrictedSurveyHint kind="paused" />}
              </div>
              <div className="col-span-2 text-center">{integrationItem.tableName}</div>
              <div className="col-span-2 text-center">{integrationItem.elements}</div>
              <div className="col-span-2 text-center">
                {timeSince(integrationItem.createdAt.toString(), locale)}
              </div>
            </button>
          ))}
        </div>
      ) : (
        <div className="mt-4 w-full">
          <EmptyState text={t("workspace.integrations.airtable.no_integrations_yet")} />
        </div>
      )}

      <Button variant="ghost" onClick={() => setIsDeleteIntegrationModalOpen(true)} className="mt-4">
        <Trash2Icon />
        {t("workspace.integrations.delete_integration")}
      </Button>

      <DeleteDialog
        open={isDeleteIntegrationModalOpen}
        setOpen={setIsDeleteIntegrationModalOpen}
        deleteWhat={t("workspace.integrations.airtable.airtable_integration")}
        onDelete={handleDeleteIntegration}
        text={t("workspace.integrations.delete_integration_confirmation")}
        isDeleting={isDeleting}
      />

      {isModalOpen && (
        <AddIntegrationModal
          airtableArray={airtableArray}
          open={isModalOpen}
          setOpenWithStates={handleModal}
          workspaceId={workspaceId}
          surveys={surveys}
          surveyVisibilityEnabled={surveyVisibilityEnabled}
          airtableIntegration={airtableIntegration}
          {...data}
        />
      )}
    </div>
  );
};
