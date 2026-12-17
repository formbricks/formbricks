"use client";

import { useTranslation } from "react-i18next";
import { ToastMessage } from "@/modules/ui/components/action-toast";

const FILE_UPLOADS_DOCS_URL = "https://formbricks.com/docs/self-hosting/configuration/file-uploads";

interface StorageNotConfiguredToastProps {
  variant?: "notConfigured" | "uploadUnavailable";
  /** The toast this sits in: following the link closes it. */
  toastId: string;
}

/**
 * Drawn inside the toast rather than passed as a string, because `showStorageNotConfiguredToast` is
 * called outside React and has no `t` of its own.
 */
export const StorageNotConfiguredToast = ({
  variant = "notConfigured",
  toastId,
}: Readonly<StorageNotConfiguredToastProps>) => {
  const { t } = useTranslation();

  return (
    <ToastMessage
      message={
        variant === "uploadUnavailable"
          ? t("common.file_upload_service_unavailable")
          : t("common.file_storage_not_set_up")
      }
      action={{ label: t("common.learn_more"), href: FILE_UPLOADS_DOCS_URL }}
      toastId={toastId}
    />
  );
};
