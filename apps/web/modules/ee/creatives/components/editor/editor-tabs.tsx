"use client";

import { LanguagesIcon, type LucideIcon, PaintbrushIcon, SettingsIcon, TypeIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Button } from "@/modules/ui/components/button";
import type { TCreativeEditorTab } from "../../lib/publish-check";

/** The survey editor's icons for the tabs both editors have (Language, Styling, Settings). */
const TAB_ICONS: Record<TCreativeEditorTab, LucideIcon> = {
  content: TypeIcon,
  language: LanguagesIcon,
  styling: PaintbrushIcon,
  settings: SettingsIcon,
};

/** The creative editor's tabs, each with a red dot while it holds a flagged field. */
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
  return (
    <nav
      className="flex h-12 shrink-0 items-stretch gap-1 overflow-x-auto border-b border-slate-200 px-3"
      aria-label={t("workspace.creatives.editor.sections")}>
      {(Object.keys(TAB_ICONS) as TCreativeEditorTab[]).map((tab) => {
        const Icon = TAB_ICONS[tab];
        const isActive = tab === activeTab;
        return (
          <Button
            key={tab}
            type="button"
            variant="ghost"
            onClick={() => onChange(tab)}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "h-full gap-2 rounded-none border-b-2 px-3 text-sm font-medium whitespace-nowrap transition-colors hover:bg-transparent",
              isActive
                ? "border-brand-dark text-slate-900"
                : "border-transparent text-slate-500 hover:text-slate-700"
            )}>
            <Icon className="size-4" aria-hidden="true" />
            {tabLabels[tab]}
            {tabsWithIssues.has(tab) && (
              <span className="size-1.5 rounded-full bg-red-500" aria-label={t("common.error")} />
            )}
          </Button>
        );
      })}
    </nav>
  );
};
