"use client";

import { Languages, MailIcon, PaintbrushIcon, Rows3Icon, SettingsIcon, SplitIcon } from "lucide-react";
import { type JSX, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { TSurveyEditorTabs } from "@formbricks/types/surveys/types";
import { EditorTabBar } from "@/modules/ui/components/editor-tab-bar";

interface Tab {
  id: TSurveyEditorTabs;
  label: string;
  icon: JSX.Element;
  alert?: boolean;
}

interface SurveyEditorTabsProps {
  activeId: TSurveyEditorTabs;
  setActiveId: React.Dispatch<React.SetStateAction<TSurveyEditorTabs>>;
  /** Follow-ups are deprecated — see `shouldShowFollowUpsTab` for who still gets the tab. */
  isFollowUpsTabVisible?: boolean;
  isCxMode: boolean;
  hasLanguageErrors?: boolean;
}

export const SurveyEditorTabs = ({
  activeId,
  setActiveId,
  isFollowUpsTabVisible,
  isCxMode,
  hasLanguageErrors,
}: Readonly<SurveyEditorTabsProps>) => {
  const { t } = useTranslation();
  const tabsComputed = useMemo(() => {
    const tabs: Tab[] = [
      {
        id: "elements",
        label: t("common.questions"),
        icon: <Rows3Icon className="size-5" />,
      },
      {
        // ENG-6929: the whole flow on one outline. Shown in CX mode too, which keeps the logic it had.
        id: "flow",
        label: t("workspace.surveys.edit.flow.tab"),
        icon: <SplitIcon className="size-5 rotate-90" />,
      },
      {
        id: "styling",
        label: t("common.styling"),
        icon: <PaintbrushIcon className="size-5" />,
      },
      {
        id: "language",
        label: t("common.language"),
        icon: <Languages className="size-5" />,
        alert: hasLanguageErrors,
      },
      {
        id: "settings",
        label: t("common.settings"),
        icon: <SettingsIcon className="size-5" />,
      },
      {
        id: "followUps",
        label: t("workspace.surveys.edit.follow_ups"),
        icon: <MailIcon className="size-5" />,
      },
    ];

    return tabs.filter((tab) => {
      if (tab.id === "followUps") return !!isFollowUpsTabVisible;
      return true;
    });
  }, [isFollowUpsTabVisible, t, hasLanguageErrors]);

  const cxModeHiddenTabIds = new Set<TSurveyEditorTabs>(["settings", "language", "followUps"]);
  const tabsToDisplay = isCxMode
    ? tabsComputed.filter((tab) => !cxModeHiddenTabIds.has(tab.id))
    : tabsComputed;

  return (
    <EditorTabBar
      tabs={tabsToDisplay}
      activeId={activeId}
      onChange={setActiveId}
      className="sticky top-0 z-30 -mb-12"
    />
  );
};
