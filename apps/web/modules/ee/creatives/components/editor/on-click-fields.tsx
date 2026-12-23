"use client";

import { useQuery } from "@tanstack/react-query";
import { AlertTriangleIcon, LinkIcon, MessageCircleIcon, PanelTopIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TSurveyType } from "@formbricks/types/surveys/types";
import { cn } from "@/lib/cn";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription } from "@/modules/ui/components/alert";
import { Input } from "@/modules/ui/components/input";
import { InputCombobox, type TComboboxOption } from "@/modules/ui/components/input-combo-box";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import { getStatusBadge } from "@/modules/ui/components/survey-status-indicator";
import type { TDestinationSurveyOption } from "../../lib/destination-options";
import { DESTINATION_SURVEY_TYPES, destinationSurveySearchQuery } from "../../lib/destination-survey-api";
import type { TCreativeDisplayStatus } from "../../lib/display-status";
import type { TCreativeEditorForm } from "../../lib/editor-form";
import { popupOptionsQuery } from "../../lib/popup-opener-api";
import { type TPublishIssue, isValidLink } from "../../lib/publish-check";
import { getSurveyPickState, withPinnedSurveyOptions } from "../../lib/survey-picker";
import { CREATIVE_TYPE_ICONS } from "../creative-icons";
import { SurveyLanguageWarning } from "./survey-language-warning";

const SEARCH_DEBOUNCE_MS = 250;

/**
 * Searches the workspace's surveys on the server as the author types (`destination-survey-api.ts`): only
 * those the editor can read, none that can never be a Destination, and only `types`.
 */
export const SurveyPicker = ({
  id,
  "aria-describedby": ariaDescribedBy,
  workspaceId,
  survey,
  linkedSurvey,
  onChange,
  isInvalid,
  languages,
  types = DESTINATION_SURVEY_TYPES,
  hint = "opensAs",
}: Readonly<{
  /** The picker's id, for a label of the caller's; one of its own otherwise. */
  id?: string;
  "aria-describedby"?: string;
  workspaceId: string;
  /** The chosen survey, with its languages once read. */
  survey: TDestinationSurveyOption | null;
  /** The survey the stored creative opens, which stays listed and selectable whatever it became. */
  linkedSurvey: TDestinationSurveyOption | null;
  onChange: (survey: TDestinationSurveyOption) => void;
  isInvalid: boolean;
  languages: TCreativeEditorForm["languages"];
  types?: readonly TSurveyType[];
  /**
   * What the line under a chosen survey says: where a Destination survey opens, or nothing (a Pop-up's
   * Survey item says it in its own help).
   */
  hint?: "opensAs" | "none";
}>) => {
  const { t } = useTranslation();
  const ownId = useId();
  const pickerId = id ?? ownId;
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const {
    data: results = [],
    isFetching,
    isSuccess,
    isPlaceholderData,
    error,
  } = useQuery(destinationSurveySearchQuery({ workspaceId, search: debouncedSearch, types }));
  const surveyOptions = withPinnedSurveyOptions(results, [survey, linkedSurvey]);
  const badgeText = {
    restricted: t("workspace.surveys.visibility.restricted"),
    notAllowed: t("workspace.creatives.editor.survey_not_allowed"),
  };
  const comboboxOptions = surveyOptions.map((option): TComboboxOption => {
    const { disabled, badge } = getSurveyPickState(option, linkedSurvey?.id ?? null);
    return {
      value: option.id,
      label: option.name,
      icon: option.type === "app" ? MessageCircleIcon : LinkIcon,
      disabled,
      ...(badge && { meta: { badge: badgeText[badge] } }),
    };
  });
  const getEmptyText = () => {
    if (error) return getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"));
    if (isFetching) return t("common.loading");
    return t("common.no_surveys_found");
  };

  // Nothing at all to open, not a search that matched nothing.
  if (isSuccess && !isPlaceholderData && debouncedSearch === "" && surveyOptions.length === 0) {
    return (
      <p className="text-xs text-slate-500">
        {types.includes("link")
          ? t("workspace.creatives.editor.no_surveys")
          : t("workspace.creatives.popup.no_intercept_surveys")}
      </p>
    );
  }

  return (
    <>
      <InputCombobox
        id={pickerId}
        aria-label={t("workspace.creatives.editor.choose_survey")}
        aria-invalid={isInvalid || undefined}
        aria-describedby={ariaDescribedBy}
        searchPlaceholder={t("workspace.creatives.editor.search_surveys")}
        placeholder={t("workspace.creatives.editor.choose_survey")}
        options={comboboxOptions}
        value={survey?.id ?? null}
        onChangeValue={(value) => {
          const picked = surveyOptions.find((option) => option.id === value);
          if (picked) onChange(picked);
        }}
        onSearchChange={setSearch}
        emptyDropdownText={getEmptyText()}
        showCheckIcon
        iconClassName="size-4 shrink-0 text-slate-500"
        comboboxClasses={cn("max-w-none bg-white", isInvalid && "border-red-500")}
      />
      {/* A disabled item takes no pointer events, so the reason is said once, under the picker. */}
      {comboboxOptions.some((option) => option.disabled) && (
        <p className="text-xs text-slate-500">{t("workspace.creatives.editor.restricted_surveys_note")}</p>
      )}
      {survey && hint === "opensAs" && (
        <p className="flex items-center gap-1.5 text-xs text-slate-500">
          <PanelTopIcon className="size-3.5" aria-hidden="true" />
          {survey.type === "app"
            ? t("workspace.creatives.editor.app_survey_opens_as_popup")
            : t("workspace.creatives.editor.link_survey_opens_in_tab")}
        </p>
      )}
      {survey?.notAllowed && (
        <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          <AlertTriangleIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {t("workspace.creatives.editor.survey_not_allowed_note")}
        </p>
      )}
      {survey && survey.status !== "inProgress" && (
        <p className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <AlertTriangleIcon className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          {t("workspace.creatives.editor.survey_not_running")}
        </p>
      )}
      <SurveyLanguageWarning languages={languages} survey={survey} />
    </>
  );
};

