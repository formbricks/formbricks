"use client";

import { FilterIcon, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { type Dispatch, type SetStateAction, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import type { TBaseFilter, TSegment, TSegmentWithSurveyRefs } from "@formbricks/types/segment";
import { ZEditedSegmentFilters } from "@formbricks/types/segment";
import { cn } from "@/lib/cn";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import { getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { deleteSegment, updateSegment } from "@/modules/ee/contacts/segments/lib/api-client";
import { Button } from "@/modules/ui/components/button";
import { ConfirmDeleteSegmentModal } from "@/modules/ui/components/confirm-delete-segment-modal";
import { Input } from "@/modules/ui/components/input";
import type { TSegmentToEdit } from "../hooks/use-segment-to-edit";
import { AddFilterModal } from "./add-filter-modal";
import { CreateSegmentModal } from "./create-segment-modal";
import { TSegmentActivitySummary } from "./segment-activity-utils";
import { SegmentEditor } from "./segment-editor";

interface TSegmentSettingsTabProps {
  readonly activitySummary: TSegmentActivitySummary;
  readonly setOpen: (open: boolean) => void;
  readonly initialSegment: TSegmentToEdit;
  readonly segments: TSegment[];
  readonly contactAttributeKeys: TContactAttributeKey[];
  readonly isReadOnly: boolean;
  readonly workspaceId: string;
}

export function SegmentSettings({
  activitySummary,
  initialSegment,
  setOpen,
  contactAttributeKeys,
  segments,
  isReadOnly: workspaceReadOnly,
  workspaceId,
}: TSegmentSettingsTabProps) {
  const isReadOnly = workspaceReadOnly || !initialSegment.canEdit;
  const router = useRouter();
  const { t } = useTranslation();
  const [addFilterModalOpen, setAddFilterModalOpen] = useState(false);
  const [segment, setSegment] = useState<TSegmentWithSurveyRefs>(initialSegment);

  const [isUpdatingSegment, setIsUpdatingSegment] = useState(false);
  const [isDeletingSegment, setIsDeletingSegment] = useState(false);

  const [isDeleteSegmentModalOpen, setIsDeleteSegmentModalOpen] = useState(false);

  const handleResetState = () => {
    setSegment(initialSegment);
    setOpen(false);

    router.refresh();
  };

  const handleAddFilterInGroup = (filter: TBaseFilter) => {
    const updatedSegment = structuredClone(segment);
    if (updatedSegment.filters.length === 0) {
      updatedSegment.filters.push({
        ...filter,
        connector: null,
      });
    } else {
      updatedSegment.filters.push(filter);
    }

    setSegment(updatedSegment);
  };

  const handleUpdateSegment = async () => {
    if (!segment.title) {
      toast.error(t("workspace.segments.title_is_required"));
      return;
    }

    try {
      setIsUpdatingSegment(true);
      await updateSegment(segment.id, workspaceId, {
        title: segment.title,
        description: segment.description ?? "",
        isPrivate: segment.isPrivate,
        filters: segment.filters,
      });

      setIsUpdatingSegment(false);
      toast.success("Segment updated successfully!");
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
      setIsUpdatingSegment(false);
      return;
    }

    setIsUpdatingSegment(false);
    handleResetState();
    router.refresh();
  };

  const handleDeleteSegment = async () => {
    try {
      setIsDeletingSegment(true);
      await deleteSegment(segment.id, workspaceId);

      setIsDeletingSegment(false);
      toast.success(t("workspace.segments.segment_deleted_successfully"));
      handleResetState();
    } catch (error) {
      toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
    }

    setIsDeletingSegment(false);
  };

  const isSaveDisabled = useMemo(() => {
    // check if title is empty

    if (!segment.title) {
      return true;
    }

    if (segment.filters.length === 0) {
      return true;
    }

    // parse the filters to check if they are valid. ENG-7539: a locked rule (surveys this viewer can't
    // see) holds no survey id; the server puts them back on save.
    const parsedFilters = ZEditedSegmentFilters.safeParse(segment.filters);
    if (!parsedFilters.success) {
      return true;
    }

    return false;
  }, [segment]);

  return (
    <div>
      <div className="rounded-lg bg-slate-50">
        <div className="flex flex-col overflow-auto rounded-lg bg-white">
          <div className="flex w-full items-center gap-4">
            <div className="flex w-1/2 flex-col gap-2">
              <label className="text-sm font-medium text-slate-900">{t("common.title")}</label>
              <div className="relative flex flex-col gap-1">
                <Input
                  className="w-auto"
                  onChange={(e) => {
                    setSegment((prev) => ({
                      ...prev,
                      title: e.target.value,
                    }));
                  }}
                  disabled={isReadOnly}
                  placeholder={t("workspace.segments.ex_power_users")}
                  value={segment.title}
                />
              </div>
            </div>

            <div className="flex w-1/2 flex-col gap-2">
              <label className="text-sm font-medium text-slate-900">{t("common.description")}</label>
              <div className="relative flex flex-col gap-1">
                <Input
                  className={cn("w-auto")}
                  onChange={(e) => {
                    setSegment((prev) => ({
                      ...prev,
                      description: e.target.value,
                    }));
                  }}
                  disabled={isReadOnly}
                  placeholder={t("workspace.segments.ex_fully_activated_recurring_users")}
                  value={segment.description ?? ""}
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-y-2 pt-4">
            <label className="text-sm font-medium text-slate-900">{t("common.targeting")}</label>
            <div className="filter-scrollbar flex max-h-96 w-full flex-col gap-4 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4">
              {segment.filters.length === 0 && (
                <div className="-mb-2 flex items-center gap-1">
                  <FilterIcon className="size-5 text-slate-700" />
                  <h3 className="text-sm font-medium text-slate-700">
                    {t("workspace.segments.add_your_first_filter_to_get_started")}
                  </h3>
                </div>
              )}

              <SegmentEditor
                contactAttributeKeys={contactAttributeKeys}
                group={segment.filters}
                segment={segment}
                segments={segments}
                setSegment={setSegment as Dispatch<SetStateAction<TSegment | null>>}
                viewOnly={isReadOnly}
              />

              {!isReadOnly && (
                <div>
                  <Button
                    onClick={() => {
                      setAddFilterModalOpen(true);
                    }}
                    size="sm"
                    variant="secondary">
                    {t("common.add_filter")}
                  </Button>
                </div>
              )}

              <AddFilterModal
                contactAttributeKeys={contactAttributeKeys}
                onAddFilter={(filter) => {
                  handleAddFilterInGroup(filter);
                }}
                open={addFilterModalOpen}
                segments={segments}
                setOpen={setAddFilterModalOpen}
              />
            </div>
          </div>
          <div className="flex w-full items-center justify-between pt-4">
            {!workspaceReadOnly && !initialSegment.canEdit && (
              <div className="flex w-full items-center justify-between gap-4">
                <p className="text-sm text-slate-600">
                  {t("workspace.segments.segment_targets_unwritable_surveys")}
                </p>
                <CreateSegmentModal
                  contactAttributeKeys={contactAttributeKeys}
                  segments={segments}
                  workspaceId={workspaceId}
                  copyFrom={initialSegment}
                />
              </div>
            )}
            {!isReadOnly && (
              <>
                <Button
                  loading={isDeletingSegment}
                  onClick={() => {
                    setIsDeleteSegmentModalOpen(true);
                  }}
                  type="button"
                  variant="secondary">
                  {t("common.delete")}
                  <Trash2 />
                </Button>
                <Button
                  disabled={isSaveDisabled}
                  loading={isUpdatingSegment}
                  onClick={() => {
                    void handleUpdateSegment();
                  }}
                  type="submit">
                  {t("common.save")}
                </Button>
              </>
            )}

            {isDeleteSegmentModalOpen ? (
              <ConfirmDeleteSegmentModal
                activitySummary={activitySummary}
                onDelete={handleDeleteSegment}
                open={isDeleteSegmentModalOpen}
                setOpen={setIsDeleteSegmentModalOpen}
              />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
