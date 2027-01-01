"use client";

import { LanguagesIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TAITranslationRun } from "../hooks/use-ai-translation-run";
import type { TLanguageRow } from "../lib/translation-texts";
import { AITranslateButton, type TAIAvailability } from "./ai-translate-button";

interface LanguagesPanelProps {
  /** Which language people get, in one line. The docs say the rest. */
  readonly description: string;
  readonly docsUrl: string;
  readonly languages: readonly TLanguageRow[];
  readonly availability: TAIAvailability;
  readonly run: TAITranslationRun;
  /** The languages table, and what belongs right above or below it. */
  readonly children: ReactNode;
  /** The switches for how people get a language, under a divider. */
  readonly options?: ReactNode;
}

/** The Language tab of an editor: what it is for, translating everything at once, the languages, the options. */
export const LanguagesPanel = ({
  description,
  docsUrl,
  languages,
  availability,
  run,
  children,
  options,
}: LanguagesPanelProps) => {
  const { t } = useTranslation();

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <LanguagesIcon className="size-4 text-slate-500" aria-hidden="true" />
            {t("workspace.translations.languages")}
          </h3>
          {languages.length > 0 && (
            <AITranslateButton
              label={t("workspace.translations.translate_all_missing")}
              onClick={() => void run.translateAll(languages)}
              onStop={run.stop}
              availability={availability}
              hasMissing={languages.some(({ missingCount }) => missingCount > 0)}
              isRunning={run.isRunning}
            />
          )}
        </div>
        <p className="text-xs text-slate-500">
          {description}{" "}
          <Link href={docsUrl} target="_blank" rel="noopener noreferrer" className="underline">
            {t("common.learn_more")}
          </Link>
        </p>
      </header>
      {children}
      {options && <div className="space-y-4 border-t border-slate-100 pt-4">{options}</div>}
    </section>
  );
};
