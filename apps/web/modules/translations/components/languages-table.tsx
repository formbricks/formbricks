"use client";

import { ArrowUpRightIcon, EllipsisVerticalIcon, Loader2Icon, PlusIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";
import { Badge } from "@/modules/ui/components/badge";
import { Button } from "@/modules/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/modules/ui/components/dropdown-menu";
import { EditorPanelAttentionDot } from "@/modules/ui/components/editor-panel";
import { Switch } from "@/modules/ui/components/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/modules/ui/components/table";
import { TooltipRenderer } from "@/modules/ui/components/tooltip";
import type { TLanguageRow, TTranslationLanguage } from "../lib/translation-texts";

interface LanguagesTableProps {
  readonly workspaceId: string;
  readonly defaultLanguage: TTranslationLanguage;
  readonly languages: readonly TLanguageRow[];
  /** The workspace's languages that can still be added. */
  readonly addableLanguages: readonly TTranslationLanguage[];
  /** While translations are being written: nothing here can change. */
  readonly isDisabled: boolean;
  readonly onAdd: (code: string) => void;
  readonly onOpen: (code: string) => void;
  readonly onShownChange: (code: string, isShown: boolean) => void;
  readonly onRemove: (code: string) => void;
  /** Why this language can't be removed; undefined when it can. */
  readonly getRemoveLockedReason?: (code: string) => string | undefined;
  readonly onMakeDefault: (code: string) => void;
  /** Why no language can become the default, e.g. on a published survey. */
  readonly makeDefaultLockedReason?: string;
  /** The default row's menu, when it has one. */
  readonly defaultLanguageMenu?: ReactNode;
  /** More actions for all translations, at the end of the row under the table. */
  readonly children?: ReactNode;
}

const LanguageCell = ({
  language,
  hasError,
}: {
  readonly language: TTranslationLanguage;
  readonly hasError?: boolean;
}) => (
  <TableCell className="px-4 py-2.5">
    <span className="flex items-center gap-1.5 font-medium text-slate-800">
      {language.name}
      {hasError && <EditorPanelAttentionDot kind="error" />}
    </span>
    <span className="text-xs text-slate-500">{language.code}</span>
  </TableCell>
);

const LanguageMenu = ({
  language,
  isDisabled,
  children,
}: {
  readonly language: TTranslationLanguage;
  readonly isDisabled: boolean;
  readonly children: ReactNode;
}) => {
  const { t } = useTranslation();
  const label = t("workspace.surveys.edit.language_options", { language: language.name });

  return (
    <DropdownMenu>
      <TooltipRenderer tooltipContent={label}>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            data-language-menu={language.code}
            disabled={isDisabled}>
            <EllipsisVerticalIcon className="text-slate-500" />
          </Button>
        </DropdownMenuTrigger>
      </TooltipRenderer>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
};

/** An item of a language's menu. With a `lockedReason` it is disabled, and its tooltip says why. */
export const LanguageMenuItem = ({
  lockedReason,
  isDestructive = false,
  onSelect,
  children,
}: {
  readonly lockedReason?: string;
  readonly isDestructive?: boolean;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) => (
  <TooltipRenderer shouldRender={!!lockedReason} triggerClass="block" tooltipContent={lockedReason}>
    <DropdownMenuItem
      className={cn(isDestructive && !lockedReason && "text-red-600 focus:text-red-600")}
      disabled={!!lockedReason}
      onClick={onSelect}>
      {children}
    </DropdownMenuItem>
  </TooltipRenderer>
);

const TranslatedCell = ({ language }: { readonly language: TLanguageRow }) => {
  const { t } = useTranslation();

  if (language.status === "translating") {
    const { done, total } = language.progress ?? { done: 0, total: language.missingCount };
    return (
      <span className="flex items-center gap-1.5 text-xs text-slate-500">
        <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
        {t("workspace.translations.translating_progress", { done, total })}
      </span>
    );
  }
  if (language.status === "queued") return <Badge type="gray" size="normal" text={t("common.queued")} />;
  if (language.missingCount === 0) {
    return <Badge type="success" size="normal" text={t("workspace.translations.complete")} />;
  }
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {/* Nobody gets a hidden language, so its gaps are not urgent. */}
      <Badge
        type={language.isShown ? "warning" : "gray"}
        size="normal"
        text={t("workspace.translations.missing_count", { count: language.missingCount })}
      />
      {language.status === "failed" && (
        <span className="text-xs text-red-600">{t("workspace.surveys.edit.ai_translation_failed")}</span>
      )}
    </span>
  );
};

/** Puts the focus on a language's menu after its translations close, or on Stop while a run disables the menu. */
export const focusLanguageMenu = (code: string) =>
  (
    document.querySelector<HTMLElement>(`[data-language-menu="${CSS.escape(code)}"]:enabled`) ??
    document.querySelector<HTMLElement>("[data-stop-translation]")
  )?.focus();

/** A language to pick in a list, its code muted. The name can have brackets of its own. */
export const LanguageOption = ({ name, code }: TTranslationLanguage) => (
  <span className="flex items-baseline gap-2">
    {name}
    <span className="text-xs font-normal text-slate-500">{code}</span>
  </span>
);

/**
 * The languages a survey or a creative has, the default first: how much of each is translated, whether
 * people get it, and its menu. Under it, a language of the workspace is added. Clicking a row opens its
 * translations.
 */
export const LanguagesTable = ({
  workspaceId,
  defaultLanguage,
  languages,
  addableLanguages,
  isDisabled,
  onAdd,
  onOpen,
  onShownChange,
  onRemove,
  getRemoveLockedReason,
  onMakeDefault,
  makeDefaultLockedReason,
  defaultLanguageMenu,
  children,
}: LanguagesTableProps) => {
  const { t } = useTranslation();
  const headClass = "h-9 px-4 text-xs font-medium text-slate-500";
  // The default is what every other language falls back to, so it can't have gaps of its own.
  const getMakeDefaultLockedReason = ({ missingCount }: TLanguageRow) =>
    makeDefaultLockedReason ??
    (missingCount > 0
      ? t("workspace.translations.make_default_incomplete", { count: missingCount })
      : undefined);

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-lg border border-slate-200">
        <Table>
          <TableHeader>
            <TableRow className="bg-slate-50">
              <TableHead className={headClass}>{t("common.language")}</TableHead>
              <TableHead className={headClass}>{t("workspace.surveys.edit.translated")}</TableHead>
              <TableHead className={headClass}>{t("workspace.surveys.edit.visible")}</TableHead>
              <TableHead className={cn(headClass, "w-12")} aria-label={t("common.actions")} />
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <LanguageCell language={defaultLanguage} />
              <TableCell className="px-4 py-2.5">
                <Badge type="gray" size="normal" text={t("common.default")} />
              </TableCell>
              <TableCell className="px-4 py-2.5">
                <Switch
                  checked
                  disabled
                  aria-label={t("workspace.surveys.edit.show_language", { language: defaultLanguage.name })}
                />
              </TableCell>
              <TableCell className="px-4 py-2.5">
                {defaultLanguageMenu && (
                  <LanguageMenu language={defaultLanguage} isDisabled={isDisabled}>
                    {defaultLanguageMenu}
                  </LanguageMenu>
                )}
              </TableCell>
            </TableRow>
            {languages.map((language) => (
              <TableRow
                key={language.code}
                data-testid={`language-row-${language.code}`}
                className={cn(!isDisabled && "cursor-pointer hover:bg-slate-50")}
                onClick={isDisabled ? undefined : () => onOpen(language.code)}>
                <LanguageCell language={language} hasError={language.hasError} />
                <TableCell className="px-4 py-2.5">
                  <TranslatedCell language={language} />
                </TableCell>
                <TableCell className="px-4 py-2.5" onClick={(event) => event.stopPropagation()}>
                  <Switch
                    checked={language.isShown}
                    disabled={isDisabled}
                    aria-label={t("workspace.surveys.edit.show_language", { language: language.name })}
                    onCheckedChange={(isShown) => onShownChange(language.code, isShown)}
                  />
                </TableCell>
                <TableCell className="px-4 py-2.5" onClick={(event) => event.stopPropagation()}>
                  <LanguageMenu language={language} isDisabled={isDisabled}>
                    <LanguageMenuItem onSelect={() => onOpen(language.code)}>
                      {t("workspace.translations.edit_translations")}
                    </LanguageMenuItem>
                    <LanguageMenuItem
                      lockedReason={getMakeDefaultLockedReason(language)}
                      onSelect={() => onMakeDefault(language.code)}>
                      {t("workspace.surveys.edit.make_default")}
                    </LanguageMenuItem>
                    <LanguageMenuItem
                      isDestructive
                      lockedReason={getRemoveLockedReason?.(language.code)}
                      onSelect={() => onRemove(language.code)}>
                      {t("common.remove")}
                    </LanguageMenuItem>
                  </LanguageMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {addableLanguages.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" size="sm" variant="secondary" disabled={isDisabled}>
                  <PlusIcon />
                  {t("workspace.translations.add_language")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {addableLanguages.map(({ code, name }) => (
                  <DropdownMenuItem key={code} onClick={() => onAdd(code)}>
                    <LanguageOption name={name} code={code} />
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <ManageLanguagesLink workspaceId={workspaceId} />
        </div>
        {children}
      </div>
    </div>
  );
};

/** Opens the workspace's language settings, where the languages offered here come from. */
export const ManageLanguagesLink = ({ workspaceId }: { readonly workspaceId: string }) => {
  const { t } = useTranslation();
  return (
    <Button asChild size="sm" variant="secondary">
      <Link href={`/workspaces/${workspaceId}/settings/workspace/languages`} target="_blank">
        {t("workspace.surveys.edit.manage_languages")}
        <ArrowUpRightIcon />
      </Link>
    </Button>
  );
};
