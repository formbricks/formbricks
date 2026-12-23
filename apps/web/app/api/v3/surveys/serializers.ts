import { normalizeLanguageCode } from "@formbricks/i18n-utils/canonical";
import type { TSurvey as TInternalSurvey } from "@formbricks/types/surveys/types";
import {
  type TSurveyAccess,
  deriveSurveyAccess,
  getReportedVisibility,
  serializeSurveyOwner,
} from "@/lib/survey/visibility/access";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import type { TSurveyVisibilityGates } from "@/lib/survey/visibility/gates";
import { toCustomCssSource } from "@/modules/custom-css/lib/source";
import type { TSurvey as TSurveyListRecord } from "@/modules/survey/list/types/surveys";
import { surveyToV3Distribution, surveyToV3Targeting } from "./distribution";
import { toV3SurveyEmbeddedFields } from "./embedded-fields";
import { isInternalI18nString, isPlainObject } from "./guards";
import {
  type TV3SurveyResolverLanguage,
  getV3SurveyDefaultLanguage,
  getV3SurveyLanguages,
  getV3SurveyResolverLanguages,
  resolveV3SurveyLanguageCode,
} from "./language";
import { V3_SURVEY_TRANSLATABLE_METADATA_KEYS } from "./translation-fields";
import type { TSurveyCollaboratorPermission } from "./visibility/collaborators";

export type TV3SurveyCreator = Pick<NonNullable<TSurveyListRecord["creator"]>, "name">;

type TV3SurveyListItemBase = Pick<
  TSurveyListRecord,
  | "id"
  | "name"
  | "workspaceId"
  | "type"
  | "status"
  | "publishOn"
  | "archivedAt"
  | "createdAt"
  | "updatedAt"
  | "responseCount"
  | "completedResponseCount"
>;

/**
 * ENG-3282: the three fields every survey representation carries (contract §2) — the visibility
 * enforced on this request, the display-only owner, and why this caller can see it.
 */
export type TV3SurveyVisibilityFields = {
  access: TSurveyAccess;
  owner: { name: string } | null;
  visibility: "restricted" | "workspace";
};

/** Who is asking and which switches are on — resolved once per request, shared by every item. */
export type TV3SurveyVisibilityContext = Readonly<{
  actorContext: TSurveyActorContext;
  gates: TSurveyVisibilityGates;
}>;

type TV3SurveyVisibilityRow = Readonly<{
  ownerId: string | null;
  visibility: "restricted" | "workspace";
  visibilityProjectedVersion: number;
  visibilityVersion: number;
}>;

export function serializeV3SurveyVisibilityFields(
  survey: TV3SurveyVisibilityRow,
  ownerName: string | null | undefined,
  { actorContext, gates }: TV3SurveyVisibilityContext
): TV3SurveyVisibilityFields {
  // API keys are always told `workspace`: they cannot see anything else (K-1, contract §2).
  const visibility = actorContext.kind === "apiKey" ? "workspace" : getReportedVisibility(survey, gates);
  return {
    visibility,
    owner: serializeSurveyOwner(ownerName),
    access: deriveSurveyAccess(survey, actorContext, gates),
  };
}

/** A list row with this caller's level on it, set when the survey is shared with them. */
export type TV3SurveyListRecord = TSurveyListRecord &
  Readonly<{ collaboratorPermission?: TSurveyCollaboratorPermission }>;

export type TV3SurveyListItem = TV3SurveyListItemBase &
  TV3SurveyVisibilityFields & {
    collaboratorPermission: TSurveyCollaboratorPermission | null;
    creator: TV3SurveyCreator | null;
    collaborators: TSurveyListRecord["collaborators"] | null;
  };

const DEFAULT_V3_SURVEY_LANGUAGE = "en-US";

type TSerializedValue =
  | string
  | number
  | boolean
  | null
  | TSerializedValue[]
  | { [key: string]: TSerializedValue };

export class V3SurveyLanguageError extends Error {
  constructor(
    message: string,
    readonly normalizedCode?: string
  ) {
    super(message);
    this.name = "V3SurveyLanguageError";
  }
}

export class V3SurveyUnsupportedShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "V3SurveyUnsupportedShapeError";
  }
}

export function serializeV3SurveyCreator(creator: TSurveyListRecord["creator"]): TV3SurveyCreator | null {
  if (!creator) {
    return null;
  }

  return {
    name: creator.name,
  };
}

/**
 * Keep the v3 API contract isolated from internal persistence naming.
 * Surveys are scoped by workspaceId.
 */
