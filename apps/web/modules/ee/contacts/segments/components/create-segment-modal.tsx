"use client";

import { FilterIcon, PlusIcon, UsersIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { type Dispatch, type SetStateAction, useMemo, useState } from "react";
import toast from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { logger } from "@formbricks/logger";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import type { TBaseFilter, TSegment } from "@formbricks/types/segment";
import { ZSegmentFilters } from "@formbricks/types/segment";
import { structuredClone } from "@/lib/pollyfills/structuredClone";
import { loggableError } from "@/lib/utils/loggable-error";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { createSegment } from "@/modules/ee/contacts/segments/lib/api-client";
import { Button } from "@/modules/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import { Input } from "@/modules/ui/components/input";
import type { TSegmentToEdit } from "../hooks/use-segment-to-edit";
import { AddFilterModal } from "./add-filter-modal";
import { SegmentCopyButton } from "./segment-copy-button";
import { SegmentEditor } from "./segment-editor";

interface TCreateSegmentModalProps {
  segments: TSegment[];
  contactAttributeKeys: TContactAttributeKey[];
  workspaceId: string;
  copyFrom?: TSegmentToEdit;
}

export function CreateSegmentModal({
  contactAttributeKeys,
  segments,
  workspaceId,
  copyFrom,
}: Readonly<TCreateSegmentModalProps>) {
  const { t } = useTranslation();
  const router = useRouter();
  // A function, not an object built during render: the timestamps are read once for the initial
  // state and again on each reset, never on a re-render.
  const createInitialSegmentState = (): TSegment => ({
    title: "",
    description: copyFrom?.description ?? "",
    isPrivate: false,
    filters: copyFrom?.filters ?? [],
    workspaceId,
    id: "",
    surveys: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });

  const [open, setOpen] = useState(false);
  const [addFilterModalOpen, setAddFilterModalOpen] = useState(false);
  const [segment, setSegment] = useState<TSegment>(createInitialSegmentState);
  const [isCreatingSegment, setIsCreatingSegment] = useState(false);
  const handleResetState = () => {
    setSegment(createInitialSegmentState());
    setOpen(false);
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

  const handleCreateSegment = async () => {
    if (!segment.title) {
      toast.error(t("workspace.segments.title_is_required"));
      return;
    }

    try {
      setIsCreatingSegment(true);
      try {
        await createSegment({
          title: segment.title,
          description: segment.description ?? "",
          isPrivate: segment.isPrivate,
          filters: segment.filters,
          workspaceId,
          surveyId: "",
        });
      } catch (error) {
        // A refusal the server explains (filters that read a hidden survey, say) shows its reason.
        if (!(error instanceof V3ApiError) || !error.detail) throw error;
        toast.error(getV3ApiErrorMessage(error, t("common.something_went_wrong_please_try_again")));
        setIsCreatingSegment(false);
        return;
      }

      toast.success(t("workspace.segments.segment_saved_successfully"));
      handleResetState();
      router.refresh();
      setIsCreatingSegment(false);
    } catch (error_) {
      logger.error(loggableError(error_), "Error creating segment");
      // parse the segment filters to check if they are valid
      const parsedFilters = ZSegmentFilters.safeParse(segment.filters);
      if (parsedFilters.success) {
        toast.error(t("common.something_went_wrong_please_try_again"));
      } else {
        toast.error(t("workspace.segments.invalid_segment_filters"));
      }
      setIsCreatingSegment(false);
      return;
    }
  };

  const isSaveDisabled = useMemo(() => {
    // check if title is empty
    if (!segment.title || segment.title.trim() === "") {
      return true;
    }

    // check if filters are empty
    if (segment.filters.length === 0) {
      return true;
    }

    // parse the filters to check if they are valid
    const parsedFilters = ZSegmentFilters.safeParse(segment.filters);
    if (!parsedFilters.success) {
      return true;
    }

    return false;
  }, [segment]);

  return (
    <>
      {copyFrom ? (
        <SegmentCopyButton canCopy={copyFrom.canCopy} segment={copyFrom} onCopy={() => setOpen(true)} />
      ) : (
        <Button onClick={() => setOpen(true)} size="sm">
          {t("common.create_segment")}
          <PlusIcon />
        </Button>
      )}

      <Dialog
        open={open}
        onOpenChange={(isOpen) => {
          if (!isOpen) {
            handleResetState();
          }
        }}>
        <DialogContent className="sm:max-w-4xl" disableCloseOnOutsideClick>
          <DialogHeader>
            <UsersIcon />
            <DialogTitle>{copyFrom ? t("common.copy") : t("common.create_segment")}</DialogTitle>
            <DialogDescription>
              {t("workspace.segments.segments_help_you_target_users_with_same_characteristics_easily")}
            </DialogDescription>
          </DialogHeader>

          <DialogBody>
            <div className="flex w-full items-center gap-4">
              <div className="flex w-1/2 flex-col gap-2">
                <label className="text-sm font-medium text-slate-900">{t("common.title")}</label>
                <div className="relative flex flex-col gap-1">
                  <Input
                    className="w-auto"
                    value={segment.title}
                    onChange={(e) => {
                      setSegment((prev) => ({
                        ...prev,
                        title: e.target.value,
                      }));
                    }}
                    placeholder={t("workspace.segments.ex_power_users")}
                  />
                </div>
              </div>

              <div className="flex w-1/2 flex-col gap-2">
                <label className="text-sm font-medium text-slate-900">{t("common.description")}</label>
                <Input
                  value={segment.description ?? ""}
                  onChange={(e) => {
                    setSegment((prev) => ({
                      ...prev,
                      description: e.target.value,
                    }));
                  }}
                  placeholder={t("workspace.segments.ex_fully_activated_recurring_users")}
                />
              </div>
            </div>
            <div className="flex flex-col gap-y-2 pt-4">
              <label className="text-sm font-medium text-slate-900">{t("common.targeting")}</label>
              <div className="filter-scrollbar flex w-full flex-col gap-4 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-4">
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
                />

                <Button
                  className="w-fit"
                  onClick={() => {
                    setAddFilterModalOpen(true);
                  }}
                  size="sm"
                  variant="secondary">
                  {t("common.add_filter")}
                </Button>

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
          </DialogBody>

          <DialogFooter>
            <Button
              onClick={() => {
                handleResetState();
              }}
              type="button"
              variant="secondary">
              {t("common.cancel")}
            </Button>
            <Button
              disabled={isSaveDisabled}
              loading={isCreatingSegment}
              onClick={() => {
                void handleCreateSegment();
              }}
              type="submit">
              {copyFrom ? t("common.copy") : t("common.create_segment")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