/**
 * The link Destination field. A typed link is checked as it changes, so a host that can't be opened
 * (`https://example.`) shows its error before Save; an empty one is only flagged by Save/Publish.
 */
const LinkInput = ({
  url,
  isFlagged,
  onChange,
}: Readonly<{ url: string; isFlagged: boolean; onChange: (url: string) => void }>) => {
  const { t } = useTranslation();
  const errorId = useId();
  const showError = isFlagged || (url.trim() !== "" && !isValidLink(url));
  return (
    <div className="space-y-1.5">
      <Input
        type="url"
        inputMode="url"
        className="bg-white"
        aria-label={t("common.url")}
        isInvalid={showError}
        aria-invalid={showError || undefined}
        aria-describedby={showError ? errorId : undefined}
        placeholder="https://example.com"
        maxLength={2048}
        value={url}
        onChange={(event) => onChange(event.target.value)}
      />
      {showError && (
        <p id={errorId} className="text-xs text-error">
          {t("workspace.creatives.editor.issue_link_invalid")}
        </p>
      )}
    </div>
  );
};

/** A Pop-up as the On click panel names it, with its status when the search listed it. */
export type TPopupChoice = { id: string; name: string; status?: TCreativeDisplayStatus };

/** What the Pop-up picker reads and reports, passed down from the editor. */
export type TPopupPickerContext = {
  /** The Pop-up the stored creative opens, kept listed whatever the search shows. */
  linkedPopup: TPopupChoice | null;
  /** A Pop-up picked since load, by id: the editor keeps it, so it stays listed across tab switches. */
  getPickedPopup: (popupId: string) => TPopupChoice | null;
  /** Remembers a picked Pop-up's name and status; the form keeps only its id. */
  onPickPopup: (popup: TPopupChoice) => void;
};

/**
 * Searches the workspace's Pop-ups (not archived) on the server as the author types, each with its
 * status: a creative that opens a Pop-up shows only while that Pop-up is Active.
 */