export function serializeV3SurveyListItem(
  survey: TV3SurveyListRecord,
  visibilityContext: TV3SurveyVisibilityContext
): TV3SurveyListItem {
  const visibilityFields = serializeV3SurveyVisibilityFields(survey, survey.owner?.name, visibilityContext);
  return {
    id: survey.id,
    name: survey.name,
    workspaceId: survey.workspaceId,
    type: survey.type,
    status: survey.status,
    publishOn: survey.publishOn,
    archivedAt: survey.archivedAt,
    createdAt: survey.createdAt,
    updatedAt: survey.updatedAt,
    responseCount: survey.responseCount,
    completedResponseCount: survey.completedResponseCount,
    creator: serializeV3SurveyCreator(survey.creator),
    ...visibilityFields,
    // ENG-8435: kept while the survey is visible to the workspace, but they decide nothing then.
    collaborators: visibilityFields.visibility === "restricted" ? survey.collaborators : null,
    collaboratorPermission: survey.collaboratorPermission ?? null,
  };
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function getI18nValueForLanguage(value: Record<string, string>, languageCode: string): string | undefined {
  if (typeof value[languageCode] === "string") {
    return value[languageCode];
  }

  const matchingKey = Object.keys(value).find(
    (key) => normalizeLanguageCode(key)?.toLowerCase() === languageCode.toLowerCase()
  );
  return matchingKey ? value[matchingKey] : undefined;
}

function serializeCanonicalValue(
  value: unknown,
  defaultLanguage: string,
  languageCodes: Set<string>,
  options?: { fallbackMissingTranslations?: boolean }
): TSerializedValue {
  if (isInternalI18nString(value)) {
    const result: Record<string, string> = {
      [defaultLanguage]: value.default,
    };

    for (const languageCode of languageCodes) {
      const translatedValue = getI18nValueForLanguage(value, languageCode);
      if (languageCode !== defaultLanguage) {
        if (translatedValue !== undefined) {
          result[languageCode] = translatedValue;
        } else if (options?.fallbackMissingTranslations) {
          result[languageCode] = value.default;
        }
      }
    }

    if (!languageCodes.has(defaultLanguage)) {
      delete result[defaultLanguage];
    }

    return result;
  }

  if (Array.isArray(value)) {
    return value.map((entry) => serializeCanonicalValue(entry, defaultLanguage, languageCodes, options));
  }

  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        key === "earlierLabels"
          ? serializeEarlierLabels(entry, defaultLanguage)
          : serializeCanonicalValue(entry, defaultLanguage, languageCodes, options),
      ])
    );
  }

  return value as TSerializedValue;
}

/**
 * ADR 0069: an option's earlier texts, keyed like its label on the wire: the default language by its code
 * instead of the stored `default`. Every language is kept, so an answer in a language turned off since can
 * still be matched by a reader of the API.
 */
function serializeEarlierLabels(value: unknown, defaultLanguage: string): TSerializedValue {
  if (!isPlainObject(value)) return value as TSerializedValue;
  return Object.fromEntries(
    Object.entries(value).map(([key, texts]) => [
      key === "default" ? defaultLanguage : key,
      texts as TSerializedValue,
    ])
  );
}

function serializeMetadata(
  metadata: unknown,
  defaultLanguage: string,
  languageCodes: Set<string>,
  options?: { fallbackMissingTranslations?: boolean }
): TSerializedValue {
  if (!isPlainObject(metadata)) {
    return metadata as TSerializedValue;
  }

  const serializedMetadata: Record<string, TSerializedValue> = { ...metadata } as Record<
    string,
    TSerializedValue
  >;
  for (const key of V3_SURVEY_TRANSLATABLE_METADATA_KEYS) {
    if (metadata[key] !== undefined) {
      serializedMetadata[key] = serializeCanonicalValue(
        metadata[key],
        defaultLanguage,
        languageCodes,
        options
      );
    }
  }

  return serializedMetadata;
}

function resolveRequestedLanguage(languages: TV3SurveyResolverLanguage[], language: string): string {
  const result = resolveV3SurveyLanguageCode(language, languages);

  if (!result.ok) {
    throw new V3SurveyLanguageError(result.message, result.normalizedCode);
  }

  return result.code;
}

function resolveRequestedLanguages(
  languages: TV3SurveyResolverLanguage[],
  requestedLanguages?: string[]
): string[] {
  if (!requestedLanguages) {
    return [];
  }

  return requestedLanguages.map((language) => resolveRequestedLanguage(languages, language));
}

