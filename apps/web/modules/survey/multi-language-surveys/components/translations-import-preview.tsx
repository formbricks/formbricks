"use client";

import type { TFunction } from "i18next";
import { AlertTriangleIcon, CheckIcon, InfoIcon, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import type { Language } from "@formbricks/database/prisma-browser";
import { normalizeLanguageCode } from "@formbricks/i18n-utils/canonical";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { API_MUTATION_TIMEOUT_MS } from "@/modules/api/lib/internal-api-client";
import { reviveTimestamps } from "@/modules/api/lib/json-timestamps";
import { V3ApiError, getV3ApiErrorMessage } from "@/modules/api/lib/v3-client";
import { getWorkspaceLanguages } from "@/modules/survey/editor/lib/api-client";
import { applyTranslationsPreview, createPreviewLanguages } from "@/modules/survey/translations-excel/apply";
import { clipEcho } from "@/modules/survey/translations-excel/format";
import {
  type TTranslationsPreview,
  TranslationsPreviewError,
  buildTranslationsPreview,
} from "@/modules/survey/translations-excel/preview";
import type { TTranslationsIssue, TTranslationsPreviewRead } from "@/modules/survey/translations-excel/types";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import { DialogBody, DialogFooter } from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { createLanguage } from "../lib/api-client";
import { uploadTranslationsFile } from "../lib/translations-api-client";
import {
  type TTranslationsIssueGroup,
  createLanguageNamer,
  describeQuestion,
  getTranslationsIssueGroup,
} from "../lib/translations-display";
import { getTranslationsErrorMessage } from "../lib/translations-import-errors";
import { getTranslationsIssueLine } from "../lib/translations-report";
import { TranslationsPreviewTable } from "./translations-preview-table";

type TPreviewState =
  | { status: "loading" }
  | { status: "error"; error: unknown }
  | { status: "ready"; preview: TTranslationsPreview };

interface TranslationsImportLoaderProps {
  file: File;
  setOpen: (open: boolean) => void;
  localSurvey: TSurvey;
  persistedSurvey: TSurvey;
  workspaceLanguages: Language[];
  canManageWorkspace: boolean;
  onWorkspaceLanguageCreated: (language: Language) => void;
  /** Lets the dialog hold its close paths while an Apply is in flight. */
  onApplyingChange?: (applying: boolean) => void;
  onApply: (survey: TSurvey) => void;
}

const ISSUE_LIMIT = 100;

/** How the dialog names things: questions from the survey the preview was built from, languages by name. */
type TPreviewNaming = {
  survey: TSurvey;
  nameLanguage: (code: string) => string;
};

const LoadingBody = () => {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col items-center justify-center gap-3 py-10 text-sm text-slate-600">
      <LoadingSpinner />
      <p>{t("workspace.surveys.translations.import.reading")}</p>
    </div>
  );
};

