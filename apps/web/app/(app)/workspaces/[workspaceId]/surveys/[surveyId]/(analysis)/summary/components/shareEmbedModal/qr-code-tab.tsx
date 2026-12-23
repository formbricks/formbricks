"use client";

import { Download, LoaderCircle } from "lucide-react";
import QRCodeStyling from "qr-code-styling";
import { useEffect, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { logger } from "@formbricks/logger";
import { getQRCodeOptions } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/get-qr-code-options";
import { loggableError } from "@/lib/utils/loggable-error";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";

interface QRCodeTabProps {
  readonly surveyUrl: string;
}

export const QRCodeTab = ({ surveyUrl }: QRCodeTabProps) => {
  const { t } = useTranslation();
  const qrCodeRef = useRef<HTMLDivElement>(null);
  const qrInstance = useRef<QRCodeStyling | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);

  useEffect(() => {
    const generateQRCode = () => {
      try {
        setIsLoading(true);
        setHasError(false);

        qrInstance.current ??= new QRCodeStyling(getQRCodeOptions(184, 184));

        if (surveyUrl && qrInstance.current) {
          qrInstance.current.update({ data: surveyUrl });

          if (qrCodeRef.current) {
            qrCodeRef.current.innerHTML = "";
            qrInstance.current.append(qrCodeRef.current);
          }
        }
      } catch (error) {
        logger.error(loggableError(error), "Failed to generate QR code");
        setHasError(true);
      } finally {
        setIsLoading(false);
      }
    };

    if (surveyUrl) {
      generateQRCode();
    }

    return () => {
      const instance = qrInstance.current;
      if (instance) {
        qrInstance.current = null;
      }
    };
  }, [surveyUrl]);

  const downloadQRCode = () => {
    try {
      setIsDownloading(true);
      const downloadInstance = new QRCodeStyling(getQRCodeOptions(500, 500));
      downloadInstance.update({ data: surveyUrl });
      void downloadInstance.download({ name: "survey-qr-code", extension: "png" });
      toast.success(t("workspace.surveys.summary.qr_code_download_with_start_soon"));
    } catch (error) {
      logger.error(loggableError(error), "Failed to download QR code");
      toast.error(t("workspace.surveys.summary.qr_code_download_failed"));
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <>
      {isLoading && (
        <div className="flex flex-col items-center gap-2">
          <LoadingSpinner />
          <p className="text-sm text-slate-500">{t("workspace.surveys.summary.generating_qr_code")}</p>
        </div>
      )}

      {hasError && (
        <Alert variant="error">
          <AlertTitle>{t("common.something_went_wrong")}</AlertTitle>
          <AlertDescription>{t("workspace.surveys.summary.qr_code_generation_failed")}</AlertDescription>
        </Alert>
      )}

      {!isLoading && !hasError && (
        <div className="flex flex-col items-start justify-center gap-4">
          <div className="flex size-[184px] items-center justify-center overflow-hidden rounded-lg border bg-white">
            <div ref={qrCodeRef} className="h-full w-full" />
          </div>
          <Button
            onClick={downloadQRCode}
            data-testid="download-qr-code-button"
            disabled={!surveyUrl || isDownloading || hasError}
            className="flex items-center gap-2">
            {isDownloading
              ? t("workspace.surveys.summary.downloading_qr_code")
              : t("workspace.surveys.summary.download_qr_code")}
            {isDownloading ? (
              <LoaderCircle className="size-4 animate-spin" />
            ) : (
              <Download className="size-4" />
            )}
          </Button>
        </div>
      )}
    </>
  );
};
