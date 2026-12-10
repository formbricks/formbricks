"use client";

import { useCallback, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TLogo, TWorkspaceStyling } from "@formbricks/types/workspace";
import {
  BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH,
  type TBrandKitEmail,
  type TBrandKitEmailDraft,
} from "../email-style";
import type { TBrandKitEmailPreview } from "../lib/api-client";
import { getEmailStyleChange, settleDraft } from "../lib/editor-save";
import { INITIAL_OPEN_EMAIL_PANELS, type TEmailPanelId } from "../lib/email-tab";
import { useBrandKitEmailPreview } from "./use-brand-kit-email-preview";

/** Two email styles are the same when a save would send none of their fields. */
const isSameEmail = (a: TBrandKitEmail, b: TBrandKitEmail) => getEmailStyleChange(a, b) === undefined;

/**
 * The kit editor's Email tab (ENG-7914): the email style draft, its panels, the footer's visible length, and
 * the preview of the whole unsaved draft (the survey look the email follows too). A failed render keeps
 * the last rendered email's subject and inherited colors, so untouched fields keep showing what they
 * follow. The editor asks `blocksSave` before a save and calls `settleSaved` after one.
 */
export const useBrandKitEmailTab = ({
  organizationId,
  brandKitId,
  initialEmail,
  styling,
  logo,
  isShown,
  show,
}: Readonly<{
  organizationId: string;
  brandKitId: string;
  initialEmail: TBrandKitEmail;
  /** The unsaved survey look, which unset email fields follow. */
  styling: TWorkspaceStyling;
  logo: TLogo | null;
  /** Whether the Email tab is shown: the preview renders only then. */
  isShown: boolean;
  /** Switch to the Email tab. */
  show: () => void;
}>) => {
  const { t } = useTranslation();
  const [email, setEmail] = useState<TBrandKitEmail>(initialEmail);
  // The footer's visible-text count, as its editor reports it; kept while the Email tab is not shown.
  const [footerLength, setFooterLength] = useState(0);
  const [openPanels, setOpenPanels] = useState(INITIAL_OPEN_EMAIL_PANELS);
  const setPanelOpen = useCallback((id: TEmailPanelId, open: boolean) => {
    setOpenPanels((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const draft: TBrandKitEmailDraft = { styling, logo, email };
  const preview = useBrandKitEmailPreview({ organizationId, brandKitId, draft, enabled: isShown });
  // A failed render has no data; the last rendered email still says what unset fields follow.
  const [lastRendered, setLastRendered] = useState<TBrandKitEmailPreview | undefined>(preview.data);
  if (preview.data && preview.data !== lastRendered) setLastRendered(preview.data);
  const rendered = preview.data ?? lastRendered;

  /** A footer over its limit blocks a save: the tab shows it, opened, and says why nothing is saved. */
  const blocksSave = (): boolean => {
    if (footerLength <= BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH) return false;
    show();
    setPanelOpen("footer", true);
    toast.error(
      t("workspace.settings.brand_kits.editor.email_footer_too_long", {
        max: BRAND_KIT_EMAIL_FOOTER_TEXT_MAX_LENGTH,
      })
    );
    return true;
  };

  /** After a save: the draft takes what was saved, unless it was edited while the save was pending. */
  const settleSaved = (submitted: TBrandKitEmail, saved: TBrandKitEmail) =>
    setEmail((current) => settleDraft(current, submitted, saved, isSameEmail));

  return {
    email,
    setEmail,
    setFooterLength,
    openPanels,
    setPanelOpen,
    draft,
    preview,
    /** The last rendered email: its subject and the colors unset fields follow. */
    rendered,
    blocksSave,
    settleSaved,
  };
};
