"use client";

import { keepPreviousData, queryOptions, useQuery } from "@tanstack/react-query";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import { getTextContent } from "@formbricks/types/surveys/validation";
import { replaceRecallInfoWithUnderline, replaceRecallTokens } from "@/lib/utils/recall";
import { getApiData } from "@/modules/api/lib/internal-api-client";
import {
  type TWorkflowSurveyOption,
  buildWorkflowSurveySearchQuery,
  toWorkflowSurveyOption,
} from "@/modules/ee/workflows/lib/workflow-survey-search";

export type { TWorkflowSurveyOption } from "@/modules/ee/workflows/lib/workflow-survey-search";

interface TWorkflowSurveyEnding {
  id: string;
  label: string;
}

// The v3 survey endpoint serializes i18n strings as a language-keyed map (e.g.
// `headline = { "en-US": "Thanks!" }`), not the canonical `headline.default` shape — so read the
// value under the survey's `defaultLanguage` (falling back to any string), stripped to plain text.
interface RawEnding {
  id?: string;
  type?: unknown;
  headline?: Record<string, unknown>;
  label?: unknown;
}

const pickDefaultLanguageString = (value: unknown, defaultLanguage: string): string | null => {
  if (!value || typeof value !== "object") return null;
  const map = value as Record<string, unknown>;
  const direct = map[defaultLanguage];
  if (typeof direct === "string" && direct.trim()) return direct;
  for (const entry of Object.values(map)) {
    if (typeof entry === "string" && entry.trim()) return entry;
  }
  return null;
};

/**
 * What each recall-able id in the survey renders as: element headlines, variable names, and hidden
 * field ids — the same three sources `getRecallItemLabel` resolves against in the survey editor.
 * Built from the v3 payload rather than reusing `recallToHeadline`, which expects the canonical
 * `TSurvey` i18n shape (`headline.default`) and not the language-keyed map v3 serializes.
 *
 * A `Map`, not an object: ids are survey-authored keys, and an object lookup would answer an id such as
 * `constructor` with something off `Object.prototype`. Passed as-is to the renderer that looks labels up.
 */
export type TRecallLabels = Map<string, string>;

/** `GET /api/v3/surveys/{id}` as the editor reads it: untyped below the fields each hook checks. */
export interface TRawWorkflowSurvey {
  id?: unknown;
  name?: unknown;
  visibility?: unknown;
  type?: string;
  archivedAt?: string | null;
  defaultLanguage?: unknown;
  endings?: unknown;
  blocks?: unknown;
  hiddenFields?: unknown;
  variables?: unknown;
  embeddedFields?: { name: string; storageKey: string; source: string; locked: boolean }[];
}

/**
 * One survey, fetched once and shared by every editor hook that reads it (the trigger's endings, the
 * Create invite panel): each derives what it needs with `select` from the same cache entry.
 */
export const workflowSurveyQueryOptions = (surveyId: string) =>
  queryOptions({
    queryKey: ["workflow-survey", surveyId],
    queryFn: ({ signal }) => getApiData<TRawWorkflowSurvey>(`/api/v3/surveys/${surveyId}`, { signal }),
  });

/** The survey's default language, or "default" for a payload that names none. */
export const getRawSurveyDefaultLanguage = (survey: TRawWorkflowSurvey): string =>
  typeof survey.defaultLanguage === "string" && survey.defaultLanguage.length > 0
    ? survey.defaultLanguage
    : "default";

/** The v3 payload is untyped at this point, so walk blocks → elements defensively. */
export const rawElementsFromBlocks = (blocks: unknown): unknown[] =>
  (Array.isArray(blocks) ? blocks : []).flatMap((block: unknown): unknown[] => {
    const elements = (block as { elements?: unknown } | null)?.elements;
    return Array.isArray(elements) ? elements : [];
  });

/** The labels of a Form fields question's fields, each under its path (`<question id>.<field id>`). */
const collectFormFieldLabels = (
  elementId: string,
  fields: unknown,
  defaultLanguage: string,
  labels: TRecallLabels
): void => {
  for (const field of Array.isArray(fields) ? fields : []) {
    const { id, label } = (field ?? {}) as { id?: unknown; label?: unknown };
    const text = pickDefaultLanguageString(label, defaultLanguage);
    if (typeof id === "string" && text) labels.set(toFormFieldPath(elementId, id), getTextContent(text));
  }
};

export const collectElementLabels = (blocks: unknown, defaultLanguage: string): TRecallLabels => {
  const labels: TRecallLabels = new Map();
  for (const element of rawElementsFromBlocks(blocks)) {
    const { id, headline, fields } = (element ?? {}) as {
      id?: unknown;
      headline?: unknown;
      fields?: unknown;
    };
    if (typeof id !== "string" || !id) continue;
    const headlineText = pickDefaultLanguageString(headline, defaultLanguage);
    if (headlineText) labels.set(id, getTextContent(headlineText));
    collectFormFieldLabels(id, fields, defaultLanguage, labels);
  }
  return labels;
};

const collectVariableLabels = (variables: unknown): TRecallLabels => {
  const labels: TRecallLabels = new Map();
  for (const variable of Array.isArray(variables) ? variables : []) {
    const { id, name } = (variable ?? {}) as { id?: unknown; name?: unknown };
    if (typeof id === "string" && id && typeof name === "string") labels.set(id, name);
  }
  return labels;
};

