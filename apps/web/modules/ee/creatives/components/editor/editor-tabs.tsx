"use client";

import { LanguagesIcon, type LucideIcon, PaintbrushIcon, SettingsIcon, TypeIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EditorTabBar, type TEditorTabBarItem } from "@/modules/ui/components/editor-tab-bar";
import type { TCreativeEditorTab } from "../../lib/publish-check";

/** The survey editor's icons for the tabs both editors have (Language, Styling, Settings). */
const TAB_ICONS: Record<TCreativeEditorTab, LucideIcon> = {
  content: TypeIcon,
  language: LanguagesIcon,
  styling: PaintbrushIcon,
  settings: SettingsIcon,
};

/** The creative editor's tabs, in the survey editor's tab bar; a tab holding a flagged field shows its alert. */
export const EditorTabs = ({
  activeTab,
  onChange,
  tabsWithIssues,
}: Readonly<{
  activeTab: TCreativeEditorTab;
  onChange: (tab: TCreativeEditorTab) => void;
  tabsWithIssues: ReadonlySet<TCreativeEditorTab | null>;
}>) => {
  const { t } = useTranslation();
  const tabLabels: Record<TCreativeEditorTab, string> = {
    content: t("workspace.creatives.editor.tab_content"),
    language: t("common.language"),
    styling: t("common.styling"),
    settings: t("common.settings"),
  };
  const tabs: TEditorTabBarItem<TCreativeEditorTab>[] = (Object.keys(TAB_ICONS) as TCreativeEditorTab[]).map(
    (tab) => {
      const Icon = TAB_ICONS[tab];
      return {
        id: tab,
        label: tabLabels[tab],
        icon: <Icon className="size-4" aria-hidden="true" />,
        alert: tabsWithIssues.has(tab),
      };
    }
  );
  return (
    <EditorTabBar
      tabs={tabs}
      activeId={activeTab}
      onChange={onChange}
      className="shrink-0"
      compact
      aria-label={t("workspace.creatives.editor.sections")}
    />
  );
};
