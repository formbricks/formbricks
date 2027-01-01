"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "react-hot-toast";
import { useTranslation } from "react-i18next";
import { translateTexts } from "@/modules/ee/ai-translation/lib/api-client";
import {
  getAITranslationErrorCodeMessage,
  getAITranslationErrorMessage,
} from "@/modules/ee/ai-translation/lib/error-message";
import {
  AI_TRANSLATION_ACTIONS_PER_RUN,
  type TranslationBatchField,
  createTranslationActionBatches,
  partitionTranslationFieldsByLength,
} from "@/modules/ee/ai-translation/lib/translation-batches";
import {
  type TLanguageRow,
  type TTranslationLanguage,
  type TTranslationResult,
  type TTranslationText,
  getMissingTexts,
} from "../lib/translation-texts";

interface UseAITranslationRunInput {
  workspaceId: string;
  defaultLanguageCode: string | undefined;
  texts: readonly TTranslationText[];
  /**
   * Writes the translations into the owner's draft. The draft may have changed since they were asked for,
   * so the owner only fills a text that is still empty and whose original is still the one translated.
   */
  applyTranslations: (code: string, results: TTranslationResult[]) => void;
  /** False while a write would be lost, e.g. a save whose answer replaces the draft: results wait for it. */
  canApply?: boolean;
}

interface TRunState {
  /** The language being translated now. */
  code: string;
  /** Its texts still waiting for their translation, out of `total`. */
  keys: ReadonlySet<string>;
  total: number;
  /** The languages after it that have something to translate. */
  queuedCodes: ReadonlySet<string>;
}

interface TLanguageOutcome {
  /** Why some of the language could not be translated. */
  failure?: string;
  /** What was left out on purpose: texts over a limit, or more than one run takes. */
  notes: string[];
}

interface TLanguagePlan {
  /** The texts the language lacks, by key. */
  missing: ReadonlyMap<string, TTranslationText>;
  batches: TranslationBatchField[][];
  hasTooLongOriginals: boolean;
  /** Whether more is missing than one run takes. */
  isCutOff: boolean;
}

const planLanguage = (texts: readonly TTranslationText[], code: string): TLanguagePlan => {
  const missing = getMissingTexts(texts, code);
  const { eligible, skipped } = partitionTranslationFieldsByLength(
    missing.map(({ key, original, isRichText }) => ({ path: key, defaultText: original, isRichText }))
  );
  const batches = createTranslationActionBatches(eligible);
  return {
    missing: new Map(missing.map((text) => [text.key, text])),
    batches: batches.slice(0, AI_TRANSLATION_ACTIONS_PER_RUN),
    hasTooLongOriginals: skipped.length > 0,
    isCutOff: batches.length > AI_TRANSLATION_ACTIONS_PER_RUN,
  };
};

/** The answered translations the draft can hold: only texts that were asked for, within their caps. */
const acceptTranslations = (
  missing: ReadonlyMap<string, TTranslationText>,
  translations: Record<string, string>
): { results: TTranslationResult[]; hasTooLong: boolean } => {
  const results: TTranslationResult[] = [];
  let hasTooLong = false;
  for (const [key, value] of Object.entries(translations)) {
    const text = missing.get(key);
    if (!text) continue;
    if (text.exceedsLimit?.(value)) hasTooLong = true;
    else results.push({ key, original: text.original, value });
  }
  return { results, hasTooLong };
};

const NO_KEYS: ReadonlySet<string> = new Set();

/**
 * Fills the empty texts of one or several languages with AI, one language after another. A text that
 * already has a translation is never sent and never replaced. What was translated before a failure stays;
 * running again asks only for what is still missing. Leaving the page, or `stop`, ends the run and says so.
 */
