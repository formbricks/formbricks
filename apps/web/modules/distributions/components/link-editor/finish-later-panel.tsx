"use client";

import { HistoryIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFinishLater } from "@formbricks/types/surveys/finish-later";
import { FinishLaterSetting } from "@/modules/survey/components/finish-later-setting";
import { getFinishLaterDurationLabel } from "@/modules/survey/components/finish-later-setting/duration-label";
import { EditorPanel } from "@/modules/ui/components/editor-panel";
import { SkippedByInvites } from "./skipped-by-invites";

interface FinishLaterPanelProps {
  value: TFinishLater;
  onChange: (value: TFinishLater) => void;
  /** Only a Link holds invites, which can be continued whatever this says. */
  hasInvites: boolean;
  isInviteOnly: boolean;
  disabled: boolean;
}

export const FinishLaterPanel = ({
  value,
  onChange,
  hasInvites,
  isInviteOnly,
  disabled,
}: Readonly<FinishLaterPanelProps>) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(true);
  const invitesNote = t("workspace.surveys.distributions.editor.finish_later_invites");
  const ownSummary = value.enabled ? getFinishLaterDurationLabel(value.duration, t) : t("common.off");

  return (
    <EditorPanel
      title={t("workspace.surveys.finish_later.title")}
      icon={HistoryIcon}
      open={open}
      onOpenChange={setOpen}
      summary={isInviteOnly ? t("common.on") : ownSummary}>
      <SkippedByInvites isSkipped={isInviteOnly} reason={invitesNote}>
        <FinishLaterSetting
          htmlId="distributionFinishLater"
          customContainerClass="px-0"
          value={value}
          onChange={onChange}
          note={hasInvites && !isInviteOnly && invitesNote}
          isAlwaysOn={isInviteOnly}
          disabled={disabled}
        />
      </SkippedByInvites>
    </EditorPanel>
  );
};
