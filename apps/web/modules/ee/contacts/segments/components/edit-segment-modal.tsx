"use client";

import { UsersIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import { TSegment } from "@formbricks/types/segment";
import { SegmentSettings } from "@/modules/ee/contacts/segments/components/segment-settings";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/modules/ui/components/dialog";
import type { TSegmentToEdit } from "../hooks/use-segment-to-edit";
import { SegmentActivityTab } from "./segment-activity-tab";
import { TSegmentActivitySummary } from "./segment-activity-utils";

interface EditSegmentModalProps {
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
  readonly currentSegment: TSegmentToEdit;
  readonly activitySummary: TSegmentActivitySummary;
  readonly segments: TSegment[];
  readonly contactAttributeKeys: TContactAttributeKey[];
  readonly isContactsEnabled: boolean;
  readonly isReadOnly: boolean;
  /** The workspace the page is open in: a shared segment is edited from any workspace of its directory. */
  readonly workspaceId: string;
}

const SegmentSettingsTab = ({
  activitySummary,
  contactAttributeKeys,
  currentSegment,
  isContactsEnabled,
  isReadOnly,
  segments,
  setOpen,
  workspaceId,
}: Pick<
  EditSegmentModalProps,
  | "activitySummary"
  | "contactAttributeKeys"
  | "currentSegment"
  | "isContactsEnabled"
  | "isReadOnly"
  | "segments"
  | "setOpen"
  | "workspaceId"
>) => {
  if (!isContactsEnabled) {
    return null;
  }

  return (
    <SegmentSettings
      activitySummary={activitySummary}
      contactAttributeKeys={contactAttributeKeys}
      initialSegment={currentSegment}
      segments={segments}
      setOpen={setOpen}
      isReadOnly={isReadOnly}
      workspaceId={workspaceId}
    />
  );
};

export const EditSegmentModal = ({
  open,
  setOpen,
  currentSegment,
  activitySummary,
  contactAttributeKeys,
  segments,
  isContactsEnabled,
  isReadOnly,
  workspaceId,
}: EditSegmentModalProps) => {
  const { t } = useTranslation();
  const [activeTab, setActiveTab] = useState(0);

  const tabs = [
    {
      title: t("common.activity"),
      children: <SegmentActivityTab currentSegment={currentSegment} activitySummary={activitySummary} />,
    },
    {
      title: t("common.settings"),
      children: (
        <SegmentSettingsTab
          activitySummary={activitySummary}
          contactAttributeKeys={contactAttributeKeys}
          currentSegment={currentSegment}
          isContactsEnabled={isContactsEnabled}
          isReadOnly={isReadOnly}
          segments={segments}
          setOpen={setOpen}
          workspaceId={workspaceId}
        />
      ),
    },
  ];

  const handleTabClick = (index: number) => {
    setActiveTab(index);
  };

  // Closing returns to the first tab for the next open. Adjusted during render.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (!open) setActiveTab(0);
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent disableCloseOnOutsideClick width="wide">
        <DialogHeader>
          <UsersIcon />
          <DialogTitle>{currentSegment.title}</DialogTitle>
          <DialogDescription>{currentSegment.description ?? ""}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="flex h-full w-full items-center justify-center gap-x-2 border-b border-slate-200 px-6">
            {tabs.map((tab, index) => (
              <button
                type="button"
                key={tab.title}
                className={`mr-4 px-1 pb-3 focus:outline-hidden ${
                  activeTab === index
                    ? "border-b-2 border-brand-dark font-semibold text-slate-900"
                    : "text-slate-500 hover:text-slate-700"
                }`}
                onClick={() => handleTabClick(index)}>
                {tab.title}
              </button>
            ))}
          </div>
          <div className="flex-1 pt-4">{tabs[activeTab].children}</div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
