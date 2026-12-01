"use client";

import { LayoutGridIcon, LockIcon, LockOpenIcon } from "lucide-react";
import { useState } from "react";
import { Controller, type UseFormReturn } from "react-hook-form";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Label } from "@/modules/ui/components/label";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { RadioGroup, RadioGroupItem } from "@/modules/ui/components/radio-group";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { Switch } from "@/modules/ui/components/switch";
import { useBrandKitWorkspaces, useSetBrandKitWorkspaceDefault } from "../../hooks/use-brand-kits";
import { getInUseLines } from "../../lib/display";
import type { TBrandKitUsage } from "../../lib/kit-errors";
import { getDefaultSwitch, getVisibleWorkspaceRows } from "../../lib/settings";
import type { TBrandKit, TBrandKitAvailabilityInput, TBrandKitWorkspaceRow } from "../../types";
import { StylePanel } from "./style-panel";

interface SettingsTabProps {
  organizationId: string;
  kit: TBrandKit;
  /** The Style tab's form: the lock is its `allowStyleOverwrite`, saved with the rest of the kit. */
  form: UseFormReturn<TWorkspaceStyling>;
  availability: TBrandKitAvailabilityInput;
  onAvailabilityChange: (availability: TBrandKitAvailabilityInput) => void;
  /** What the workspaces the last Save removed still use, when the Save was refused for it. */
  availabilityInUse: TBrandKitUsage | null;
}

/**
 * The kit editor's Settings tab (ENG-7666): Workspaces — where the kit is available, saved with the
 * header's Save, and a Default switch per workspace, which applies at once — and Survey overrides, the
 * "Allow survey-level styling" lock.
 */
