"use client";

import { AlertTriangleIcon, InfoIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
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
import type { TTranslationsPreviewRead } from "@/modules/survey/translations-excel/types";
import { Alert, AlertDescription, AlertTitle } from "@/modules/ui/components/alert";
import { Button } from "@/modules/ui/components/button";
import { Checkbox } from "@/modules/ui/components/checkbox";
import { DialogBody, DialogFooter } from "@/modules/ui/components/dialog";
import { Label } from "@/modules/ui/components/label";
import { LoadingSpinner } from "@/modules/ui/components/loading-spinner";
import { createLanguage } from "../lib/api-client";
import { uploadTranslationsFile } from "../lib/translations-api-client";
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

const FLAGGED_LIMIT = 100;
const NOTE_LIMIT = 100;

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

const LanguagesSection = ({ preview }: Readonly<{ preview: TTranslationsPreview }>) => {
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
                  code: clipEcho(language.header) || language.canonicalCode,
                })
              : t("workspace.surveys.translations.import.language_add", {
                  code:
                    clipEcho(language.header) || language.workspaceLanguage?.code || language.canonicalCode,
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
}: Readonly<{
  preview: TTranslationsPreview;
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
        testId="translations-preview-source-table"
        maxRows={50}
      />
    </section>
  );
};

const ChangesSection = ({ preview }: Readonly<{ preview: TTranslationsPreview }>) => {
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
        testId="translations-preview-changes-table"
      />
    </section>
  );
};

const FlaggedSection = ({ preview }: Readonly<{ preview: TTranslationsPreview }>) => {
  const { t } = useTranslation();
  const flagged = preview.issues.filter(({ severity }) => severity !== "info");
  if (flagged.length === 0) return null;
  const shown = flagged.slice(0, FLAGGED_LIMIT);
  return (
    <section className="space-y-1" data-testid="translations-import-flagged">
      <h4 className="font-medium text-slate-800">
        {t("workspace.surveys.translations.import.flagged_title")}
      </h4>
      <ul className="space-y-1">
        {shown.map((issue, index) => (
          <li
            key={`${issue.code}-${issue.row ?? ""}-${issue.language ?? ""}-${index}`}
            className="flex items-start gap-2 text-xs text-slate-600">
            <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-amber-600" aria-hidden />
            <span>{getTranslationsIssueLine(issue, t)}</span>
          </li>
        ))}
      </ul>
      {flagged.length > FLAGGED_LIMIT ? (
        <p className="text-xs text-slate-500">
          {t("workspace.surveys.translations.import.flagged_more", {
            count: flagged.length - FLAGGED_LIMIT,
          })}
        </p>
      ) : null}
    </section>
  );
};

const NotesSection = ({ preview }: Readonly<{ preview: TTranslationsPreview }>) => {
  const { t } = useTranslation();
  const notes = preview.issues
    .filter(
      ({ code }) =>
        code === "removed_language" || code === "language_empty" || code === "language_not_applied"
    )
    .slice(0, NOTE_LIMIT);
  if (notes.length === 0) return null;

  return (
    <section className="space-y-1" data-testid="translations-import-notes">
      <h4 className="font-medium text-slate-800">{t("workspace.surveys.translations.import.notes_title")}</h4>
      <ul className="space-y-1 text-xs text-slate-500">
        {notes.map((issue, index) => (
          <li key={`${issue.code}-${issue.language ?? ""}-${index}`} className="flex items-start gap-2">
            <InfoIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{getTranslationsIssueLine(issue, t)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
};

const ReadyBody = ({
  preview,
  includeSource,
  setIncludeSource,
  isApplying,
}: Readonly<{
  preview: TTranslationsPreview;
  includeSource: boolean;
  setIncludeSource: (include: boolean) => void;
  isApplying: boolean;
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
      <LanguagesSection preview={preview} />
      <SourceSection
        preview={preview}
        includeSource={includeSource}
        setIncludeSource={setIncludeSource}
        disabled={isApplying}
      />
      <ChangesSection preview={preview} />
      <FlaggedSection preview={preview} />
      <NotesSection preview={preview} />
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
  const { t } = useTranslation();
  const [state, setState] = useState<TPreviewState>({ status: "loading" });
  const [read, setRead] = useState<TTranslationsPreviewRead | null>(null);
  const [includeSource, setIncludeSource] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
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