export const useAITranslationRun = ({
  workspaceId,
  defaultLanguageCode,
  texts,
  applyTranslations,
  canApply = true,
}: UseAITranslationRunInput) => {
  const { t } = useTranslation();
  const [running, setRunning] = useState<TRunState | null>(null);
  const [failedCodes, setFailedCodes] = useState<ReadonlySet<string>>(NO_KEYS);
  // What a run reads after waiting for an answer: the values of the latest render, not of its start.
  const latest = useRef({ texts, applyTranslations, canApply });
  const announceStop = useRef(() => {});
  const runId = useRef(0);
  const waiting = useRef<(() => void)[]>([]);

  useEffect(() => {
    latest.current = { texts, applyTranslations, canApply };
    announceStop.current = () => {
      if (running) toast.success(t("workspace.translations.stopped"));
    };
    if (canApply) waiting.current.splice(0).forEach((resume) => resume());
  });

  const stop = useCallback(() => {
    runId.current += 1;
    announceStop.current();
    setRunning(null);
  }, []);

  useEffect(
    () => () => {
      runId.current += 1;
      announceStop.current();
    },
    []
  );

  const untilApplicable = () =>
    latest.current.canApply
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          waiting.current.push(resolve);
        });

  /** Translates one batch into the draft and says why it failed, if it did. */
  const translateBatch = async (
    fields: TranslationBatchField[],
    { missing }: TLanguagePlan,
    { code, sourceLanguage, id }: { code: string; sourceLanguage: string; id: number }
  ): Promise<{ failure?: string; hasTooLong?: boolean }> => {
    try {
      const { translations, errorCode } = await translateTexts(workspaceId, {
        fields,
        sourceLanguage,
        targetLanguage: code,
      });
      await untilApplicable();
      if (id !== runId.current) return {};
      const { results, hasTooLong } = acceptTranslations(missing, translations);
      if (results.length > 0) latest.current.applyTranslations(code, results);
      // Some of the batch's model calls failed: what did translate is kept, and the reason is shown.
      return { hasTooLong, failure: errorCode ? getAITranslationErrorCodeMessage(errorCode, t) : undefined };
    } catch (error) {
      return { failure: getAITranslationErrorMessage(error, t) };
    }
  };

  const translateLanguage = async (
    code: string,
    sourceLanguage: string,
    id: number,
    queuedCodes: ReadonlySet<string>
  ): Promise<TLanguageOutcome> => {
    const plan = planLanguage(latest.current.texts, code);
    const keys = new Set(plan.batches.flat().map(({ path }) => path));
    const total = keys.size;
    setRunning({ code, keys: new Set(keys), total, queuedCodes });

    let isOverLimit = false;
    for (const fields of plan.batches) {
      const { failure, hasTooLong } = await translateBatch(fields, plan, { code, sourceLanguage, id });
      if (failure || id !== runId.current) return { failure, notes: [] };
      isOverLimit ||= !!hasTooLong;
      fields.forEach(({ path }) => keys.delete(path));
      setRunning({ code, keys: new Set(keys), total, queuedCodes });
    }

    const notes: string[] = [];
    if (plan.hasTooLongOriginals) notes.push(t("workspace.surveys.edit.ai_translation_field_too_long"));
    if (plan.isCutOff) notes.push(t("workspace.surveys.edit.ai_translation_run_limit_reached"));
    return { failure: isOverLimit ? t("workspace.translations.ai_result_too_long") : undefined, notes };
  };

  /**
   * Translates every missing text of `languages`; the toast at the end says how it went, a failure in the
   * words of `getFailureMessage`.
   */
  const translate = async (
    languages: readonly TTranslationLanguage[],
    getFailureMessage: (failed: readonly { name: string; reason: string }[]) => string
  ) => {
    if (!defaultLanguageCode || running) return;
    const id = ++runId.current;
    const failed: { name: string; reason: string }[] = [];
    const notes = new Set<string>();
    const codes = new Set(languages.map(({ code }) => code));
    setFailedCodes((current) => new Set([...current].filter((code) => !codes.has(code))));

    for (const [index, { code, name }] of languages.entries()) {
      const queued = languages
        .slice(index + 1)
        .filter((next) => getMissingTexts(latest.current.texts, next.code).length > 0);
      const queuedCodes = new Set(queued.map((next) => next.code));
      const outcome = await translateLanguage(code, defaultLanguageCode, id, queuedCodes);
      if (id !== runId.current) return;
      outcome.notes.forEach((note) => notes.add(note));
      if (outcome.failure) {
        failed.push({ name, reason: outcome.failure });
        setFailedCodes((current) => new Set([...current, code]));
      }
    }
    setRunning(null);

    if (failed.length > 0) {
      toast.error(getFailureMessage(failed));
    } else if (notes.size > 0) {
      toast.error([...notes].join(" "));
    } else {
      toast.success(t("workspace.surveys.edit.ai_translation_complete"));
    }
  };

  return {
    isRunning: running !== null,
    runningCode: running?.code ?? null,
    runningKeys: running?.keys ?? NO_KEYS,
    /** How far the language being translated is. */
    progress: running ? { done: running.total - running.keys.size, total: running.total } : null,
    queuedCodes: running?.queuedCodes ?? NO_KEYS,
    failedCodes,
    /** One language, from the dialog: a failure says why. */
    translateOne: (language: TTranslationLanguage) => translate([language], ([{ reason }]) => reason),
    /** Every language, from the table: a failure says which, since each may have its own reason. */
    translateAll: (languages: readonly TTranslationLanguage[]) =>
      translate(languages, (failed) =>
        t("workspace.translations.failed_for", { languages: failed.map(({ name }) => name).join(", ") })
      ),
    /** Forgets that a language failed, e.g. once it is removed and added again. */
    clearFailure: (code: string) =>
      setFailedCodes((current) => new Set([...current].filter((failedCode) => failedCode !== code))),
    stop,
  };
};

export type TAITranslationRun = ReturnType<typeof useAITranslationRun>;

/** What the languages table shows of a language while, and after, translations are written with AI. */
export const getLanguageRow = (
  texts: readonly TTranslationText[],
  code: string,
  run: Pick<TAITranslationRun, "runningCode" | "failedCodes" | "progress" | "queuedCodes">
): Pick<TLanguageRow, "missingCount" | "status" | "progress"> => {
  const missingCount = getMissingTexts(texts, code).length;
  if (run.runningCode === code) {
    return { missingCount, status: "translating", progress: run.progress ?? undefined };
  }
  if (run.queuedCodes.has(code)) return { missingCount, status: "queued" };
  return { missingCount, status: run.failedCodes.has(code) ? "failed" : undefined };
};