/** The owner's display name for a single-survey resource, looked up by the caller. */
export type TV3SurveyResourceVisibility = TV3SurveyVisibilityContext & Readonly<{ ownerName: string | null }>;

export function serializeV3SurveyResource(
  survey: TInternalSurvey,
  visibility: TV3SurveyResourceVisibility,
  options?: { lang?: string[] }
) {
  if (Array.isArray(survey.questions) && survey.questions.length > 0) {
    throw new V3SurveyUnsupportedShapeError(
      "Legacy question-based surveys are not supported by the v3 survey management API"
    );
  }

  const defaultLanguage = getV3SurveyDefaultLanguage(survey, DEFAULT_V3_SURVEY_LANGUAGE);
  const languages = getV3SurveyLanguages(survey, DEFAULT_V3_SURVEY_LANGUAGE);
  const resolverLanguages = getV3SurveyResolverLanguages(survey, DEFAULT_V3_SURVEY_LANGUAGE);
  const configuredLanguageCodes = new Set(languages.map((language) => language.code));
  const requestedLanguages = resolveRequestedLanguages(resolverLanguages, options?.lang);
  const languageCodes = requestedLanguages.length > 0 ? new Set(requestedLanguages) : configuredLanguageCodes;
  const serializeValue = (value: unknown) =>
    serializeCanonicalValue(value, defaultLanguage, languageCodes, {
      fallbackMissingTranslations: requestedLanguages.length > 0,
    });

  return {
    id: survey.id,
    workspaceId: survey.workspaceId,
    createdAt: toIsoString(survey.createdAt),
    updatedAt: toIsoString(survey.updatedAt),
    name: survey.name,
    type: survey.type,
    status: survey.status,
    archivedAt: survey.archivedAt ? toIsoString(survey.archivedAt) : null,
    ...serializeV3SurveyVisibilityFields(survey, visibility.ownerName, visibility),
    metadata: serializeMetadata(survey.metadata, defaultLanguage, languageCodes, {
      fallbackMissingTranslations: requestedLanguages.length > 0,
    }),
    defaultLanguage,
    languages: languages.map(({ code, default: isDefault, enabled, alias }) => ({
      code,
      default: isDefault,
      enabled,
      ...(alias ? { alias } : {}),
    })),
    showLanguageSwitch: survey.showLanguageSwitch ?? null,
    autoSelectLanguage: survey.autoSelectLanguage ?? null,
    welcomeCard: serializeValue(survey.welcomeCard),
    blocks: serializeValue(survey.blocks),
    endings: serializeValue(survey.endings),
    hiddenFields: survey.hiddenFields,
    variables: survey.variables,
    // ENG-6932: rules before the first question, always an array (`[]` when the survey has none). They
    // hold no translatable text, so they are emitted as stored.
    startLogic: survey.startLogic ?? [],
    // ENG-6930: the typed fields the legacy pair above is derived from (ADR 0028).
    embeddedFields: toV3SurveyEmbeddedFields(survey.embeddedFields ?? []),
    // App-only runtime/distribution + targeting, via the shared survey→public mappers. Omitted
    // entirely for link surveys to keep the contract clean.
    ...(survey.type === "app"
      ? { distribution: surveyToV3Distribution(survey), targeting: surveyToV3Targeting(survey) }
      : {}),
    // ENG-3641: editable source for authorized readers. Compiled output and the processor version are
    // internal and go only to respondents, through the delivery path.
    customCss: toCustomCssSource(survey.customCss),
    // ENG-7670: the survey's brand kit, its look. Writable through POST and PATCH. Every stored survey
    // has one (NOT NULL); a survey object built without it leaves the key out rather than send `null`,
    // which a PATCH round trip would refuse.
    ...(survey.brandKitId ? { brandKitId: survey.brandKitId } : {}),
  };
}

/**
 * ENG-6861: one `view=full` list item, the summary item plus the whole {@link serializeV3SurveyResource}
 * document, so switching views only ever adds fields. The document and its owner's name are read after
 * the page, so where both carry a field the document wins: an item never pairs newer `blocks` with an
 * older `updatedAt`, or one owner's `access` with another's name.
 */
export function serializeV3SurveyFullListItem(
  listRecord: TV3SurveyListRecord,
  document: Readonly<{ survey: TInternalSurvey; ownerName: string | null }>,
  visibilityContext: TV3SurveyVisibilityContext
) {
  return {
    ...serializeV3SurveyListItem(listRecord, visibilityContext),
    ...serializeV3SurveyResource(document.survey, { ...visibilityContext, ownerName: document.ownerName }),
  };
}
