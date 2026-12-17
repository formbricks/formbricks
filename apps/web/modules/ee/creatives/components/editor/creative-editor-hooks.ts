"use client";

import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { DEFAULT_CREATIVE_STYLE } from "@formbricks/creatives";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { useWorkspaceBrandKits } from "@/modules/brand-kits/hooks/use-workspace-brand-kits";
import type { TBrandKitLook } from "@/modules/brand-kits/lib/kit-look";
import { actionToast } from "@/modules/ui/components/action-toast";
import type { TDestinationSurveyOption } from "../../lib/destination-options";
import {
  destinationSurveyBrandKitQuery,
  destinationSurveyLanguagesQuery,
} from "../../lib/destination-survey-api";
import {
  type TCreativeEditorForm,
  type TCreativeResource,
  type TCreativeSaveIntent,
  buildCreativePatch,
  toCreativeEditorForm,
} from "../../lib/editor-form";
import { getPopupHeldSurveyId } from "../../lib/popup";
import { POPUP_MAX_TEXT_LENGTH, POPUP_MAX_TEXT_RUNS } from "../../lib/popup-limits";
import { readPopupStatuses } from "../../lib/popup-opener-api";
import type { TPublishIssue } from "../../lib/publish-check";
import { getPopupStates, toPopupStatuses } from "../../lib/save-status";
import { getCreativeStyle } from "../../lib/style";
import { type TCreativeStylingForm, toStyleSource, withTheme } from "../../lib/styling-form";
import type { TCreativeCustomCssConfig } from "./custom-css-panel";
import type { TPopupChoice, TPopupPickerContext } from "./on-click-fields";
import type { TPopupContentContext } from "./popup/popup-content";
import type { TCreativeActionOption } from "./settings-tab";

/** A Text's caps, as its issues name them. */
const TEXT_CAPS = { max: POPUP_MAX_TEXT_LENGTH, runs: POPUP_MAX_TEXT_RUNS };

/**
 * What the creative editor derives and says beside its form: the look it previews, the Destination survey
 * it shows facts of, a Pop-up's Content tab context, and the toasts after a check or a save. Kept apart
 * from `creative-editor.tsx`, which holds the state and the layout.
 */

/** What the editor page loads on the server for the editor. */
export type TCreativeEditorProps = {
  workspaceId: string;
  siteName: string;
  initialCreative: TCreativeResource;
  /** The survey the creative opens, read with it; the picker searches for any other. */
  linkedSurvey: TDestinationSurveyOption | null;
  /** The workspace's actions, for Show on: When an action fires. */
  actionOptions: TCreativeActionOption[];
  /**
   * The Workspace default kit's styling: what a creative that opens no survey starts from. One that opens a
   * survey starts from that survey's kit, never from the survey's own styling (ENG-7665).
   */
  defaultKitStyling: TWorkspaceStyling;
  /** The kit of the survey the creative opens on load, read with it, so the preview starts in its look. */
  linkedSurveyBrandKit: TBrandKitLook | null;
  customCss: TCreativeCustomCssConfig;
  /** The workspace's languages the Language tab offers (ENG-4003). */
  workspaceLanguageCodes: string[];
  /** Whether the workspace shows "Powered by Formbricks" on website surveys: a Pop-up's survey preview. */
  isInAppBrandingEnabled: boolean;
  /** Whether uploads can be stored: a Pop-up's images and Section photos. */
  isStorageConfigured: boolean;
  /** A member who can only read: everything shows, nothing saves (as for an archived creative). */
  isReadOnly: boolean;
};

/** Whether the form would change the stored creative if saved now. */
export const hasUnsavedChanges = (form: TCreativeEditorForm, creative: TCreativeResource): boolean =>
  JSON.stringify(buildCreativePatch(form, creative, "save")) !==
  JSON.stringify(buildCreativePatch(toCreativeEditorForm(creative), creative, "save"));

/**
 * The look the visitor gets, computed as the server computes it for the environment payload, and the
 * workspace look the Styling tab's fields fall back to. A Pop-up's look is its own (`usePopupEditorLook`),
 * so it takes the defaults here.
 */
export const getEditorStyles = (
  styling: TCreativeStylingForm | null,
  kitStyling: TWorkspaceStyling,
  previewCss: Parameters<typeof getCreativeStyle>[2]
) =>
  styling
    ? {
        style: getCreativeStyle(toStyleSource(styling), kitStyling, previewCss),
        workspaceStyle: getCreativeStyle(
          toStyleSource(withTheme(styling, { customStyles: false })),
          kitStyling
        ),
      }
    : { style: DEFAULT_CREATIVE_STYLE, workspaceStyle: DEFAULT_CREATIVE_STYLE };

