"use client";

import { DownloadIcon } from "lucide-react";
import QRCodeStyling from "qr-code-styling";
import { useEffect, useRef } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { logger } from "@formbricks/logger";
import { loggableError } from "@/lib/utils/loggable-error";
import { Button } from "@/modules/ui/components/button";
import { getQRCodeFileName, getQRCodeOptions } from "../lib/qr-code";

const PREVIEW_SIZE = 184;
const DOWNLOAD_SIZE = 500;

/**
 * A QR code's preview (mock screen 9): the code, the link it opens and Download. It works on a draft too, so
 * the code can be printed before it's published; until then the link shows "not open yet".
 */
export const QrCodeCard = ({ link, name }: Readonly<{ link: string; name: string }>) => {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement>(null);

  // qr-code-styling draws into the DOM itself, so the code is redrawn whenever the link changes.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    try {
      const qrCode = new QRCodeStyling({ ...getQRCodeOptions(PREVIEW_SIZE, PREVIEW_SIZE), data: link });
      container.replaceChildren();
      qrCode.append(container);
    } catch (error) {
      logger.error(loggableError(error), "Failed to generate QR code");
    }
  }, [link]);

  const download = async () => {
    try {
      const qrCode = new QRCodeStyling({ ...getQRCodeOptions(DOWNLOAD_SIZE, DOWNLOAD_SIZE), data: link });
      await qrCode.download({ name: getQRCodeFileName(name), extension: "png" });
    } catch (error) {
      logger.error(loggableError(error), "Failed to download QR code");
      toast.error(t("workspace.surveys.distributions.qr_code.download_failed"));
    }
  };

  return (
    <section className="w-full max-w-md space-y-4 rounded-xl border border-slate-200 bg-white p-8 shadow-xs">
      <div className="flex justify-end">
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void download()}
          data-testid="download-qr-code-button">
          {t("workspace.surveys.distributions.qr_code.download")}
          <DownloadIcon />
        </Button>
      </div>
      <figure className="flex flex-col items-center justify-center gap-4">
        <div ref={containerRef} className="size-[184px] overflow-hidden rounded-lg border bg-white" />
        <figcaption className="max-w-full truncate text-xs text-slate-500" title={link}>
          {link}
        </figcaption>
      </figure>
    </section>
  );
};
