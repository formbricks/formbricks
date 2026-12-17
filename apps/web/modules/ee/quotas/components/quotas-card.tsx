"use client";

import { TFunction } from "i18next";
import { PieChartIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TSurveyQuota, TSurveyQuotaInput } from "@formbricks/types/quota";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { createQuota, deleteQuota, getQuotaResponseCount } from "@/modules/ee/quotas/lib/api-client";
import { Button } from "@/modules/ui/components/button";
import { ConfirmationModal } from "@/modules/ui/components/confirmation-modal";
import { DeleteDialog } from "@/modules/ui/components/delete-dialog";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { QuotaList } from "./quota-list";
import { QuotaModal } from "./quota-modal";

interface QuotasCardProps {
  readonly localSurvey: TSurvey;
  readonly quotas: TSurveyQuota[];
  readonly hasResponses: boolean;
}

const AddQuotaButton = ({
  setIsQuotaModalOpen,
  setActiveQuota,
  t,
  hasResponses,
  setOpenCreateQuotaConfirmationModal,
}: {
  readonly setIsQuotaModalOpen: (open: boolean) => void;
  readonly setActiveQuota: (quota: TSurveyQuota | null) => void;
  readonly t: TFunction;
  readonly hasResponses: boolean;
  readonly setOpenCreateQuotaConfirmationModal: (open: boolean) => void;
}) => {
  return (
    <Button
      variant="secondary"
      size="sm"
      onClick={() => {
        if (hasResponses) {
          setOpenCreateQuotaConfirmationModal(true);
        } else {
          setIsQuotaModalOpen(true);
          setActiveQuota(null);
        }
      }}>
      {t("workspace.surveys.edit.quotas.add_quota")}
    </Button>
  );
};

export const QuotasCard = ({ localSurvey, quotas, hasResponses }: QuotasCardProps) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [isQuotaModalOpen, setIsQuotaModalOpen] = useState(false);
  const [activeQuota, setActiveQuota] = useState<TSurveyQuota | null>(null);
  const [quotaToDelete, setQuotaToDelete] = useState<TSurveyQuota | null>(null);
  const [quotaResponseCount, setQuotaResponseCount] = useState(0);
  const [isDeletingQuota, setIsDeletingQuota] = useState(false);
  const [openCreateQuotaConfirmationModal, setOpenCreateQuotaConfirmationModal] = useState(false);
  const router = useRouter();

  const handleQuotaDelete = async (quotaId: string) => {
    setIsDeletingQuota(true);
    try {
      await deleteQuota(quotaId);
      toast.success(t("workspace.surveys.edit.quotas.quota_deleted_successfull_toast"));
      // Clear activeQuota if we're deleting the currently active quota
      if (activeQuota?.id === quotaId) {
        setActiveQuota(null);
      }
      router.refresh();
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
    setQuotaToDelete(null);
    setIsDeletingQuota(false);
    setActiveQuota(null);
    setQuotaResponseCount(0);
    setIsQuotaModalOpen(false);
  };

  const duplicateQuota = async (quota: TSurveyQuota) => {
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = quota;
    const quotaInput: TSurveyQuotaInput = {
      ...rest,
      name: `${quota.name} (Copy)`,
    };
    try {
      await createQuota(quotaInput);
      toast.success(t("workspace.surveys.edit.quotas.quota_duplicated_successfull_toast"));
      router.refresh();
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }
  };

  const openEditQuotaModal = async (quota: TSurveyQuota) => {
    try {
      const { count } = await getQuotaResponseCount(quota.id);
      setQuotaResponseCount(count);
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      return;
    }
    setActiveQuota(quota);
    setIsQuotaModalOpen(true);
  };

  const hasQuotas = quotas.length > 0;

  return (
    <>
      <EditorPanel
        title={t("common.quotas")}
        icon={PieChartIcon}
        open={open}
        onOpenChange={setOpen}
        triggerId="quotasCardTrigger"
        summary={
          hasQuotas
            ? t("workspace.surveys.edit.card_summary.quotas", { count: quotas.length })
            : t("workspace.surveys.edit.card_summary.no_quotas")
        }
        description={t("common.quotas_description")}>
        {hasQuotas && (
          <QuotaList
            quotas={quotas}
            onEdit={openEditQuotaModal}
            deleteQuota={setQuotaToDelete}
            duplicateQuota={duplicateQuota}
          />
        )}
        <div>
          <AddQuotaButton
            setIsQuotaModalOpen={setIsQuotaModalOpen}
            setActiveQuota={setActiveQuota}
            t={t}
            hasResponses={hasResponses}
            setOpenCreateQuotaConfirmationModal={setOpenCreateQuotaConfirmationModal}
          />
        </div>
      </EditorPanel>

      <QuotaModal
        open={isQuotaModalOpen}
        onOpenChange={setIsQuotaModalOpen}
        survey={localSurvey}
        quota={activeQuota}
        setQuotaToDelete={setQuotaToDelete}
        duplicateQuota={duplicateQuota}
        onClose={() => {
          setIsQuotaModalOpen(false);
          setActiveQuota(null);
          setQuotaResponseCount(0);
        }}
        hasResponses={hasResponses}
        quotaResponseCount={quotaResponseCount}
      />
      <DeleteDialog
        open={!!quotaToDelete}
        setOpen={(isOpen) => !isOpen && setQuotaToDelete(null)}
        deleteWhat={t("common.mid_sentence.quota")}
        text={t("workspace.surveys.edit.quotas.delete_quota_confirmation_text", {
          quotaName: `"${quotaToDelete?.name}"`,
        })}
        onDelete={() => quotaToDelete && handleQuotaDelete(quotaToDelete.id)}
        isDeleting={isDeletingQuota}
      />
      <ConfirmationModal
        title={t("workspace.surveys.edit.quotas.create_quota_for_public_survey")}
        description={t("workspace.surveys.edit.quotas.create_quota_for_public_survey_description")}
        body={t("workspace.surveys.edit.quotas.create_quota_for_public_survey_text")}
        open={openCreateQuotaConfirmationModal}
        setOpen={setOpenCreateQuotaConfirmationModal}
        onConfirm={() => {
          setOpenCreateQuotaConfirmationModal(false);
          setIsQuotaModalOpen(true);
          setActiveQuota(null);
          setQuotaResponseCount(0);
        }}
        buttonVariant="default"
        buttonText={t("common.continue")}
      />
    </>
  );
};
