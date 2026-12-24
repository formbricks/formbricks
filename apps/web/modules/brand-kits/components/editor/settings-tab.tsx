"use client";

import { CheckIcon, LayoutGridIcon, OctagonMinusIcon } from "lucide-react";
import { useState } from "react";
import { Controller, type UseFormReturn, useWatch } from "react-hook-form";
import { useTranslation } from "react-i18next";
import { isStoredFlagDisabled } from "@formbricks/types/stored-flag";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { AdvancedOptionToggle } from "@/modules/ui/components/advanced-option-toggle";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { MultiSelect } from "@/modules/ui/components/multi-select";
import { Skeleton } from "@/modules/ui/components/skeleton";
import { TabToggle } from "@/modules/ui/components/tab-toggle";
import { useBrandKitWorkspaces } from "../../hooks/use-brand-kits";
import { getInUseLines } from "../../lib/display";
import type { TBrandKitUsage } from "../../lib/kit-errors";
import type { TBrandKit, TBrandKitAvailabilityInput, TBrandKitWorkspaceRow } from "../../types";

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
 * header's Save — and Survey overrides, the "Allow survey-level styling" lock.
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
  // useWatch, not watch(): the React Compiler caches a watch() call on a form passed in as a prop.
  const isLocked = isStoredFlagDisabled(useWatch({ control: form.control, name: "allowStyleOverwrite" }));

  return (
    <>
      <EditorPanel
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
      </EditorPanel>

      <EditorPanel
        title={t("workspace.look.survey_overrides")}
        icon={isLocked ? OctagonMinusIcon : CheckIcon}
        open={openPanels.overrides}
        onOpenChange={(open) => setOpenPanels((current) => ({ ...current, overrides: open }))}
        summary={
          isLocked
            ? t("workspace.settings.brand_kits.editor.summary_overrides_locked")
            : t("workspace.settings.brand_kits.editor.summary_overrides_allowed")
        }>
        <Controller
          control={form.control}
          name="allowStyleOverwrite"
          render={({ field }) => (
            <AdvancedOptionToggle
              htmlId="brand-kit-allow-style-overwrite"
              isChecked={!isStoredFlagDisabled(field.value)}
              onToggle={field.onChange}
              title={t("workspace.look.allow_survey_level_styling")}
              description={t("workspace.look.allow_survey_level_styling_description")}
              customContainerClass="p-0"
            />
          )}
        />
      </EditorPanel>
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
  const selectedIds = availability.type === "workspaces" ? availability.workspaceIds : [];

  const handleTypeChange = (type: TBrandKitAvailabilityInput["type"]) => {
    if (type === "all") {
      onAvailabilityChange({ type: "all" });
      return;
    }
    // Start from where the kit is in use, so narrowing doesn't begin by removing those.
    const inUse = rows
      .filter(
        (row) =>
          row.isAvailable &&
          (row.surveyCount > 0 ||
            row.workflowCount > 0 ||
            row.popupCount > 0 ||
            row.defaultBrandKit.id === kit.id)
      )
      .map(({ id }) => id);
    onAvailabilityChange({ type: "workspaces", workspaceIds: inUse });
  };

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <SectionHeading
          id="brand-kit-availability-toggle-label"
          title={t("workspace.settings.brand_kits.editor.available_in")}
          description={t("workspace.settings.brand_kits.editor.available_in_help")}
        />
        {/* All or only some, the way MCP grant access and Dashboard Viewer access choose it. */}
        <TabToggle
          id="brand-kit-availability"
          options={[
            { value: "all", label: t("workspace.settings.brand_kits.editor.all_workspaces") },
            { value: "workspaces", label: t("workspace.settings.brand_kits.editor.selected_workspaces") },
          ]}
          value={availability.type}
          onChange={handleTypeChange}
        />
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
      </div>

      {availabilityInUse && <AvailabilityInUseAlert usage={availabilityInUse} />}
    </div>
  );
};

/** A settings group's title with its description right under it, as the app's settings cards set them. */
const SectionHeading = ({
  id,
  title,
  description,
}: Readonly<{ id?: string; title: string; description: string }>) => (
  <div>
    <h4 id={id} className="text-sm font-medium text-slate-800">
      {title}
    </h4>
    <p className="text-xs text-slate-500">{description}</p>
  </div>
);

/** What the workspaces a refused Save removed still use, the way removing a language in use lists it. */
const AvailabilityInUseAlert = ({ usage }: Readonly<{ usage: TBrandKitUsage }>) => {
  const { t } = useTranslation();
  const lines = getInUseLines(usage);
  return (
    <Alert variant="error">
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
        {lines.workflows.length > 0 && (
          <div>
            <p>{t("workspace.settings.brand_kits.used_by_workflows")}</p>
            <ul className="list-disc pl-5">
              {lines.workflows.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {lines.moreWorkflows > 0 && (
              <p>{t("workspace.settings.brand_kits.and_more_workflows", { count: lines.moreWorkflows })}</p>
            )}
          </div>
        )}
        {lines.popups.length > 0 && (
          <div>
            <p>{t("workspace.settings.brand_kits.used_by_popups")}</p>
            <ul className="list-disc pl-5">
              {lines.popups.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            {lines.morePopups > 0 && (
              <p>{t("workspace.settings.brand_kits.and_more_popups", { count: lines.morePopups })}</p>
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