export const SettingsTab = ({
  organizationId,
  kit,
  form,
  availability,
  onAvailabilityChange,
  availabilityInUse,
}: Readonly<SettingsTabProps>) => {
  const { t } = useTranslation();
  const [openPanels, setOpenPanels] = useState({ workspaces: true, overrides: true });
  const rowsQuery = useBrandKitWorkspaces({ organizationId, brandKitId: kit.id });
  const isLocked = form.watch("allowStyleOverwrite") === false;

  return (
    <>
      <StylePanel
        title={t("workspace.settings.brand_kits.editor.workspaces")}
        icon={LayoutGridIcon}
        open={openPanels.workspaces}
        onOpenChange={(open) => setOpenPanels((current) => ({ ...current, workspaces: open }))}
        summary={
          availability.type === "all"
            ? t("workspace.settings.brand_kits.editor.all_workspaces")
            : t("workspace.settings.brand_kits.editor.selected_workspaces_count", {
                count: availability.workspaceIds.length,
              })
        }>
        {rowsQuery.isError && (
          <Alert variant="error" size="small">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              {getV3ApiErrorMessage(
                rowsQuery.error,
                t("workspace.settings.brand_kits.editor.workspaces_load_failed")
              )}
              <Button variant="secondary" size="sm" onClick={() => rowsQuery.refetch()}>
                {t("common.try_again")}
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {rowsQuery.isLoading && <Skeleton className="h-40 rounded-lg" />}
        {rowsQuery.data && (
          <WorkspacesPanel
            kit={kit}
            rows={rowsQuery.data}
            availability={availability}
            onAvailabilityChange={onAvailabilityChange}
            availabilityInUse={availabilityInUse}
          />
        )}
      </StylePanel>

      <StylePanel
        title={t("workspace.look.survey_overrides")}
        icon={isLocked ? LockIcon : LockOpenIcon}
        open={openPanels.overrides}
        onOpenChange={(open) => setOpenPanels((current) => ({ ...current, overrides: open }))}>
        <Controller
          control={form.control}
          name="allowStyleOverwrite"
          render={({ field }) => (
            <div className="flex items-start gap-3">
              <Switch
                id="brand-kit-allow-style-overwrite"
                checked={field.value !== false}
                onCheckedChange={field.onChange}
                aria-describedby="brand-kit-allow-style-overwrite-description"
              />
              <div className="space-y-1">
                <Label htmlFor="brand-kit-allow-style-overwrite">
                  {t("workspace.look.allow_survey_level_styling")}
                </Label>
                <p id="brand-kit-allow-style-overwrite-description" className="text-xs text-slate-500">
                  {t("workspace.look.allow_survey_level_styling_description")}
                </p>
              </div>
            </div>
          )}
        />
      </StylePanel>
    </>
  );
};

interface WorkspacesPanelProps {
  kit: TBrandKit;
  rows: TBrandKitWorkspaceRow[];
  availability: TBrandKitAvailabilityInput;
  onAvailabilityChange: (availability: TBrandKitAvailabilityInput) => void;
  availabilityInUse: TBrandKitUsage | null;
}

const WorkspacesPanel = ({
  kit,
  rows,
  availability,
  onAvailabilityChange,
  availabilityInUse,
}: Readonly<WorkspacesPanelProps>) => {
  const { t } = useTranslation();
  const setDefault = useSetBrandKitWorkspaceDefault();
  const visibleRows = getVisibleWorkspaceRows(rows, availability);
  const selectedIds = availability.type === "workspaces" ? availability.workspaceIds : [];

  const handleTypeChange = (type: string) => {
    if (type === "all") {
      onAvailabilityChange({ type: "all" });
      return;
    }
    // Start from where the kit is in use, so narrowing doesn't begin by removing those.
    const inUse = rows
      .filter((row) => row.isAvailable && (row.surveyCount > 0 || row.defaultBrandKit.id === kit.id))
      .map(({ id }) => id);
    onAvailabilityChange({ type: "workspaces", workspaceIds: inUse });
  };

  const handleDefaultChange = async (row: TBrandKitWorkspaceRow) => {
    try {
      await setDefault.mutateAsync({ brandKitId: kit.id, workspaceId: row.id });
      toast.success(
        t("workspace.settings.brand_kits.editor.default_set", { kit: kit.name, workspace: row.name })
      );
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("workspace.settings.brand_kits.editor.default_set_failed")));
    }
  };

  return (
    <div className="space-y-5">
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-slate-800">
          {t("workspace.settings.brand_kits.editor.available_in")}
        </legend>
        <p className="text-xs text-slate-500">
          {t("workspace.settings.brand_kits.editor.available_in_help")}
        </p>
        <RadioGroup value={availability.type} onValueChange={handleTypeChange} className="flex gap-4 pt-1">
          <div className="flex items-center gap-2">
            <RadioGroupItem value="all" id="brand-kit-availability-all" />
            <Label htmlFor="brand-kit-availability-all">
              {t("workspace.settings.brand_kits.editor.all_workspaces")}
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <RadioGroupItem value="workspaces" id="brand-kit-availability-workspaces" />
            <Label htmlFor="brand-kit-availability-workspaces">
              {t("workspace.settings.brand_kits.editor.selected_workspaces")}
            </Label>
          </div>
        </RadioGroup>
        {availability.type === "workspaces" && (
          <>
            <MultiSelect
              options={rows.map(({ id, name }) => ({ value: id, label: name }))}
              value={selectedIds}
              onChange={(workspaceIds) => onAvailabilityChange({ type: "workspaces", workspaceIds })}
              placeholder={t("workspace.settings.brand_kits.editor.select_workspaces")}
              containerClassName="focus-within:ring-0 focus-within:ring-offset-0"
            />
            {selectedIds.length === 0 && (
              <p className="text-xs text-red-600" role="alert">
                {t("workspace.settings.brand_kits.editor.pick_a_workspace")}
              </p>
            )}
          </>
        )}
      </fieldset>

      {availabilityInUse && <AvailabilityInUseAlert usage={availabilityInUse} />}

      <div className="space-y-2">
        <h4 className="text-sm font-medium text-slate-800">
          {t("workspace.settings.brand_kits.editor.default_kit")}
        </h4>
        <p className="text-xs text-slate-500">{t("workspace.settings.brand_kits.editor.default_kit_help")}</p>
        <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200">
          {visibleRows.map((row) => {
            const state = getDefaultSwitch(row, kit.id);
            const switchId = `brand-kit-default-${row.id}`;
            const hintId = `${switchId}-hint`;
            return (
              <li key={row.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <div className="min-w-0 space-y-0.5">
                  <Label htmlFor={switchId} className="block truncate">
                    {row.name}
                  </Label>
                  <p id={hintId} className="text-xs text-slate-500">
                    {[
                      t("workspace.settings.brand_kits.survey_count", { count: row.surveyCount }),
                      state.checked
                        ? null
                        : t("workspace.settings.brand_kits.editor.default_kit_of", {
                            name: row.defaultBrandKit.name,
                          }),
                      state.disabledReason === "not_saved"
                        ? t("workspace.settings.brand_kits.editor.save_before_default")
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Switch
                  id={switchId}
                  checked={state.checked}
                  disabled={state.disabledReason !== null || setDefault.isPending}
                  onCheckedChange={(checked) => checked && void handleDefaultChange(row)}
                  aria-describedby={hintId}
                  title={
                    state.disabledReason === "is_default"
                      ? t("workspace.settings.brand_kits.editor.is_default_hint")
                      : undefined
                  }
                />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};

/** What the workspaces a refused Save removed still use, the way removing a language in use lists it. */
const AvailabilityInUseAlert = ({ usage }: Readonly<{ usage: TBrandKitUsage }>) => {
  const { t } = useTranslation();
  const lines = getInUseLines(usage);
  return (
    <Alert variant="error" size="small">
      <AlertTitle>{t("workspace.settings.brand_kits.editor.availability_in_use_title")}</AlertTitle>
      <AlertDescription className="space-y-2">
        {lines.surveys.length > 0 && (
          <div>
            <p>{t("workspace.settings.brand_kits.used_by_surveys")}</p>
            <ul className="list-disc pl-5">
              {lines.surveys.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {lines.moreSurveys > 0 && (
              <p>{t("workspace.settings.brand_kits.and_more_surveys", { count: lines.moreSurveys })}</p>
            )}
          </div>
        )}
        {lines.workspaces.length > 0 && (
          <div>
            <p>{t("workspace.settings.brand_kits.default_of_workspaces")}</p>
            <ul className="list-disc pl-5">
              {lines.workspaces.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </div>
        )}
        <p>{t("workspace.settings.brand_kits.editor.availability_in_use_description")}</p>
      </AlertDescription>
    </Alert>
  );
};
