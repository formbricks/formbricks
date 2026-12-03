"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { TLogo } from "@formbricks/types/styling";
import { type TLogoAlign, getLogoRowClassName } from "@/modules/brand-kits/lib/logo-placement";
import { ClientLogo } from "@/modules/ui/components/client-logo";

const CARDLESS_PREVIEW_LOGO_SLOT_ID = "formbricks-cardless-preview-logo-slot";

interface CardlessPreviewLogoProps {
  workspaceLogo: TLogo | null | undefined;
  surveyLogo?: TLogo | null;
  mountKey?: string | number;
  previewSurvey?: boolean;
  /** The brand kit's logo placement along the row (ENG-7668). */
  align?: TLogoAlign;
}

export const CardlessPreviewLogo = ({
  workspaceLogo,
  surveyLogo,
  mountKey,
  previewSurvey = true,
  align = "start",
}: Readonly<CardlessPreviewLogoProps>) => {
  const [mountNode, setMountNode] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const findSlot = () => document.getElementById(CARDLESS_PREVIEW_LOGO_SLOT_ID);

    const updateMountNode = () => {
      const slot = findSlot();
      setMountNode(slot);
    };

    updateMountNode();

    const observer = new MutationObserver(updateMountNode);
    const root = document.getElementById("survey-preview") ?? document.body;
    observer.observe(root, { childList: true, subtree: true });

    return () => observer.disconnect();
  }, [mountKey]);

  if (!mountNode) {
    return null;
  }

  const content = (
    <ClientLogo
      workspaceLogo={workspaceLogo}
      surveyLogo={surveyLogo}
      previewSurvey={previewSurvey}
      position="inline"
    />
  );

  // Top left keeps the row exactly as it always was; the other placements align the logo in it.
  return createPortal(
    align === "start" ? content : <div className={getLogoRowClassName(align)}>{content}</div>,
    mountNode
  );
};
