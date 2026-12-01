"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { TLogo } from "@formbricks/types/styling";
import { type TLogoAlign, getLogoRowClassName } from "@/modules/brand-kits/lib/logo-placement";
import { ClientLogo } from "@/modules/ui/components/client-logo";

const CARDLESS_PREVIEW_LOGO_SLOT_ID = "formbricks-cardless-preview-logo-slot";

interface CardlessPreviewLogoProps {
  workspaceLogo: TLogo | null | undefined;
  workspaceId: string;
  surveyLogo?: TLogo | null;
  mountKey?: string | number;
  onLogoClick?: () => void;
  previewSurvey?: boolean;
  /** The brand kit's logo placement along the row (ENG-7668). */
  align?: TLogoAlign;
}

export const CardlessPreviewLogo = ({
  workspaceLogo,
  workspaceId,
  surveyLogo,
  mountKey,
  onLogoClick,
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

  // When the logo is clickable, render it inside a button with a non-linked logo variant to avoid
  // nesting interactive elements and to keep the action keyboard-accessible.
  const content = onLogoClick ? (
    <button type="button" onClick={onLogoClick} className="cursor-pointer text-left">
      <ClientLogo
        workspaceLogo={workspaceLogo}
        workspaceId={workspaceId}
        surveyLogo={surveyLogo}
        previewSurvey={previewSurvey}
        position="inline"
        disableLinks
      />
    </button>
  ) : (
    <ClientLogo
      workspaceLogo={workspaceLogo}
      workspaceId={workspaceId}
      surveyLogo={surveyLogo}
      previewSurvey={previewSurvey}
      position="inline"
      disableLinks={!previewSurvey}
    />
  );

  // Top left keeps the row exactly as it always was; the other placements align the logo in it.
  return createPortal(
    align === "start" ? content : <div className={getLogoRowClassName(align)}>{content}</div>,
    mountNode
  );
};
