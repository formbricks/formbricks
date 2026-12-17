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
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a new mount key is the trigger to look for the slot again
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

  // Every placement sits in the row, top left included: unwrapped, the logo's backdrop stretched across
  // the whole page as a white bar.
  return createPortal(<div className={getLogoRowClassName(align)}>{content}</div>, mountNode);
};