/** What a Pop-up's Content tab needs beyond the form; read for Pop-ups only. */
export const usePopupContentContext = ({
  workspaceId,
  form,
  creative,
  isStorageConfigured,
}: {
  workspaceId: string;
  form: TCreativeEditorForm;
  creative: TCreativeResource;
  isStorageConfigured: boolean;
}): TPopupContentContext => {
  // The Pop-up's kit, for the warning on an Image that shows the kit's logo when the kit has none.
  const brandKitId = form.styling.type === "popup" ? (form.styling.brandKitId ?? null) : null;
  const { data: brandKits } = useWorkspaceBrandKits({ workspaceId, enabled: brandKitId !== null });
  const brandKit = brandKits?.find((kit) => kit.id === brandKitId);
  return {
    isStorageConfigured,
    brandKitLogoUrl: brandKit ? (brandKit.logo?.url ?? null) : undefined,
    storedHeldSurveyId: creative.type === "popup" ? getPopupHeldSurveyId(creative.content) : null,
  };
};

/**
 * The Destination survey the form picked, with its languages once read, and the kit styling the look
 * starts from: the picked survey's kit, read live so picking another survey changes it; until it loads,
 * and with a link or no Destination, the Workspace default kit (ENG-7665).
 */
export const usePickedSurvey = ({
  form,
  knownSurveys,
  linkedSurvey,
  linkedSurveyBrandKit,
  defaultKitStyling,
}: {
  form: TCreativeEditorForm;
  knownSurveys: ReadonlyMap<string, TDestinationSurveyOption>;
  linkedSurvey: TDestinationSurveyOption | null;
  linkedSurveyBrandKit: TBrandKitLook | null;
  defaultKitStyling: TWorkspaceStyling;
}) => {
  // A Pop-up's held survey is the one its languages are checked against; its Button opens the Destination.
  const heldSurveyId = form.content.type === "popup" ? getPopupHeldSurveyId(form.content) : null;
  const pickedSurveyId =
    heldSurveyId ?? (form.destination.type === "survey" ? form.destination.surveyId : null);
  // Its languages are read on their own, for the language warning (ENG-4003); unknown until then.
  const { data: pickedSurveyLanguages } = useQuery({
    ...destinationSurveyLanguagesQuery(pickedSurveyId ?? ""),
    enabled: pickedSurveyId !== null,
  });
  const { data: pickedSurveyBrandKit } = useQuery({
    ...destinationSurveyBrandKitQuery(pickedSurveyId ?? ""),
    enabled: pickedSurveyId !== null,
    initialData:
      pickedSurveyId !== null && pickedSurveyId === linkedSurvey?.id
        ? (linkedSurveyBrandKit ?? undefined)
        : undefined,
  });
  const kitStyling = (pickedSurveyId ? pickedSurveyBrandKit?.styling : undefined) ?? defaultKitStyling;
  const knownPickedSurvey = pickedSurveyId ? (knownSurveys.get(pickedSurveyId) ?? null) : null;
  const pickedSurvey =
    knownPickedSurvey && pickedSurveyLanguages
      ? { ...knownPickedSurvey, languages: pickedSurveyLanguages }
      : knownPickedSurvey;
  return { pickedSurvey, kitStyling };
};