/** A hidden field recalls as its own id. */
const collectHiddenFieldLabels = (hiddenFields: unknown): TRecallLabels => {
  const labels: TRecallLabels = new Map();
  const fieldIds = (hiddenFields as { fieldIds?: unknown } | null | undefined)?.fieldIds;
  for (const fieldId of Array.isArray(fieldIds) ? fieldIds : []) {
    if (typeof fieldId === "string" && fieldId) labels.set(fieldId, fieldId);
  }
  return labels;
};

const buildRecallLabels = (data: TRawWorkflowSurvey, defaultLanguage: string): TRecallLabels =>
  new Map([
    // Later entries win, so the order spells out `getRecallItemLabel`'s precedence: a hidden field
    // beats an element, and an element beats a variable.
    ...collectVariableLabels(data.variables),
    ...collectElementLabels(data.blocks, defaultLanguage),
    ...collectHiddenFieldLabels(data.hiddenFields),
  ]);

/**
 * Resolves `#recall:<id>/fallback:<text>#` tokens to the label the survey editor shows, prefixed
 * with `@` as the editor's own ending picker does. A token whose target no longer exists resolves to
 * its fallback text rather than leaking a raw cuid into the picker.
 */
const resolveRecall = (text: string, recallLabels: TRecallLabels): string =>
  replaceRecallTokens(text, (recallItemId, fallback) => {
    const label = recallLabels.get(recallItemId);
    if (label === undefined) return fallback.replaceAll("nbsp", " ");
    // A recalled headline can itself recall. The editor blanks the inner token instead of resolving
    // it recursively.
    return `@${replaceRecallInfoWithUnderline(label)}`;
  });

const endingDisplayLabel = (raw: RawEnding, defaultLanguage: string, recallLabels: TRecallLabels): string => {
  const id = typeof raw.id === "string" ? raw.id : "";
  if (raw.type === "endScreen") {
    const headlineText = pickDefaultLanguageString(raw.headline, defaultLanguage);
    if (headlineText) {
      const stripped = getTextContent(resolveRecall(headlineText, recallLabels));
      if (stripped) return stripped;
    }
  } else if (raw.type === "redirectToUrl") {
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (label) return label;
  }
  return id;
};

const isEndingArray = (value: unknown): value is RawEnding[] =>
  Array.isArray(value) && value.every((entry) => entry && typeof entry === "object");

/** The pickers' search (`buildWorkflowSurveySearchQuery`); the previous results stay while the next loads. */
export const workflowSurveySearchQueryOptions = (input: {
  workspaceId: string;
  search: string;
  linkOnly: boolean;
}) =>
  queryOptions({
    queryKey: ["workflow-survey-search", input.workspaceId, input.linkOnly, input.search],
    queryFn: async ({ signal }): Promise<TWorkflowSurveyOption[]> => {
      const rows = await getApiData<unknown[]>(
        `/api/v3/surveys?${buildWorkflowSurveySearchQuery(input).toString()}`,
        {
          signal,
        }
      );
      return rows.flatMap((row) => toWorkflowSurveyOption(row) ?? []);
    },
    enabled: input.workspaceId !== "",
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  });

/**
 * One survey as a picker option (its name, type and visibility), from the cache entry every editor hook
 * shares (`workflowSurveyQueryOptions`). `survey` is null while loading, when nothing is picked, and when
 * it can't be read (deleted, or not visible to the member); `isMissing` tells the last case apart.
 */
export const useWorkflowSurvey = (surveyId: string | null) => {
  const query = useQuery({
    ...workflowSurveyQueryOptions(surveyId ?? ""),
    enabled: Boolean(surveyId),
    select: toWorkflowSurveyOption,
  });
  return { survey: query.data ?? null, isLoading: query.isLoading, isMissing: query.isError };
};

/** The endings of a fetched survey, with the survey's own id (see `resolvedSurveyId`). */
const selectSurveyEndings = (
  survey: TRawWorkflowSurvey
): { surveyId: string | null; endings: TWorkflowSurveyEnding[] } => {
  const surveyId = typeof survey.id === "string" ? survey.id : null;
  // Throw on a malformed shape rather than returning an empty list: a "successful" empty result
  // is indistinguishable from "all endings deleted" and would trigger a destructive auto-prune.
  if (!isEndingArray(survey.endings)) {
    throw new Error(`Unexpected survey endings response shape for survey ${surveyId ?? "unknown"}`);
  }
  const defaultLanguage = getRawSurveyDefaultLanguage(survey);
  const recallLabels = buildRecallLabels(survey, defaultLanguage);
  const endings: TWorkflowSurveyEnding[] = survey.endings
    .filter((raw): raw is RawEnding & { id: string } => typeof raw.id === "string" && raw.id.length > 0)
    .map((raw) => ({ id: raw.id, label: endingDisplayLabel(raw, defaultLanguage, recallLabels) }));
  return { surveyId, endings };
};

export const useWorkflowSurveyEndings = (surveyId: string | null | undefined) => {
  const query = useQuery({
    ...workflowSurveyQueryOptions(surveyId ?? ""),
    enabled: Boolean(surveyId),
    select: selectSurveyEndings,
  });
  return {
    ...query,
    endings: query.data?.endings ?? [],
    // The survey the cached endings belong to. Callers pruning stored ids must check it — reading a
    // previous survey's (or unsettled) response as the current one would delete a valid selection.
    resolvedSurveyId: query.data?.surveyId ?? null,
  };
};