const PopupPicker = ({
  workspaceId,
  popupId,
  linkedPopup,
  getPickedPopup,
  onChange,
  isInvalid,
}: Readonly<{
  workspaceId: string;
  popupId: string | null;
  linkedPopup: TPopupChoice | null;
  getPickedPopup: TPopupPickerContext["getPickedPopup"];
  onChange: (popup: TPopupChoice) => void;
  isInvalid: boolean;
}>) => {
  const { t } = useTranslation();
  const pickerId = useId();
  const [search, setSearch] = useState("");
  const debouncedSearch = useDebouncedValue(search.trim(), SEARCH_DEBOUNCE_MS);
  const {
    data: results = [],
    isFetching,
    isSuccess,
    isPlaceholderData,
    error,
  } = useQuery(popupOptionsQuery({ workspaceId, search: debouncedSearch }));
  const toOption = ({ id, name, status }: TPopupChoice): TComboboxOption => ({
    value: id,
    label: name,
    icon: CREATIVE_TYPE_ICONS.popup,
    ...(status && { meta: { badge: getStatusBadge(status, t).label } }),
  });
  const options = results.map(({ id, name, state }) => toOption({ id, name, status: state.status }));
  const isListed = (id: string) => options.some(({ value }) => value === id);
  // The Pop-up picked earlier, kept by the editor with its status: a later search that leaves it out, or
  // a tab switch that drew this picker anew, still lists it.
  const pickedEarlier = popupId ? getPickedPopup(popupId) : null;
  if (pickedEarlier && !isListed(pickedEarlier.id)) options.push(toOption(pickedEarlier));
  // The stored Pop-up stays selectable while a search leaves it out.
  if (linkedPopup && !isListed(linkedPopup.id)) options.push(toOption(linkedPopup));
  const pickedStatus = results.find(({ id }) => id === popupId)?.state.status ?? pickedEarlier?.status;
  const getEmptyText = () => {
    if (error) return getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again"));
    if (isFetching) return t("common.loading");
    return t("workspace.creatives.editor.no_popups_found");
  };

  if (isSuccess && !isPlaceholderData && debouncedSearch === "" && options.length === 0) {
    return <p className="text-xs text-slate-500">{t("workspace.creatives.editor.no_popups")}</p>;
  }

  return (
    <>
      <InputCombobox
        id={pickerId}
        aria-label={t("workspace.creatives.editor.choose_popup")}
        aria-invalid={isInvalid || undefined}
        searchPlaceholder={t("workspace.creatives.editor.search_popups")}
        placeholder={t("workspace.creatives.editor.choose_popup")}
        options={options}
        value={popupId}
        onChangeValue={(value, option) => {
          if (typeof value !== "string" || !option) return;
          const result = results.find(({ id }) => id === value);
          onChange({ id: value, name: option.label, status: result?.state.status });
        }}
        onSearchChange={setSearch}
        emptyDropdownText={getEmptyText()}
        showCheckIcon
        iconClassName="size-4 shrink-0 text-slate-500"
        comboboxClasses={cn("max-w-none bg-white", isInvalid && "border-red-500")}
      />
      {pickedStatus && pickedStatus !== "active" && (
        <Alert variant="warning" size="small" alertRole="status">
          <AlertDescription className="whitespace-normal">
            {t("workspace.creatives.editor.popup_not_active")}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
};

/** What the survey pickers read and report, passed down from the editor. */
export type TSurveyPickerContext = {
  workspaceId: string;
  /** The chosen Destination survey, with its languages once read. */
  pickedSurvey: TDestinationSurveyOption | null;
  /** The survey the stored creative opens, which stays selectable whatever its visibility. */
  linkedSurvey: TDestinationSurveyOption | null;
  /** Every survey the editor has seen (loaded with the creative, or picked since), by id. */
  getKnownSurvey: (surveyId: string) => TDestinationSurveyOption | null;
  /** Remembers a picked survey's facts; the form keeps only its id. */
  onPickSurvey: (survey: TDestinationSurveyOption) => void;
};

/**
 * What pressing the creative opens: a survey, a link or, for a Feedback button and a Banner, a Pop-up.
 * The Feedback button's and Banner's On click panel, and a Pop-up Button's row (no Pop-up: a Pop-up
 * never opens another), show it.
 */
export const OnClickChoices = ({
  destination,
  languages,
  onChange,
  surveyPicker,
  issues,
  popupPicker = null,
}: Readonly<{
  destination: TCreativeEditorForm["destination"];
  languages: TCreativeEditorForm["languages"];
  onChange: (destination: TCreativeEditorForm["destination"]) => void;
  surveyPicker: TSurveyPickerContext;
  issues: readonly TPublishIssue[];
  /** Offers the Pop-up choice; `null` for a Pop-up's own Button. */
  popupPicker?: TPopupPickerContext | null;
}>) => {
  const { t } = useTranslation();
  const ids = useId();

  const cardClass = (isSelected: boolean) =>
    cn(
      "flex gap-3 rounded-lg border p-4 transition-colors",
      isSelected ? "border-slate-900 bg-slate-50/60" : "border-slate-200 hover:border-slate-300"
    );

  return (
    <RadioGroup
      aria-label={t("workspace.creatives.editor.on_click")}
      value={destination.type}
      onValueChange={(type) => {
        if (type === "link") onChange({ type: "link", url: "" });
        else if (type === "popup") onChange({ type: "popup", popupId: popupPicker?.linkedPopup?.id ?? null });
        else onChange({ type: "survey", surveyId: null });
      }}
      className="gap-y-3">
      <div className={cardClass(destination.type === "survey")}>
        <RadioGroupItem value="survey" id={`${ids}-survey`} className="mt-0.5" />
        <div className="min-w-0 flex-1 space-y-3">
          <label htmlFor={`${ids}-survey`} className="block cursor-pointer space-y-0.5">
            <span className="block text-sm font-medium text-slate-900">
              {t("workspace.creatives.editor.open_survey")}
            </span>
            <span className="block text-xs text-slate-500">
              {t("workspace.creatives.editor.open_survey_description")}
            </span>
          </label>
          {destination.type === "survey" && (
            <SurveyPicker
              workspaceId={surveyPicker.workspaceId}
              survey={surveyPicker.pickedSurvey}
              linkedSurvey={surveyPicker.linkedSurvey}
              onChange={(survey) => {
                surveyPicker.onPickSurvey(survey);
                onChange({ type: "survey", surveyId: survey.id });
              }}
              isInvalid={issues.includes("survey_missing") || issues.includes("survey_not_allowed")}
              languages={languages}
            />
          )}
        </div>
      </div>

      <div className={cardClass(destination.type === "link")}>
        <RadioGroupItem value="link" id={`${ids}-link`} className="mt-0.5" />
        <div className="min-w-0 flex-1 space-y-3">
          <label htmlFor={`${ids}-link`} className="block cursor-pointer space-y-0.5">
            <span className="block text-sm font-medium text-slate-900">
              {t("workspace.creatives.editor.open_link")}
            </span>
            <span className="block text-xs text-slate-500">
              {t("workspace.creatives.editor.open_link_description")}
            </span>
          </label>
          {destination.type === "link" && (
            <LinkInput
              url={destination.url}
              isFlagged={issues.includes("link_invalid")}
              onChange={(url) => onChange({ type: "link", url })}
            />
          )}
        </div>
      </div>

      {popupPicker && (
        <div className={cardClass(destination.type === "popup")}>
          <RadioGroupItem value="popup" id={`${ids}-popup`} className="mt-0.5" />
          <div className="min-w-0 flex-1 space-y-3">
            <label htmlFor={`${ids}-popup`} className="block cursor-pointer space-y-0.5">
              <span className="block text-sm font-medium text-slate-900">
                {t("workspace.creatives.editor.open_popup")}
              </span>
              <span className="block text-xs text-slate-500">
                {t("workspace.creatives.editor.open_popup_description")}
              </span>
            </label>
            {destination.type === "popup" && (
              <PopupPicker
                workspaceId={surveyPicker.workspaceId}
                popupId={destination.popupId}
                linkedPopup={popupPicker.linkedPopup}
                getPickedPopup={popupPicker.getPickedPopup}
                onChange={(popup) => {
                  popupPicker.onPickPopup(popup);
                  onChange({ type: "popup", popupId: popup.id });
                }}
                isInvalid={issues.includes("popup_missing")}
              />
            )}
          </div>
        </div>
      )}
    </RadioGroup>
  );
};