/** The editor's toasts: the first issue a check found, a save's outcome, what a preview press would open. */
export const useCreativeEditorToasts = ({ onResume }: { onResume: () => void }) => {
  const { t } = useTranslation();

  const issueMessages: Record<TPublishIssue, string> = {
    name_missing: t("workspace.creatives.editor.issue_name_missing"),
    label_missing: t("workspace.creatives.editor.issue_label_missing"),
    message_missing: t("workspace.creatives.editor.issue_message_missing"),
    button_label_missing: t("workspace.creatives.editor.issue_button_label_missing"),
    survey_missing: t("workspace.creatives.editor.issue_survey_missing"),
    survey_not_allowed: t("workspace.creatives.editor.survey_not_allowed_note"),
    popup_missing: t("workspace.creatives.editor.issue_popup_missing"),
    link_invalid: t("workspace.creatives.editor.issue_link_invalid"),
    action_missing: t("workspace.creatives.editor.issue_action_missing"),
    condition_incomplete: t("workspace.creatives.editor.issue_condition_incomplete"),
    end_before_start: t("workspace.creatives.editor.end_before_start"),
    popup_content_missing: t("workspace.creatives.popup.issue_content_missing"),
    popup_name_missing: t("workspace.creatives.popup.issue_name_missing"),
    popup_survey_missing: t("workspace.creatives.popup.issue_survey_missing"),
    popup_survey_not_allowed: t("workspace.creatives.popup.issue_survey_not_allowed"),
    popup_image_missing: t("workspace.creatives.popup.issue_image_missing"),
    popup_button_label_missing: t("workspace.creatives.popup.issue_button_label_missing"),
    popup_text_too_long: t("workspace.creatives.popup.issue_text_too_long", TEXT_CAPS),
    popup_translation_too_long: t("workspace.creatives.popup.issue_translation_too_long", TEXT_CAPS),
  };

  // Someone else saved it (or its status changed) since this editor loaded it: the save would overwrite
  // what they did, so the server refused it. Reloading shows theirs; the edits here are lost.
  const changedSinceOpened = () =>
    actionToast.error(t("workspace.creatives.editor.changed_since_opened"), {
      id: "creative-changed-since-opened",
      duration: Infinity,
      action: { label: t("common.reload_page"), onClick: () => globalThis.location.reload() },
    });

  const saved = (intent: TCreativeSaveIntent, resource: TCreativeResource, keptPaused: boolean) => {
    // The save paused it rather than take it live; going live is the author's own step.
    if (keptPaused) {
      actionToast.success(t("workspace.creatives.editor.toast_saved_kept_paused"), {
        duration: 10000,
        action: { label: t("workspace.creatives.status_action_resume"), onClick: onResume },
      });
      return;
    }
    if (intent === "save") {
      toast.success(t("workspace.creatives.editor.toast_saved"));
      return;
    }
    const toasts: Partial<Record<TCreativeResource["displayStatus"], string>> = {
      active: t("workspace.creatives.editor.toast_live", { name: resource.name }),
      scheduled: t("workspace.creatives.editor.toast_scheduled", { name: resource.name }),
    };
    toast.success(
      toasts[resource.displayStatus] ??
        t("workspace.creatives.editor.toast_published", { name: resource.name })
    );
  };

  // On a site a press opens the Destination; here it says what it would open (a survey or a Pop-up by
  // its name, `openedName`).
  const previewActivated = (destination: TCreativeEditorForm["destination"], openedName: string | null) => {
    const url = destination.type === "link" ? destination.url.trim() : "";
    if (destination.type !== "link" && openedName) {
      toast(t("workspace.creatives.editor.preview_opens_survey", { name: openedName }));
    } else if (url) {
      toast(t("workspace.creatives.editor.preview_opens_link", { url }));
    } else {
      toast(t("workspace.creatives.editor.preview_no_action"));
    }
  };

  return { issueMessages, changedSinceOpened, saved, previewActivated };
};

/**
 * The Pop-ups an opener's On click picker offers and the editor remembers (the form keeps only the id):
 * the stored one, and each one picked since load with its name for the preview's toast and its status for
 * the picker. The Save rule (`save-status.ts`) reads their statuses fresh at Save (`readStates`).
 */
export const usePopupPicks = (creative: Pick<TCreativeResource, "destination">) => {
  const [picked, setPicked] = useState<ReadonlyMap<string, TPopupChoice>>(() => new Map());
  const linkedPopup =
    creative.destination?.type === "popup"
      ? { id: creative.destination.popupId, name: creative.destination.popupName }
      : null;
  const getName = (popupId: string | null): string | null => {
    if (!popupId) return null;
    return picked.get(popupId)?.name ?? (linkedPopup?.id === popupId ? linkedPopup.name : null);
  };
  const picker: TPopupPickerContext = {
    linkedPopup,
    getPickedPopup: (popupId) => picked.get(popupId) ?? null,
    onPickPopup: (popup) => setPicked((current) => new Map(current).set(popup.id, popup)),
  };
  /**
   * The statuses of the stored Pop-up and the one `destination` opens, read at Save: either may have
   * started or stopped since the editor loaded or picked it.
   */
  const readStates = (client: QueryClient, destination: TCreativeEditorForm["destination"]) => {
    const known = getPopupStates(creative, toPopupStatuses(picked));
    const popupIds = [linkedPopup?.id, destination.type === "popup" ? destination.popupId : null].filter(
      (id): id is string => typeof id === "string"
    );
    return popupIds.length === 0 ? Promise.resolve(known) : readPopupStatuses(client, popupIds, known);
  };
  return { picker, getName, readStates };
};
