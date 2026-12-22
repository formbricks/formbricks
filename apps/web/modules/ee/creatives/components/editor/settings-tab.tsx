"use client";

import { ExternalLinkIcon, EyeIcon, UsersIcon, XIcon, ZapIcon } from "lucide-react";
import Link from "next/link";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import { NumberStepper } from "@/modules/ui/components/number-stepper";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/modules/ui/components/select";
import { Switch } from "@/modules/ui/components/switch";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import type { TCreativeDistributionForm, TCreativeEditorForm } from "../../lib/editor-form";
import type { TPopupRecontactRule } from "../../lib/popup-editor";
import { POPUP_MAX_DELAY_SECONDS } from "../../lib/popup-limits";
import { EditorField, EditorPanel, Segmented } from "./editor-primitives";
import { PopupOpeners } from "./popup/popup-openers";
import { PopupRecontactCard } from "./popup/popup-recontact-card";
import { ScheduleCard } from "./schedule-card";
import { ShowConditionsCard } from "./show-conditions-card";

const DEFAULT_SHARE = 50;

/** An action the creative can show on: one of the workspace's action classes. */
export interface TCreativeActionOption {
  id: string;
  name: string;
}

const ActionPicker = ({
  actionClassIds,
  onChange,
  actionOptions,
  isInvalid,
  userActionsHref,
}: Readonly<{
  actionClassIds: string[];
  onChange: (actionClassIds: string[]) => void;
  actionOptions: TCreativeActionOption[];
  isInvalid: boolean;
  /** Where the workspace's actions are created, for the empty state. */
  userActionsHref: string;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const names = new Map(actionOptions.map(({ id, name }) => [id, name]));
  const available = actionOptions.filter(({ id }) => !actionClassIds.includes(id));

  if (actionOptions.length === 0) {
    // A new tab, so the edits made here survive; the picker reads the actions when the editor loads.
    return (
      <div className="space-y-2 rounded-lg border border-dashed border-slate-300 px-4 py-3">
        <p className="text-sm text-slate-600">{t("workspace.creatives.editor.no_actions_yet")}</p>
        <Button variant="secondary" size="sm" asChild>
          <Link href={userActionsHref} target="_blank" rel="noopener">
            {t("workspace.creatives.editor.open_user_actions")}
            <ExternalLinkIcon aria-hidden="true" />
          </Link>
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {actionClassIds.length > 0 && (
        <ul className="space-y-1.5">
          {actionClassIds.map((actionClassId) => (
            <li
              key={actionClassId}
              className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50/60 py-1 pr-1 pl-3 text-sm text-slate-800">
              <ZapIcon className="size-3.5 shrink-0 text-slate-500" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{names.get(actionClassId) ?? actionClassId}</span>
              <TooltipRenderer tooltipContent={t("workspace.creatives.editor.remove_action")}>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0 text-slate-500"
                  aria-label={t("workspace.creatives.editor.remove_action")}
                  onClick={() => onChange(actionClassIds.filter((id) => id !== actionClassId))}>
                  <XIcon />
                </Button>
              </TooltipRenderer>
            </li>
          ))}
        </ul>
      )}
      {available.length > 0 && (
        <EditorField
          label={actionClassIds.length > 0 ? t("common.add_action") : t("common.action")}
          htmlFor={`${ids}-action`}>
          {/* Keyed on the picks so the trigger goes back to its placeholder after each one. */}
          <Select
            key={actionClassIds.join()}
            onValueChange={(actionClassId) => onChange([...actionClassIds, actionClassId])}>
            <SelectTrigger
              id={`${ids}-action`}
              className="bg-white aria-invalid:border-red-500"
              aria-invalid={isInvalid || undefined}>
              <SelectValue placeholder={t("workspace.creatives.editor.choose_action")} />
            </SelectTrigger>
            <SelectContent>
              {available.map(({ id, name }) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </EditorField>
      )}
    </div>
  );
};

/** Share of visitors, inside the Show when card: everyone who matches, or a share decided once per visitor. */
const ShareOfVisitors = ({
  displayPercentage,
  onChange,
}: Readonly<{ displayPercentage: number | null; onChange: (displayPercentage: number | null) => void }>) => {
  const { t } = useTranslation();
  const ids = useId();

  return (
    <div className="space-y-3 border-t border-slate-100 pt-4">
      <div className="flex items-center justify-between gap-4">
        <label htmlFor={`${ids}-share-toggle`} className="space-y-0.5">
          <span className="block text-sm font-medium text-slate-900">
            {t("workspace.creatives.editor.share_of_visitors")}
          </span>
          <span className="block text-xs text-slate-500">
            {t("workspace.creatives.editor.decided_once_per_visitor")}
          </span>
        </label>
        <Switch
          id={`${ids}-share-toggle`}
          checked={displayPercentage !== null}
          onCheckedChange={(checked) => onChange(checked ? DEFAULT_SHARE : null)}
        />
      </div>
      <div
        className={cn(
          "flex items-center gap-3 rounded-lg bg-slate-50 px-3 py-2.5 text-sm",
          displayPercentage === null && "text-slate-500"
        )}>
        {displayPercentage === null ? (
          <>
            <UsersIcon className="size-4" aria-hidden="true" />
            {t("workspace.creatives.editor.everyone_who_matches")}
          </>
        ) : (
          <>
            <NumberStepper
              className="w-36 bg-white"
              aria-label={t("workspace.creatives.editor.share_of_visitors")}
              value={displayPercentage}
              onChange={onChange}
              min={1}
              max={100}
              step={5}
              unit="%"
            />
            <span className="text-slate-600">{t("workspace.creatives.editor.of_visitors")}</span>
          </>
        )}
      </div>
    </div>
  );
};

type TShowOn = TCreativeDistributionForm["showOn"];

/**
 * A Pop-up's Show on: the Banner's two choices and "Only when a creative opens it", one per line as the
 * third doesn't fit a segment, then "Show after N seconds" while it opens on its own.
 */
const PopupShowOn = ({
  distribution,
  update,
}: Readonly<{
  distribution: TCreativeDistributionForm;
  update: (patch: Partial<TCreativeDistributionForm>) => void;
}>) => {
  const { t } = useTranslation();
  const ids = useId();
  const choices: { value: TShowOn; label: string }[] = [
    { value: "pageView", label: t("workspace.creatives.editor.every_page_view") },
    { value: "action", label: t("workspace.creatives.editor.when_action_fires") },
    { value: "creative", label: t("workspace.creatives.popup.show_on_creative") },
  ];
  return (
    <>
      <RadioGroup
        value={distribution.showOn}
        onValueChange={(showOn) => update({ showOn: showOn as TShowOn })}
        aria-label={t("workspace.creatives.editor.show_on")}
        className="gap-2">
        {choices.map(({ value, label }) => (
          <div key={value} className="flex items-center gap-2">
            <RadioGroupItem value={value} id={`${ids}-${value}`} />
            <label htmlFor={`${ids}-${value}`} className="text-sm text-slate-800">
              {label}
            </label>
          </div>
        ))}
      </RadioGroup>
      {distribution.showOn === "creative" && (
        <p className="text-xs text-slate-500">{t("workspace.creatives.popup.show_when_not_applying")}</p>
      )}
      {distribution.showOn !== "creative" && (
        <EditorField label={t("workspace.creatives.popup.show_after")} htmlFor={`${ids}-delay`}>
          <NumberStepper
            id={`${ids}-delay`}
            className="w-40"
            value={distribution.delaySeconds}
            onChange={(delaySeconds) => update({ delaySeconds })}
            min={0}
            max={POPUP_MAX_DELAY_SECONDS}
            unit={t("workspace.creatives.popup.seconds_unit")}
            aria-describedby={`${ids}-delay-hint`}
          />
          <p id={`${ids}-delay-hint`} className="text-xs text-slate-500">
            {t("workspace.creatives.popup.show_after_hint")}
          </p>
        </EditorField>
      )}
    </>
  );
};

/**
 * Show on, then Show when with Share of visitors inside it (ENG-4002), then Schedule. A Pop-up also gets
 * a third Show on choice with its delay, and its read-only Recontact options before Schedule.
 */
export const SettingsTab = ({
  distribution,
  onDistributionChange,
  schedule,
  onScheduleChange,
  actionOptions,
  userActionsHref,
  showActionError,
  showConditionErrors,
  popup = null,
}: Readonly<{
  distribution: TCreativeDistributionForm;
  onDistributionChange: (distribution: TCreativeDistributionForm) => void;
  schedule: TCreativeEditorForm["schedule"];
  onScheduleChange: (schedule: TCreativeEditorForm["schedule"]) => void;
  actionOptions: TCreativeActionOption[];
  userActionsHref: string;
  showActionError: boolean;
  showConditionErrors: boolean;
  /**
   * A Pop-up's: what decides how often it shows, where its survey's Recontact options are, and which
   * creatives open it (by its id).
   */
  popup?: {
    workspaceId: string;
    popupId: string;
    recontactRule: TPopupRecontactRule;
    heldSurveyId: string | null;
    surveyHref: string | null;
  } | null;
}>) => {
  const { t } = useTranslation();
  const update = (patch: Partial<TCreativeDistributionForm>) =>
    onDistributionChange({ ...distribution, ...patch });
  const opensOnlyFromCreative = popup !== null && distribution.showOn === "creative";

  return (
    <>
      <EditorPanel title={t("workspace.creatives.editor.show_on")} icon={EyeIcon}>
        {popup ? (
          <PopupShowOn distribution={distribution} update={update} />
        ) : (
          <Segmented
            fill
            ariaLabel={t("workspace.creatives.editor.show_on")}
            value={distribution.showOn}
            onChange={(showOn) => update({ showOn })}
            options={[
              { value: "pageView", label: t("workspace.creatives.editor.every_page_view") },
              { value: "action", label: t("workspace.creatives.editor.when_action_fires") },
            ]}
          />
        )}
        {distribution.showOn === "action" && (
          <ActionPicker
            actionClassIds={distribution.actionClassIds}
            onChange={(actionClassIds) => update({ actionClassIds })}
            actionOptions={actionOptions}
            isInvalid={showActionError}
            userActionsHref={userActionsHref}
          />
        )}
        {popup && (
          <PopupOpeners
            workspaceId={popup.workspaceId}
            popupId={popup.popupId}
            opensOnlyFromCreative={distribution.showOn === "creative"}
          />
        )}
      </EditorPanel>

      {/* A press always opens a Pop-up that only creatives open: its own Show when and share don't apply. */}
      {!opensOnlyFromCreative && (
        <ShowConditionsCard
          value={distribution.conditions}
          onChange={(conditions) => update({ conditions })}
          showErrors={showConditionErrors}
          displayPercentage={distribution.displayPercentage}>
          <ShareOfVisitors
            displayPercentage={distribution.displayPercentage}
            onChange={(displayPercentage) => update({ displayPercentage })}
          />
        </ShowConditionsCard>
      )}

      {popup && (
        <PopupRecontactCard
          rule={opensOnlyFromCreative ? "creative" : popup.recontactRule}
          surveyId={popup.heldSurveyId}
          surveyHref={popup.surveyHref}
        />
      )}

      <ScheduleCard schedule={schedule} onChange={onScheduleChange} />
    </>
  );
};