const ErrorBody = ({ message }: Readonly<{ message: string }>) => {
  const { t } = useTranslation();
  return (
    <Alert variant="error" alertRole="alert">
      <AlertTitle>{t("workspace.surveys.translations.import.upload_failed")}</AlertTitle>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
};

const LanguagesSection = ({
  preview,
  naming,
}: Readonly<{ preview: TTranslationsPreview; naming: TPreviewNaming }>) => {
  const { t } = useTranslation();
  const languages = preview.languages.filter(
    (language) => language.status === "add-to-survey" || language.status === "create-in-workspace"
  );
  if (languages.length === 0) return null;

  return (
    <section className="space-y-1" data-testid="translations-import-languages">
      <h4 className="font-medium text-slate-800">
        {t("workspace.surveys.translations.import.languages_title")}
      </h4>
      <ul className="list-disc space-y-0.5 pl-5 text-slate-600">
        {languages.map((language) => (
          <li key={language.canonicalCode}>
            {language.status === "create-in-workspace"
              ? t("workspace.surveys.translations.import.language_create", {
                  code: naming.nameLanguage(language.canonicalCode) || clipEcho(language.header),
                })
              : t("workspace.surveys.translations.import.language_add", {
                  code: naming.nameLanguage(language.workspaceLanguage?.code ?? language.canonicalCode),
                })}
          </li>
        ))}
      </ul>
      <p className="text-xs text-slate-500">
        {t("workspace.surveys.translations.import.language_enabled_hint")}
      </p>
    </section>
  );
};

const SourceSection = ({
  preview,
  includeSource,
  setIncludeSource,
  disabled,
  naming,
}: Readonly<{
  preview: TTranslationsPreview;
  naming: TPreviewNaming;
  includeSource: boolean;
  setIncludeSource: (include: boolean) => void;
  /** Apply is in flight: the choice it is using must not change under it. */
  disabled: boolean;
}>) => {
  const { t } = useTranslation();
  if (preview.sourceChanges.length === 0) return null;

  return (
    <section className="space-y-2" data-testid="translations-import-source">
      <Alert variant="warning" alertRole="status">
        <AlertTitle>{t("workspace.surveys.translations.import.source_title")}</AlertTitle>
        <AlertDescription>{t("workspace.surveys.translations.import.source_warning")}</AlertDescription>
      </Alert>
      <div className="flex items-start gap-2">
        <Checkbox
          id="translations-import-source-checkbox"
          checked={includeSource}
          disabled={disabled}
          onCheckedChange={(checked) => setIncludeSource(checked === true)}
        />
        <div className="space-y-0.5">
          <Label htmlFor="translations-import-source-checkbox">
            {t("workspace.surveys.translations.import.source_apply", {
              count: preview.sourceChanges.length,
            })}
          </Label>
          <p className="text-xs text-slate-500">
            {t("workspace.surveys.translations.import.source_apply_hint")}
          </p>
        </div>
      </div>
      <TranslationsPreviewTable
        changes={preview.sourceChanges}
        survey={naming.survey}
        nameLanguage={naming.nameLanguage}
        testId="translations-preview-source-table"
        maxRows={50}
      />
    </section>
  );
};

const ChangesSection = ({
  preview,
  naming,
}: Readonly<{ preview: TTranslationsPreview; naming: TPreviewNaming }>) => {
  const { t } = useTranslation();
  if (preview.translationChanges.length === 0) return null;
  return (
    <section className="space-y-2" data-testid="translations-import-changes">
      <h4 className="font-medium text-slate-800">
        {t("workspace.surveys.translations.import.changes_title", {
          count: preview.translationChanges.length,
        })}
      </h4>
      <TranslationsPreviewTable
        changes={preview.translationChanges}
        survey={naming.survey}
        nameLanguage={naming.nameLanguage}
        testId="translations-preview-changes-table"
      />
    </section>
  );
};

/** A question is named in a report line by its words in the editor, not by its id. */
const nameIssueElement = (issue: TTranslationsIssue, survey: TSurvey): TTranslationsIssue => {
  const elementId = issue.params?.elementId;
  if (typeof elementId !== "string") return issue;
  const element = survey.blocks.flatMap((block) => block.elements).find(({ id }) => id === elementId);
  return element
    ? { ...issue, params: { ...issue.params, elementId: describeQuestion(element, survey) } }
    : issue;
};

const ISSUE_SECTIONS: {
  group: Exclude<TTranslationsIssueGroup, "hidden">;
  /** A literal `t()` call per section, so the translation scanner sees each key. */
  title: (t: TFunction) => string;
  testId: string;
  Icon: LucideIcon;
  iconClassName: string;
}[] = [
  {
    group: "skipped",
    title: (t) => t("workspace.surveys.translations.import.skipped_title"),
    testId: "translations-import-skipped",
    Icon: AlertTriangleIcon,
    iconClassName: "text-amber-600",
  },
  {
    group: "applied",
    title: (t) => t("workspace.surveys.translations.import.applied_title"),
    testId: "translations-import-applied",
    Icon: CheckIcon,
    iconClassName: "text-slate-500",
  },
  {
    group: "check",
    title: (t) => t("workspace.surveys.translations.import.check_title"),
    testId: "translations-import-check",
    Icon: AlertTriangleIcon,
    iconClassName: "text-amber-600",
  },
  {
    group: "unchanged",
    title: (t) => t("workspace.surveys.translations.import.notes_title"),
    testId: "translations-import-notes",
    Icon: InfoIcon,
    iconClassName: "text-slate-400",
  },
];

/**
 * The report, by what happened: cells that did not come in, cells that came in after being cleaned, what to
 * check before Save, and languages left as they are.
 */
const IssueSections = ({
  preview,
  naming,
}: Readonly<{ preview: TTranslationsPreview; naming: TPreviewNaming }>) => {
  const { t } = useTranslation();
  return (
    <>
      {ISSUE_SECTIONS.map(({ group, title, testId, Icon, iconClassName }) => {
        const issues = preview.issues.filter(({ code }) => getTranslationsIssueGroup(code) === group);
        if (issues.length === 0) return null;
        return (
          <section key={group} className="space-y-1" data-testid={testId}>
            <h4 className="font-medium text-slate-800">{title(t)}</h4>
            <ul className="space-y-1">
              {issues.slice(0, ISSUE_LIMIT).map((issue, index) => (
                <li
                  key={`${issue.code}-${issue.row ?? ""}-${issue.language ?? ""}-${index}`}
                  className="flex items-start gap-2 text-xs text-slate-600">
                  <Icon className={`mt-0.5 size-3.5 shrink-0 ${iconClassName}`} aria-hidden />
                  <span>
                    {getTranslationsIssueLine(nameIssueElement(issue, naming.survey), t, naming.nameLanguage)}
                  </span>
                </li>
              ))}
            </ul>
            {issues.length > ISSUE_LIMIT ? (
              <p className="text-xs text-slate-500">
                {t("workspace.surveys.translations.import.flagged_more", {
                  count: issues.length - ISSUE_LIMIT,
                })}
              </p>
            ) : null}
          </section>
        );
      })}
    </>
  );
};

const ReadyBody = ({
  preview,
  includeSource,
  setIncludeSource,
  isApplying,
  naming,
}: Readonly<{
  preview: TTranslationsPreview;
  includeSource: boolean;
  setIncludeSource: (include: boolean) => void;
  isApplying: boolean;
  naming: TPreviewNaming;
}>) => {
  const { t } = useTranslation();
  return (
    <div className="space-y-5 text-sm" data-testid="translations-import-preview">
      <p className="text-slate-600">
        {t("workspace.surveys.translations.import.summary", {
          translations: preview.counts.translations,
          source: preview.counts.source,
          languages: preview.counts.languagesAdded + preview.counts.languagesCreated,
        })}
      </p>
      {!preview.hasChanges ? (
        <Alert variant="info" alertRole="status">
          <AlertTitle>{t("workspace.surveys.translations.import.no_changes_title")}</AlertTitle>
          <AlertDescription>
            {t("workspace.surveys.translations.import.no_changes_description")}
          </AlertDescription>
        </Alert>
      ) : null}
      <LanguagesSection preview={preview} naming={naming} />
      <SourceSection
        preview={preview}
        naming={naming}
        includeSource={includeSource}
        setIncludeSource={setIncludeSource}
        disabled={isApplying}
      />
      <ChangesSection preview={preview} naming={naming} />
      <IssueSections preview={preview} naming={naming} />
    </div>
  );
};

/**
 * Loads one uploaded translations workbook and renders the dialog body and footer: the preview, the
 * source-text opt-in, and Apply. Keyed by the file in the shell, so each file starts from a clean state.
 */
export const TranslationsImportLoader = ({
  file,
  setOpen,
  localSurvey,
  persistedSurvey,
  workspaceLanguages,
  canManageWorkspace,
  onWorkspaceLanguageCreated,
  onApplyingChange,
  onApply,
}: Readonly<TranslationsImportLoaderProps>) => {
  const { t, i18n } = useTranslation();
  const [state, setState] = useState<TPreviewState>({ status: "loading" });
  const [read, setRead] = useState<TTranslationsPreviewRead | null>(null);
  const [includeSource, setIncludeSource] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  // The survey the preview names its rows from: the one the file was chosen in, like the preview itself.
  const [surveyAtUpload] = useState(localSurvey);
  const isMounted = useRef(true);
  // The survey the editor holds now: `contextAtUpload` is the copy the preview was built from, and Apply
  // must write onto whatever the editor holds when it runs.
  const latestSurvey = useRef(localSurvey);
  // The preview is built once, from the editor state the file was chosen in. Creating a workspace
  // language at Apply changes `workspaceLanguages`, which must not trigger a second upload.
  const contextAtUpload = useRef({
    localSurvey,
    persistedSurvey,
    workspaceLanguages,
    canManageWorkspace,
    fallbackDefault: t("workspace.surveys.edit.please_specify"),
  });

  useEffect(() => {
    latestSurvey.current = localSurvey;
  }, [localSurvey]);

  useEffect(() => {
    // StrictMode mounts, unmounts and mounts again in development; setting it here restores the flag.
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  useEffect(() => {
    const context = contextAtUpload.current;
    const controller = new AbortController();
    uploadTranslationsFile({
      surveyId: context.localSurvey.id,
      file,
      signal: controller.signal,
    })
      .then((next) => {
        if (controller.signal.aborted) return;
        setRead(next);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({ status: "error", error });
      });
    return () => controller.abort();
  }, [file]);

  // The preview is a pure function of the file and the editor state it was chosen in, so it is rebuilt when
  // the source checkbox changes: a translation's recalls are checked against the source Apply will write.
  useEffect(() => {
    if (!read) return;
    const context = contextAtUpload.current;
    try {
      const preview = buildTranslationsPreview({
        localSurvey: context.localSurvey,
        persistedSurvey: context.persistedSurvey,
        read,
        workspaceLanguages: context.workspaceLanguages,
        canManageWorkspace: context.canManageWorkspace,
        fallbackDefault: context.fallbackDefault,
        includeSource,
      });
      setState({ status: "ready", preview });
    } catch (error) {
      setState({ status: "error", error });
    }
  }, [read, includeSource]);

  const errorMessage = (error: unknown): string => {
    if (error instanceof TranslationsPreviewError) {
      switch (error.reason) {
        case "no_default_language":
          return t("workspace.surveys.translations.import.errors.no_default_language");
        case "no_matching_rows":
          return t("workspace.surveys.translations.import.errors.no_matching_rows");
        default: {
          const unhandled: never = error.reason;
          return t("workspace.surveys.translations.import.upload_failed", { reason: unhandled });
        }
      }
    }
    // The alert's title is already "Upload failed", so the fallback body says what to do instead.
    return getTranslationsErrorMessage(error, t) ?? t("common.try_again");
  };

  const handleApply = async () => {
    if (state.status !== "ready") return;
    const context = contextAtUpload.current;
    setIsApplying(true);
    onApplyingChange?.(true);
    try {
      const createdLanguages = await createPreviewLanguages({
        preview: state.preview,
        createWorkspaceLanguage: async (code) => {
          const workspaceId = context.localSurvey.workspaceId;
          try {
            const created = await createLanguage(workspaceId, { code, alias: null });
            const language: Language = {
              ...reviveTimestamps(created),
              workspaceId,
            };
            onWorkspaceLanguageCreated(language);
            return language;
          } catch (error) {
            // Another editor created this language after the upload (or the create landed and its answer
            // was lost): use the workspace's copy instead of dropping the whole column.
            if (error instanceof V3ApiError && error.status === 409) {
              const wanted = normalizeLanguageCode(code);
              const languages = await getWorkspaceLanguages(workspaceId, {
                // The creation's own timeout does not cover this lookup: bound it too, and let a timeout
                // fall through to the per-language failure instead of holding the non-dismissible dialog.
                signal: AbortSignal.timeout(API_MUTATION_TIMEOUT_MS),
              });
              const match = languages.find(
                ({ code: existing }) =>
                  existing === code || (wanted !== null && normalizeLanguageCode(existing) === wanted)
              );
              if (match) {
                onWorkspaceLanguageCreated(match);
                return match;
              }
            }
            throw error;
          }
        },
      });
      if (!isMounted.current) return;
      const result = applyTranslationsPreview({
        localSurvey: latestSurvey.current,
        preview: state.preview,
        includeSource,
        createdLanguages,
      });
      onApply(result.survey);
      setOpen(false);

      const failedLanguage = result.issues.some(
        (issue) => issue.code === "language_not_in_workspace" && issue.params?.reason === "create_failed"
      );
      if (failedLanguage) {
        toast.error(t("workspace.surveys.translations.import.create_failed"));
      } else if (result.applied.skipped > 0) {
        toast.error(
          t("workspace.surveys.translations.import.skipped_missing_text", {
            count: result.applied.skipped,
          })
        );
      } else if (
        result.applied.translations === 0 &&
        result.applied.source === 0 &&
        result.applied.languagesAdded === 0
      ) {
        toast(t("workspace.surveys.translations.import.nothing_applied"));
      } else {
        toast.success(
          t("workspace.surveys.translations.import.applied", {
            translations: result.applied.translations,
            source: result.applied.source,
            languages: result.applied.languagesAdded,
          })
        );
      }
    } catch (error) {
      if (!isMounted.current) return;
      toast.error(getV3ApiErrorMessage(error, t("workspace.surveys.translations.import.apply_failed")));
    } finally {
      setIsApplying(false);
      onApplyingChange?.(false);
    }
  };

  const naming = useMemo<TPreviewNaming>(
    () => ({ survey: surveyAtUpload, nameLanguage: createLanguageNamer(surveyAtUpload, i18n.language) }),
    [surveyAtUpload, i18n.language]
  );

  const preview = state.status === "ready" ? state.preview : null;
  const canApply =
    preview !== null &&
    (preview.translationChanges.length > 0 || (includeSource && preview.sourceChanges.length > 0));

  return (
    <>
      <DialogBody>
        {state.status === "loading" ? <LoadingBody /> : null}
        {state.status === "error" ? <ErrorBody message={errorMessage(state.error)} /> : null}
        {preview ? (
          <ReadyBody
            preview={preview}
            includeSource={includeSource}
            setIncludeSource={setIncludeSource}
            isApplying={isApplying}
            naming={naming}
          />
        ) : null}
      </DialogBody>
      <DialogFooter>
        <Button variant="secondary" onClick={() => setOpen(false)} disabled={isApplying}>
          {t("common.cancel")}
        </Button>
        <Button
          data-testid="translations-import-apply"
          onClick={() => void handleApply()}
          disabled={!canApply || isApplying}
          loading={isApplying}>
          {t("workspace.surveys.translations.import.apply")}
        </Button>
      </DialogFooter>
    </>
  );
};
