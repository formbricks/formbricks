import { z } from "zod";
import { ZCustomCssInput, ZCustomCssScope } from "@formbricks/types/custom-css";
import { ZSegmentFilters } from "@formbricks/types/segment";
import { ZShowConditions } from "@formbricks/types/show-conditions";
import { ZSurveyBlockLogic, ZSurveyBlocks } from "@formbricks/types/surveys/blocks";
import { ZUnlockedOptionText } from "@formbricks/types/surveys/elements";
import { EXPRESSION_MAX_DEPTH } from "@formbricks/types/surveys/expressions";
import {
  MAX_START_LOGIC_RULES,
  type TSurveyType,
  ZSurveyDisplayOption,
  ZSurveyEndings,
  ZSurveyHiddenFields,
  ZSurveyMetadata,
  ZSurveyStatus,
  ZSurveyType,
  ZSurveyVariables,
  ZSurveyVisibility,
  ZSurveyWelcomeCard,
} from "@formbricks/types/surveys/types";
import { lengthBoundedArray } from "@/app/api/v3/lib/bounded-array";
import { boundedSchema } from "@/app/api/v3/lib/bounded-parse";
import { BoundedInvalidParams } from "@/app/api/v3/lib/invalid-params";
import { type InvalidParam, isInvalidParamCode } from "@/app/api/v3/lib/response";
import { V3_EMBEDDED_FIELD_KEYS, ZV3SurveyEmbeddedField } from "./embedded-fields";
import { type TV3SurveyIdReach, fillMissingSurveyDocumentIds } from "./generated-ids";
import { normalizeV3SurveyWriteLanguageCode } from "./language";
import { V3_SURVEY_NAME_MAX_CHARS } from "./name-limit";
import { fillV3SurveyBlocks } from "./server-fill";
import { V3_SURVEY_TRANSLATABLE_METADATA_KEYS } from "./translation-fields";
import { unknownValidationRuleTypeReason } from "./validation-rule-type-hint";

export { V3_SURVEY_NAME_MAX_CHARS };

export const DEFAULT_V3_SURVEY_LANGUAGE = "en-US";

export type TV3LanguageCompatibilityOptions = {
  allowedLanguageCodes?: readonly string[];
};

type TV3LanguageNormalizationOptions = TV3LanguageCompatibilityOptions & {
  allowInternalDefaultTranslationKey?: boolean;
};

type TV3SurveyDocumentSchemaOptions = TV3LanguageNormalizationOptions & {
  fallbackDefaultLanguage?: string;
  /**
   * `false` parses a document without the `V3_SURVEY_MAX_*` array caps. Those are bounds on request
   * input; the stored survey is parsed with the same schema, and a survey the editor built above a cap
   * has to stay editable through v3 and MCP (review on #9423).
   */
  boundArrays?: boolean;
};

const createZV3SurveyLanguageTag = (options?: TV3LanguageCompatibilityOptions) =>
  z
    .string()
    .trim()
    .min(1, "Language code is required")
    .transform((value, ctx) => {
      const normalizedLanguage = normalizeV3SurveyWriteLanguageCode(value, options?.allowedLanguageCodes);

      if (!normalizedLanguage) {
        ctx.addIssue({
          code: "custom",
          message: `Language '${value}' is not a valid locale code`,
          params: { code: "invalid_locale" },
        });
        return z.NEVER;
      }

      return normalizedLanguage;
    });

const createZV3SurveyLanguageInput = (options?: TV3LanguageCompatibilityOptions) =>
  z
    .object({
      code: createZV3SurveyLanguageTag(options),
      default: z.boolean().optional(),
      enabled: z.boolean().prefault(true),
    })
    .strict();

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPublicI18nMapWithOptions(
  value: Record<string, unknown>,
  options?: TV3LanguageNormalizationOptions
): value is Record<string, string> {
  const entries = Object.entries(value);

  return (
    entries.length > 0 &&
    entries.every(([key, entry]) => {
      if (typeof entry !== "string") {
        return false;
      }

      if (key === "default" && options?.allowInternalDefaultTranslationKey) {
        return true;
      }

      return Boolean(normalizeV3SurveyWriteLanguageCode(key, options?.allowedLanguageCodes));
    })
  );
}

function getNormalizedDefaultLanguage(
  value: Record<string, unknown>,
  options?: TV3LanguageNormalizationOptions
): string | null {
  if (value.defaultLanguage === undefined) {
    return DEFAULT_V3_SURVEY_LANGUAGE;
  }

  if (typeof value.defaultLanguage !== "string") {
    return null;
  }

  return normalizeV3SurveyWriteLanguageCode(value.defaultLanguage, options?.allowedLanguageCodes);
}

function normalizePublicI18nMap(
  value: Record<string, string>,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): Record<string, string> {
  const normalizedEntries = Object.entries(value).map(([key, entry]) => ({
    key: normalizeV3SurveyWriteLanguageCode(key, options?.allowedLanguageCodes) ?? key,
    entry,
  }));
  const defaultEntry = normalizedEntries.find(
    ({ key }) => key.toLowerCase() === defaultLanguage.toLowerCase()
  );

  if (!defaultEntry) {
    return Object.fromEntries(normalizedEntries.map(({ key, entry }) => [key, entry]));
  }

  const normalized: Record<string, string> = {
    default: defaultEntry.entry,
  };

  for (const { key, entry } of normalizedEntries) {
    if (key !== "default" && key.toLowerCase() !== defaultLanguage.toLowerCase()) {
      normalized[key] = entry;
    }
  }

  return normalized;
}

function normalizePublicI18nField(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  if (!isPlainObject(value) || !isPublicI18nMapWithOptions(value, options)) {
    return value;
  }

  return normalizePublicI18nMap(value, defaultLanguage, options);
}

function normalizePublicI18nFields(
  value: unknown,
  defaultLanguage: string,
  keys: readonly string[],
  options?: TV3LanguageNormalizationOptions
): unknown {
  if (!isPlainObject(value)) {
    return value;
  }

  const normalized = { ...value };
  for (const key of keys) {
    if (normalized[key] !== undefined) {
      normalized[key] = normalizePublicI18nField(normalized[key], defaultLanguage, options);
    }
  }

  return normalized;
}

function normalizeMetadata(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  return normalizePublicI18nFields(value, defaultLanguage, V3_SURVEY_TRANSLATABLE_METADATA_KEYS, options);
}

const WELCOME_CARD_I18N_KEYS = ["headline", "subheader", "buttonLabel"] as const;
const BLOCK_I18N_KEYS = ["buttonLabel", "backButtonLabel"] as const;
const ENDING_I18N_KEYS = ["headline", "subheader", "buttonLabel", "imageAltText"] as const;
const ELEMENT_I18N_KEYS = [
  "headline",
  "subheader",
  "imageAltText",
  "placeholder",
  "label",
  "otherOptionPlaceholder",
  "lowerLabel",
  "upperLabel",
  "ctaButtonLabel",
  "html",
] as const;
const TOGGLE_INPUT_I18N_KEYS = [
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "zip",
  "country",
  "firstName",
  "lastName",
  "email",
  "phone",
  "company",
] as const;

function normalizeChoice(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  return normalizePublicI18nFields(value, defaultLanguage, ["label", "imageAltText"], options);
}

function normalizeToggleInput(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  return normalizePublicI18nFields(value, defaultLanguage, ["placeholder"], options);
}

function normalizeElement(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  if (!isPlainObject(value)) {
    return value;
  }

  const normalized = normalizePublicI18nFields(value, defaultLanguage, ELEMENT_I18N_KEYS, options);
  if (!isPlainObject(normalized)) {
    return value;
  }

  for (const key of TOGGLE_INPUT_I18N_KEYS) {
    if (normalized[key] !== undefined) {
      normalized[key] = normalizeToggleInput(normalized[key], defaultLanguage, options);
    }
  }

  if (Array.isArray(normalized.choices)) {
    normalized.choices = normalized.choices.map((choice) =>
      normalizeChoice(choice, defaultLanguage, options)
    );
  }
  if (Array.isArray(normalized.rows)) {
    normalized.rows = normalized.rows.map((row) => normalizeChoice(row, defaultLanguage, options));
  }
  if (Array.isArray(normalized.columns)) {
    normalized.columns = normalized.columns.map((column) =>
      normalizeChoice(column, defaultLanguage, options)
    );
  }

  return normalized;
}

function normalizeBlock(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  if (!isPlainObject(value)) {
    return value;
  }

  const normalized = normalizePublicI18nFields(value, defaultLanguage, BLOCK_I18N_KEYS, options);
  if (isPlainObject(normalized) && Array.isArray(normalized.elements)) {
    normalized.elements = normalized.elements.map((element) =>
      normalizeElement(element, defaultLanguage, options)
    );
  }

  return normalized;
}

function normalizeEnding(
  value: unknown,
  defaultLanguage: string,
  options?: TV3LanguageNormalizationOptions
): unknown {
  return normalizePublicI18nFields(value, defaultLanguage, ENDING_I18N_KEYS, options);
}

function normalizeV3SurveyDocumentInput(
  value: unknown,
  options: {
    fallbackDefaultLanguage: string;
    applyDefaultLanguage: boolean;
    allowInternalDefaultTranslationKey: boolean;
    generateMissingIds: TV3SurveyIdReach | null;
    allowedLanguageCodes?: readonly string[];
  }
): unknown {
  if (!isPlainObject(value)) {
    return value;
  }

  const normalizedDefaultLanguage =
    value.defaultLanguage === undefined ? null : getNormalizedDefaultLanguage(value, options);
  const defaultLanguageForI18n = normalizedDefaultLanguage ?? options.fallbackDefaultLanguage;
  const normalized = { ...value };

  if (value.defaultLanguage === undefined) {
    if (options.applyDefaultLanguage) {
      normalized.defaultLanguage = options.fallbackDefaultLanguage;
    }
  } else {
    normalized.defaultLanguage = normalizedDefaultLanguage ?? value.defaultLanguage;
  }

  if ("metadata" in value) {
    normalized.metadata = normalizeMetadata(value.metadata, defaultLanguageForI18n, options);
  }

  if ("welcomeCard" in value) {
    normalized.welcomeCard = normalizePublicI18nFields(
      value.welcomeCard,
      defaultLanguageForI18n,
      WELCOME_CARD_I18N_KEYS,
      options
    );
  }

  if ("blocks" in value) {
    normalized.blocks = Array.isArray(value.blocks)
      ? value.blocks.map((block) => normalizeBlock(block, defaultLanguageForI18n, options))
      : value.blocks;
  }

  if ("endings" in value) {
    normalized.endings = Array.isArray(value.endings)
      ? value.endings.map((ending) => normalizeEnding(ending, defaultLanguageForI18n, options))
      : value.endings;
  }

  // ENG-7264: the ids the caller left out. Copied options are filled before the schema instead
  // (`server-fill.ts`), where only the questions this write introduces are known.
  return options.generateMissingIds
    ? fillMissingSurveyDocumentIds(normalized, options.generateMissingIds)
    : normalized;
}

function createV3SurveyDocumentNormalizer(options: {
  fallbackDefaultLanguage?: string;
  applyDefaultLanguage: boolean;
  allowInternalDefaultTranslationKey?: boolean;
  /** Mint the ids the caller left out (ENG-7264): `new` on create, `existing` on PATCH. */
  generateMissingIds?: TV3SurveyIdReach;
  allowedLanguageCodes?: readonly string[];
}) {
  return (value: unknown): unknown =>
    normalizeV3SurveyDocumentInput(value, {
      fallbackDefaultLanguage: options.fallbackDefaultLanguage ?? DEFAULT_V3_SURVEY_LANGUAGE,
      applyDefaultLanguage: options.applyDefaultLanguage,
      allowInternalDefaultTranslationKey: options.allowInternalDefaultTranslationKey ?? false,
      generateMissingIds: options.generateMissingIds ?? null,
      allowedLanguageCodes: options.allowedLanguageCodes,
    });
}

const ROOT_KEYS = new Set([
  "customCss",
  "workspaceId",
  "brandKitId",
  "visibility",
  "name",
  "type",
  "status",
  "metadata",
  "defaultLanguage",
  "languages",
  "showLanguageSwitch",
  "autoSelectLanguage",
  "welcomeCard",
  "blocks",
  "endings",
  "hiddenFields",
  "variables",
  "startLogic",
  "embeddedFields",
  "distribution",
  "targeting",
]);
/**
 * The create body's root keys a survey document has as a Formbricks file carries it: without the
 * workspace; without `metadata`, the link survey's share settings, which are the survey's own and not
 * content to carry to another one; without `brandKitId` (ENG-7664): a file carries no styling, and an
 * import takes the target workspace's default kit; and without `visibility`, an authorization fact of
 * this workspace rather than survey content — a file must not be able to import a survey as restricted.
 */
const DOCUMENT_ROOT_KEYS = new Set(
  [...ROOT_KEYS].filter(
    (key) => key !== "workspaceId" && key !== "metadata" && key !== "brandKitId" && key !== "visibility"
  )
);
export const PATCH_ROOT_KEYS = new Set([
  "customCss",
  "brandKitId",
  "unlockedOptionTexts",
  "name",
  "status",
  "metadata",
  "languages",
  "showLanguageSwitch",
  "autoSelectLanguage",
  "welcomeCard",
  "blocks",
  "endings",
  "hiddenFields",
  "variables",
  "startLogic",
  "embeddedFields",
  "distribution",
  "targeting",
]);
// Single source of truth for the app-survey distribution scalar columns. Shared with the
// distribution mappers (./distribution) so the field list can't drift across the read/write sites.
export const V3_DISTRIBUTION_SCALAR_KEYS = [
  "displayOption",
  "displayPercentage",
  "displayLimit",
  "recontactDays",
  "autoClose",
  "keepEndingCardOpen",
  "autoComplete",
  "delay",
  "showConditions",
] as const;
// App-survey distribution/targeting key sets (validated only when type === "app").
const DISTRIBUTION_KEYS = new Set<string>([...V3_DISTRIBUTION_SCALAR_KEYS, "triggers"]);
const TRIGGER_KEYS = new Set(["actionClassId"]);
// Create takes the survey's own filters only. PATCH also takes a saved segment of the workspace's contact
// directory (ENG-7746), as one or the other.
const CREATE_TARGETING_KEYS = new Set(["filters"]);
const PATCH_TARGETING_KEYS = new Set(["filters", "segmentId"]);
const LANGUAGE_KEYS = new Set(["code", "default", "enabled"]);
const WELCOME_CARD_KEYS = new Set([
  "enabled",
  "headline",
  "subheader",
  "fileUrl",
  "buttonLabel",
  "timeToFinish",
  "showResponseCount",
  "videoUrl",
]);
const BLOCK_KEYS = new Set([
  "id",
  "name",
  "elements",
  "logic",
  "logicFallback",
  // ENG-6931: the block's show-if condition group.
  "showIf",
  "buttonLabel",
  "backButtonLabel",
]);
const HIDDEN_FIELDS_KEYS = new Set(["enabled", "fieldIds"]);
const VARIABLE_KEYS = new Set(["id", "name", "type", "value"]);
const END_SCREEN_KEYS = new Set([
  "id",
  "type",
  "headline",
  "subheader",
  "buttonLabel",
  "buttonLink",
  "imageUrl",
  "imageAltText",
  "videoUrl",
  "hideDefaultIcon",
]);
const REDIRECT_ENDING_KEYS = new Set(["id", "type", "url", "label"]);
const ENDING_REQUIRED_KEYS = ["id", "type"] as const;
const ELEMENT_BASE_KEYS = new Set([
  "id",
  "type",
  "headline",
  "subheader",
  "imageUrl",
  "imageAltText",
  "videoUrl",
  "required",
  "isDraft",
  // ENG-6931: the element's show-if condition group.
  "showIf",
]);
// Everything but CTA can carry a question code (ENG-6778); a missing entry here would silently drop it.
const CODED_ELEMENT_BASE_KEYS = new Set([...ELEMENT_BASE_KEYS, "code"]);
const ELEMENT_REQUIRED_KEYS = ["id", "type", "headline", "required"] as const;
const ALL_ELEMENT_EXTRA_KEYS = new Set([
  "allowMulti",
  "allowTypedSignature",
  "allowMultipleFiles",
  "allowedFileExtensions",
  "addressLine1",
  "addressLine2",
  "buttonExternal",
  "buttonUrl",
  "calHost",
  "calUserName",
  "charLimit",
  "choices",
  "city",
  "columns",
  "company",
  "country",
  "ctaButtonLabel",
  "displayType",
  "email",
  "firstName",
  "format",
  "html",
  "inputType",
  "insightsEnabled",
  "isColorCodingEnabled",
  "label",
  "lastName",
  "longAnswer",
  "lowerLabel",
  "maxSizeInMB",
  "otherOptionPlaceholder",
  "phone",
  "placeholder",
  "rows",
  "shuffleOption",
  "state",
  "upperLabel",
  "validation",
  "zip",
]);
const ELEMENT_KEYS = new Set([...CODED_ELEMENT_BASE_KEYS, ...ALL_ELEMENT_EXTRA_KEYS]);
const ELEMENT_KEYS_BY_TYPE = {
  address: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "addressLine1",
    "addressLine2",
    "city",
    "state",
    "zip",
    "country",
    "validation",
  ]),
  cal: new Set([...CODED_ELEMENT_BASE_KEYS, "calUserName", "calHost"]),
  ces: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "scale",
    "range",
    "lowerLabel",
    "upperLabel",
    "isColorCodingEnabled",
  ]),
  consent: new Set([...CODED_ELEMENT_BASE_KEYS, "label", "validation"]),
  contactInfo: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "firstName",
    "lastName",
    "email",
    "phone",
    "company",
    "validation",
  ]),
  csat: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "scale",
    "range",
    "lowerLabel",
    "upperLabel",
    "isColorCodingEnabled",
  ]),
  cta: new Set([...ELEMENT_BASE_KEYS, "buttonExternal", "buttonUrl", "ctaButtonLabel"]),
  date: new Set([...CODED_ELEMENT_BASE_KEYS, "html", "format", "validation"]),
  fileUpload: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "allowMultipleFiles",
    "maxSizeInMB",
    "allowedFileExtensions",
    "validation",
  ]),
  matrix: new Set([...CODED_ELEMENT_BASE_KEYS, "rows", "columns", "shuffleOption", "validation"]),
  // `rowsShownIf` (ENG-7264) is deliberately not listed: it is write-only and the fill in
  // `server-fill.ts` expands it before the schema sees the document. Listing it here would let a
  // Formbricks file update, which does not fill, store the key on a live matrix.
  multipleChoiceMulti: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "choices",
    "optionsCopiedFrom",
    "shuffleOption",
    "otherOptionPlaceholder",
    "validation",
    "displayType",
  ]),
  multipleChoiceSingle: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "choices",
    "optionsCopiedFrom",
    "shuffleOption",
    "otherOptionPlaceholder",
    "displayType",
  ]),
  nps: new Set([...CODED_ELEMENT_BASE_KEYS, "lowerLabel", "upperLabel", "isColorCodingEnabled"]),
  openText: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "placeholder",
    "longAnswer",
    "inputType",
    "insightsEnabled",
    "charLimit",
    "validation",
  ]),
  pictureSelection: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "allowMulti",
    "choices",
    "optionsCopiedFrom",
    "validation",
  ]),
  ranking: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "choices",
    "optionsCopiedFrom",
    "otherOptionPlaceholder",
    "shuffleOption",
    "validation",
  ]),
  signature: new Set([...CODED_ELEMENT_BASE_KEYS, "allowTypedSignature"]),
  rating: new Set([
    ...CODED_ELEMENT_BASE_KEYS,
    "scale",
    "range",
    "lowerLabel",
    "upperLabel",
    "isColorCodingEnabled",
  ]),
} satisfies Record<string, Set<string>>;
type ElementTypeWithStrictKeys = keyof typeof ELEMENT_KEYS_BY_TYPE;

function isElementTypeWithStrictKeys(type: string): type is ElementTypeWithStrictKeys {
  return Object.hasOwn(ELEMENT_KEYS_BY_TYPE, type);
}
// ENG-6937: option, row and column show-if and Hidden (json-shapes §2).
// `earlierLabels` is server-written (ADR 0069): accepted so a GET can be sent back, then replaced.
const LABEL_CHOICE_KEYS = new Set(["id", "label", "code", "showIf", "hidden", "earlierLabels"]);
const PICTURE_CHOICE_KEYS = new Set(["id", "code", "imageUrl", "imageAltText", "showIf", "hidden"]);
const TOGGLE_INPUT_KEYS = new Set(["show", "required", "placeholder"]);
const CHAR_LIMIT_KEYS = new Set(["enabled", "min", "max"]);
const VALIDATION_KEYS = new Set(["rules", "logic"]);
const VALIDATION_RULE_KEYS = new Set(["id", "type", "params", "field"]);
const LOGIC_KEYS = new Set(["id", "conditions", "actions"]);
const CONDITION_GROUP_KEYS = new Set(["id", "connector", "conditions"]);
const CONDITION_KEYS = new Set(["id", "leftOperand", "operator", "rightOperand"]);
const DYNAMIC_REFERENCE_KEYS = new Set(["type", "value", "meta"]);
// ENG-6934: a matrix row condition names its column(s) by id next to the position(s).
const STATIC_OPERAND_KEYS = new Set(["type", "value", "columnId", "columnIds"]);
const CALCULATE_ACTION_KEYS = new Set(["id", "objective", "variableId", "operator", "value"]);
const EXPRESSION_VALUE_KEYS = new Set(["type", "value"]);
// ENG-6973: True or False on a true/false field carries no matrix column keys.
const BOOLEAN_STATIC_VALUE_KEYS = EXPRESSION_VALUE_KEYS;
const EXPRESSION_CALL_KEYS = new Set(["type", "fn", "args"]);
const REQUIRE_ANSWER_ACTION_KEYS = new Set(["id", "objective", "target"]);
const JUMP_TO_BLOCK_ACTION_KEYS = REQUIRE_ANSWER_ACTION_KEYS;
const MARK_LOW_QUALITY_ACTION_KEYS = new Set(["id", "objective"]);
const PRESELECT_ANSWER_ACTION_KEYS = new Set(["id", "objective", "target", "value"]);
const PRESELECT_CHOICES_VALUE_KEYS = new Set(["type", "choiceIds"]);
const PRESELECT_STATIC_VALUE_KEYS = new Set(["type", "value"]);

/**
 * The pre-pass's problems, with the distinct locale keys it has looked up: both bounded per document.
 * A new locale key costs a lookup here and again in the normalizer, and a cap per field alone let a body
 * spread 150k distinct keys over 600 fields: ~6 s of CPU on a body that then parsed (ENG-4100).
 */
class SurveyDocumentProblems extends BoundedInvalidParams {
  private readonly localeKeys = new Set<string>();
  private localeKeysRefused = false;

  /** Whether `key` may be looked up: one already seen, or a new one under the cap. Refused once, at `path`. */
  admitLocaleKey(key: string, path: string): boolean {
    if (this.localeKeys.has(key)) {
      return true;
    }
    if (this.localeKeys.size < V3_SURVEY_MAX_DOCUMENT_LOCALE_KEYS) {
      this.localeKeys.add(key);
      return true;
    }
    if (!this.localeKeysRefused) {
      this.localeKeysRefused = true;
      this.push(() => ({
        name: path,
        reason: `Too big: expected at most ${V3_SURVEY_MAX_DOCUMENT_LOCALE_KEYS} distinct translation keys in the survey`,
        code: "limit_exceeded",
      }));
    }
    return false;
  }
}

function addUnknownKeyIssues(
  value: unknown,
  allowedKeys: Set<string>,
  path: string,
  issues: SurveyDocumentProblems,
  context?: string
): void {
  if (!isPlainObject(value)) {
    return;
  }

  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      issues.push(() => ({
        name: path ? `${path}.${key}` : key,
        reason: context
          ? `Unsupported field '${key}' for ${context}. Allowed fields: ${Array.from(allowedKeys)
              .sort((left, right) => left.localeCompare(right))
              .join(", ")}`
          : `Unsupported field '${key}'`,
        code: "unsupported_field",
      }));
    }
  }
}

function addMissingRequiredKeyIssues(
  value: unknown,
  requiredKeys: readonly string[],
  path: string,
  issues: SurveyDocumentProblems,
  context: string
): void {
  if (!isPlainObject(value)) {
    return;
  }

  for (const key of requiredKeys) {
    if (value[key] === undefined) {
      issues.push(() => ({
        name: path ? `${path}.${key}` : key,
        reason: `Missing required field '${key}' for ${context}`,
        code: "missing_required_field",
      }));
    }
  }
}

function getInvalidParamZodParams(issue: InvalidParam): Omit<InvalidParam, "name" | "reason"> | null {
  const { name: _name, reason: _reason, ...params } = issue;
  return Object.keys(params).length > 0 ? params : null;
}

function addInvalidParamZodIssue(ctx: z.RefinementCtx, issue: InvalidParam): void {
  const params = getInvalidParamZodParams(issue);

  ctx.addIssue({
    code: "custom",
    message: issue.reason,
    path: issue.name ? issue.name.split(".") : [],
    ...(params ? { params } : {}),
  });
}

function validateTranslatableField(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  defaultLanguage: string | null,
  options?: TV3LanguageCompatibilityOptions
): void {
  if (!isPlainObject(value)) {
    return;
  }

  // Each key costs a locale lookup here and again in the normalizer, so the count is checked first.
  const keys = Object.keys(value);
  if (keys.length > V3_SURVEY_MAX_TRANSLATIONS) {
    issues.push(() => ({
      name: path,
      reason: `Too big: expected at most ${V3_SURVEY_MAX_TRANSLATIONS} translations`,
      code: "limit_exceeded",
    }));
    return;
  }

  if ("default" in value) {
    issues.push(() => ({
      name: `${path}.default`,
      reason: "Use the defaultLanguage locale code instead of the internal 'default' translation key",
    }));
  }

  const normalizedKeys = new Map<string, string>();
  let includesDefaultLanguage = defaultLanguage === null;

  for (const key of keys) {
    if (key === "default") {
      continue;
    }
    if (!issues.admitLocaleKey(key, path)) {
      return;
    }

    const normalizedKey = normalizeV3SurveyWriteLanguageCode(key, options?.allowedLanguageCodes);
    if (!normalizedKey) {
      issues.push(() => ({
        name: `${path}.${key}`,
        reason: `Language key '${key}' is not a valid locale code`,
        code: "invalid_locale",
      }));
      continue;
    }

    const normalizedKeyLookup = normalizedKey.toLowerCase();
    const previousKey = normalizedKeys.get(normalizedKeyLookup);
    if (previousKey) {
      issues.push(() => ({
        name: `${path}.${key}`,
        reason: `Language key '${key}' duplicates '${previousKey}' after locale normalization`,
        code: "duplicate_locale",
      }));
      continue;
    }

    normalizedKeys.set(normalizedKeyLookup, key);
    if (normalizedKeyLookup === defaultLanguage?.toLowerCase()) {
      includesDefaultLanguage = true;
    }
  }

  if (!includesDefaultLanguage) {
    issues.push(() => ({
      name: path,
      reason: `Translatable field must include the defaultLanguage locale '${defaultLanguage}'`,
    }));
  }
}

function validateChoice(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  defaultLanguage: string | null,
  allowedKeys: Set<string>,
  options?: TV3LanguageCompatibilityOptions
): void {
  const choiceContext = allowedKeys === PICTURE_CHOICE_KEYS ? "pictureSelection choice" : "choice";
  addUnknownKeyIssues(value, allowedKeys, path, issues, choiceContext);
  if (isPlainObject(value)) {
    validateTranslatableField(value.label, `${path}.label`, issues, defaultLanguage, options);
    validateTranslatableField(value.imageAltText, `${path}.imageAltText`, issues, defaultLanguage, options);
    if (value.showIf !== undefined) {
      validateConditionGroup(value.showIf, `${path}.showIf`, issues);
    }
  }
}

function validateToggleInput(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  defaultLanguage: string | null,
  options?: TV3LanguageCompatibilityOptions
): void {
  addUnknownKeyIssues(value, TOGGLE_INPUT_KEYS, path, issues);
  if (isPlainObject(value)) {
    validateTranslatableField(value.placeholder, `${path}.placeholder`, issues, defaultLanguage, options);
  }
}

function addUnknownRuleTypeIssue(
  rule: unknown,
  elementType: unknown,
  path: string,
  issues: SurveyDocumentProblems
): void {
  const reason = unknownValidationRuleTypeReason(rule, elementType);
  if (reason !== undefined) issues.push(() => ({ name: `${path}.type`, reason }));
}

function validateValidation(
  value: unknown,
  elementType: unknown,
  path: string,
  issues: SurveyDocumentProblems
): void {
  addUnknownKeyIssues(value, VALIDATION_KEYS, path, issues);
  if (!isPlainObject(value) || !Array.isArray(value.rules)) {
    return;
  }

  value.rules.forEach((rule, index) => {
    const rulePath = `${path}.rules.${index}`;
    addUnknownKeyIssues(rule, VALIDATION_RULE_KEYS, rulePath, issues);
    addUnknownRuleTypeIssue(rule, elementType, rulePath, issues);
  });
}

function validateDynamicReference(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  addUnknownKeyIssues(value, DYNAMIC_REFERENCE_KEYS, path, issues);
}

function validateLogicOperand(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  if (!isPlainObject(value)) {
    return;
  }

  if (value.type === "static") {
    addUnknownKeyIssues(value, STATIC_OPERAND_KEYS, path, issues);
    return;
  }

  validateDynamicReference(value, path, issues);
}

function validateConditionGroup(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  addUnknownKeyIssues(value, CONDITION_GROUP_KEYS, path, issues);
  if (!isPlainObject(value) || !Array.isArray(value.conditions)) {
    return;
  }

  value.conditions.forEach((condition, index) => {
    const conditionPath = `${path}.conditions.${index}`;
    if (isPlainObject(condition) && Array.isArray(condition.conditions)) {
      validateConditionGroup(condition, conditionPath, issues);
      return;
    }

    addUnknownKeyIssues(condition, CONDITION_KEYS, conditionPath, issues);
    if (isPlainObject(condition)) {
      validateDynamicReference(condition.leftOperand, `${conditionPath}.leftOperand`, issues);
      validateLogicOperand(condition.rightOperand, `${conditionPath}.rightOperand`, issues);
    }
  });
}

/**
 * ENG-6935: unknown keys at every level of a Set value expression tree. The walk stops one level past
 * the tree's depth limit, which the shared schema reports with its own path.
 */
function validateExpressionNode(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  depth: number
): void {
  if (!isPlainObject(value) || depth > EXPRESSION_MAX_DEPTH + 1) {
    return;
  }

  if (value.type === "call") {
    addUnknownKeyIssues(value, EXPRESSION_CALL_KEYS, path, issues);
    if (Array.isArray(value.args)) {
      value.args.forEach((arg, index) =>
        validateExpressionNode(arg, `${path}.args.${String(index)}`, issues, depth + 1)
      );
    }
    return;
  }

  validateLogicOperand(value, path, issues);
}

function validatePreselectAnswerAction(
  value: Record<string, unknown>,
  path: string,
  issues: SurveyDocumentProblems
): void {
  addUnknownKeyIssues(value, PRESELECT_ANSWER_ACTION_KEYS, path, issues);
  if (!isPlainObject(value.value)) return;
  const keys = value.value.type === "choices" ? PRESELECT_CHOICES_VALUE_KEYS : PRESELECT_STATIC_VALUE_KEYS;
  addUnknownKeyIssues(value.value, keys, `${path}.value`, issues);
}

function validateAction(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  if (!isPlainObject(value)) {
    return;
  }

  if (value.objective === "calculate") {
    addUnknownKeyIssues(value, CALCULATE_ACTION_KEYS, path, issues);
    if (isPlainObject(value.value) && value.value.type === "expression") {
      addUnknownKeyIssues(value.value, EXPRESSION_VALUE_KEYS, `${path}.value`, issues);
      validateExpressionNode(value.value.value, `${path}.value.value`, issues, 1);
      return;
    }
    if (
      isPlainObject(value.value) &&
      value.value.type === "static" &&
      typeof value.value.value === "boolean"
    ) {
      addUnknownKeyIssues(value.value, BOOLEAN_STATIC_VALUE_KEYS, `${path}.value`, issues);
      return;
    }
    validateLogicOperand(value.value, `${path}.value`, issues);
    return;
  }

  if (value.objective === "requireAnswer") {
    addUnknownKeyIssues(value, REQUIRE_ANSWER_ACTION_KEYS, path, issues);
    return;
  }

  if (value.objective === "jumpToBlock") {
    addUnknownKeyIssues(value, JUMP_TO_BLOCK_ACTION_KEYS, path, issues);
    return;
  }

  // ENG-6933: takes no target; the action itself is the whole instruction.
  if (value.objective === "markLowQuality") {
    addUnknownKeyIssues(value, MARK_LOW_QUALITY_ACTION_KEYS, path, issues);
    return;
  }

  // ENG-7437: the answer is options by id or a free text value, each a closed object.
  if (value.objective === "preselectAnswer") {
    validatePreselectAnswerAction(value, path, issues);
  }
}

function validateBlockLogic(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  addUnknownKeyIssues(value, LOGIC_KEYS, path, issues);
  if (!isPlainObject(value)) {
    return;
  }

  validateConditionGroup(value.conditions, `${path}.conditions`, issues);

  if (Array.isArray(value.actions)) {
    value.actions.forEach((action, index) => validateAction(action, `${path}.actions.${index}`, issues));
  }
}

function validateElement(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  defaultLanguage: string | null,
  options?: TV3LanguageCompatibilityOptions
): void {
  let elementKeys = ELEMENT_KEYS;
  if (isPlainObject(value) && typeof value.type === "string" && isElementTypeWithStrictKeys(value.type)) {
    elementKeys = ELEMENT_KEYS_BY_TYPE[value.type];
  }

  const elementContext =
    isPlainObject(value) && typeof value.type === "string"
      ? `element type '${value.type}'`
      : "survey element";
  addMissingRequiredKeyIssues(value, ELEMENT_REQUIRED_KEYS, path, issues, elementContext);
  addUnknownKeyIssues(value, elementKeys, path, issues, elementContext);
  if (!isPlainObject(value)) {
    return;
  }

  ELEMENT_I18N_KEYS.forEach((key) =>
    validateTranslatableField(value[key], `${path}.${key}`, issues, defaultLanguage, options)
  );
  TOGGLE_INPUT_I18N_KEYS.forEach((key) =>
    validateToggleInput(value[key], `${path}.${key}`, issues, defaultLanguage, options)
  );

  if (isPlainObject(value.charLimit)) {
    addUnknownKeyIssues(value.charLimit, CHAR_LIMIT_KEYS, `${path}.charLimit`, issues);
  }

  validateValidation(value.validation, value.type, `${path}.validation`, issues);

  if (value.showIf !== undefined) {
    validateConditionGroup(value.showIf, `${path}.showIf`, issues);
  }

  if (Array.isArray(value.choices)) {
    const choiceKeys = value.type === "pictureSelection" ? PICTURE_CHOICE_KEYS : LABEL_CHOICE_KEYS;
    value.choices.forEach((choice, index) =>
      validateChoice(choice, `${path}.choices.${index}`, issues, defaultLanguage, choiceKeys, options)
    );
  }

  if (Array.isArray(value.rows)) {
    value.rows.forEach((row, index) =>
      validateChoice(row, `${path}.rows.${index}`, issues, defaultLanguage, LABEL_CHOICE_KEYS, options)
    );
  }

  if (Array.isArray(value.columns)) {
    value.columns.forEach((column, index) =>
      validateChoice(column, `${path}.columns.${index}`, issues, defaultLanguage, LABEL_CHOICE_KEYS, options)
    );
  }
}

function validateBlock(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  defaultLanguage: string | null,
  options?: TV3LanguageCompatibilityOptions
): void {
  addUnknownKeyIssues(value, BLOCK_KEYS, path, issues);
  if (!isPlainObject(value)) {
    return;
  }

  validateTranslatableField(value.buttonLabel, `${path}.buttonLabel`, issues, defaultLanguage, options);
  validateTranslatableField(
    value.backButtonLabel,
    `${path}.backButtonLabel`,
    issues,
    defaultLanguage,
    options
  );

  if (Array.isArray(value.elements)) {
    value.elements.forEach((element, index) =>
      validateElement(element, `${path}.elements.${index}`, issues, defaultLanguage, options)
    );
  }

  if (Array.isArray(value.logic)) {
    value.logic.forEach((logic, index) => validateBlockLogic(logic, `${path}.logic.${index}`, issues));
  }

  if (value.showIf !== undefined) {
    validateConditionGroup(value.showIf, `${path}.showIf`, issues);
  }
}

function validateEnding(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  defaultLanguage: string | null,
  options?: TV3LanguageCompatibilityOptions
): void {
  if (!isPlainObject(value)) {
    return;
  }

  const isRedirectEnding = value.type === "redirectToUrl";
  const endingKeys = isRedirectEnding ? REDIRECT_ENDING_KEYS : END_SCREEN_KEYS;
  const endingContext = typeof value.type === "string" ? `ending type '${value.type}'` : "survey ending";

  addMissingRequiredKeyIssues(value, ENDING_REQUIRED_KEYS, path, issues, endingContext);
  addUnknownKeyIssues(value, endingKeys, path, issues, endingContext);
  ENDING_I18N_KEYS.forEach((key) =>
    validateTranslatableField(value[key], `${path}.${key}`, issues, defaultLanguage, options)
  );
}

function validateTrigger(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  addMissingRequiredKeyIssues(value, ["actionClassId"], path, issues, "survey trigger");
  addUnknownKeyIssues(value, TRIGGER_KEYS, path, issues, "survey trigger");
}

function validateDistribution(value: unknown, path: string, issues: SurveyDocumentProblems): void {
  addUnknownKeyIssues(value, DISTRIBUTION_KEYS, path, issues, "survey distribution");
  if (isPlainObject(value) && Array.isArray(value.triggers)) {
    value.triggers.forEach((trigger, index) => validateTrigger(trigger, `${path}.triggers.${index}`, issues));
  }
}

function validateTargeting(
  value: unknown,
  path: string,
  issues: SurveyDocumentProblems,
  targetingKeys: Set<string>
): void {
  if (!targetingKeys.has("segmentId") && isPlainObject(value) && "segmentId" in value) {
    issues.push(() => ({
      name: `${path}.segmentId`,
      reason:
        "A survey is created with its own targeting filters. To target a saved segment, create the survey, then PATCH targeting.segmentId.",
      code: "unsupported_field",
    }));
    addUnknownKeyIssues(value, new Set([...targetingKeys, "segmentId"]), path, issues, "survey targeting");
    return;
  }
  addUnknownKeyIssues(value, targetingKeys, path, issues, "survey targeting");
  if (!targetingKeys.has("segmentId") || !isPlainObject(value)) return;
  // A survey targets either its own filters or a saved segment, never both (ENG-7746).
  const sent = ["filters", "segmentId"].filter((key) => value[key] !== undefined);
  if (sent.length === 2) {
    issues.push(() => ({
      name: path,
      reason:
        "Send either targeting.filters (the survey's own filters) or targeting.segmentId (a saved segment), not both.",
    }));
  } else if (sent.length === 0) {
    issues.push(() => ({
      name: path,
      reason:
        "Survey targeting needs either filters (the survey's own filters) or segmentId (a saved segment).",
      code: "missing_required_field",
    }));
  }
}

/**
 * The document-shape problems of a survey write: unknown fields, missing required fields, bad locale keys.
 *
 * Runs before the Zod parse and decides whether it runs at all, so it is where a hostile document fans
 * out: an array entry of `{}` is four problems (ENG-4100), and 49k of them fit in 150 KB, inside every
 * request bound. The list is therefore collected through `BoundedInvalidParams`, which builds no entry
 * past the response cap and only counts the rest. The walk itself still visits every entry, so the
 * summary's count stays exact, and its cost is the traversal alone.
 */
function getUnsupportedV3SurveyDocumentFields(
  value: unknown,
  rootKeys: Set<string>,
  fallbackDefaultLanguage = DEFAULT_V3_SURVEY_LANGUAGE,
  options?: TV3LanguageCompatibilityOptions,
  targetingKeys: Set<string> = CREATE_TARGETING_KEYS
): InvalidParam[] {
  const issues = new SurveyDocumentProblems();
  // Include the allowed top-level fields in the error so agents/clients can self-correct from the
  // message alone (mirrors the per-element/block unknown-key errors).
  addUnknownKeyIssues(value, rootKeys, "", issues, "the survey document");

  if (!isPlainObject(value)) {
    return issues.report("", "survey document");
  }

  const defaultLanguage =
    value.defaultLanguage === undefined
      ? fallbackDefaultLanguage
      : getNormalizedDefaultLanguage(value, options);

  if (Array.isArray(value.languages)) {
    value.languages.forEach((language, index) =>
      addUnknownKeyIssues(language, LANGUAGE_KEYS, `languages.${index}`, issues)
    );
  }
  addUnknownKeyIssues(value.welcomeCard, WELCOME_CARD_KEYS, "welcomeCard", issues);
  if (isPlainObject(value.welcomeCard)) {
    const welcomeCard = value.welcomeCard;
    WELCOME_CARD_I18N_KEYS.forEach((key) =>
      validateTranslatableField(welcomeCard[key], `welcomeCard.${key}`, issues, defaultLanguage, options)
    );
  }
  addUnknownKeyIssues(value.hiddenFields, HIDDEN_FIELDS_KEYS, "hiddenFields", issues);
  if (Array.isArray(value.variables)) {
    value.variables.forEach((variable, index) =>
      addUnknownKeyIssues(variable, VARIABLE_KEYS, `variables.${index}`, issues)
    );
  }
  if (Array.isArray(value.embeddedFields)) {
    value.embeddedFields.forEach((field, index) =>
      addUnknownKeyIssues(field, V3_EMBEDDED_FIELD_KEYS, `embeddedFields.${index}`, issues, "embedded field")
    );
  }
  if (Array.isArray(value.blocks)) {
    value.blocks.forEach((block, index) =>
      validateBlock(block, `blocks.${index}`, issues, defaultLanguage, options)
    );
  }
  if (Array.isArray(value.endings)) {
    value.endings.forEach((ending, index) =>
      validateEnding(ending, `endings.${index}`, issues, defaultLanguage, options)
    );
  }
  // Rules before the first question (ENG-6932) use the block-rule format, so the same allowlists.
  if (Array.isArray(value.startLogic)) {
    value.startLogic.forEach((rule, index) => validateBlockLogic(rule, `startLogic.${index}`, issues));
  }

  const metadata = value.metadata;
  if (isPlainObject(metadata)) {
    V3_SURVEY_TRANSLATABLE_METADATA_KEYS.forEach((key) =>
      validateTranslatableField(metadata[key], `metadata.${key}`, issues, defaultLanguage, options)
    );
  }

  if ("distribution" in value) {
    validateDistribution(value.distribution, "distribution", issues);
  }
  if ("targeting" in value) {
    validateTargeting(value.targeting, "targeting", issues, targetingKeys);
  }

  return issues.report("", "survey document");
}

function addLanguageIssues(
  survey: {
    defaultLanguage?: string;
    languages?: z.infer<ReturnType<typeof createZV3SurveyLanguageInput>>[];
  },
  ctx: z.RefinementCtx
): void {
  const normalizedDefaultLanguage = survey.defaultLanguage?.toLowerCase();
  const seenLanguageCodes = new Set<string>();
  let defaultLanguageEntryCount = 0;

  for (const [index, language] of (survey.languages ?? []).entries()) {
    const normalizedLanguageCode = language.code.toLowerCase();

    if (seenLanguageCodes.has(normalizedLanguageCode)) {
      ctx.addIssue({
        code: "custom",
        message: `Language '${language.code}' is duplicated`,
        params: { code: "duplicate_locale" },
        path: ["languages", index, "code"],
      });
    }
    seenLanguageCodes.add(normalizedLanguageCode);

    if (language.default) {
      defaultLanguageEntryCount += 1;
      if (normalizedDefaultLanguage && normalizedLanguageCode !== normalizedDefaultLanguage) {
        ctx.addIssue({
          code: "custom",
          message: "The default language entry must match defaultLanguage",
          path: ["languages", index, "default"],
        });
      }
    }

    if (
      normalizedDefaultLanguage &&
      normalizedLanguageCode === normalizedDefaultLanguage &&
      !language.enabled
    ) {
      ctx.addIssue({
        code: "custom",
        message: "The default language cannot be disabled",
        path: ["languages", index, "enabled"],
      });
    }
  }

  if (defaultLanguageEntryCount > 1) {
    ctx.addIssue({
      code: "custom",
      message: "Only one language can be marked as default",
      path: ["languages"],
    });
  }
}

const ZV3SurveyName = z.string().trim().min(1, "Survey name is required");

/** The PATCH name: bounded, see {@link V3_SURVEY_NAME_MAX_CHARS}. */
const ZV3PatchSurveyName = ZV3SurveyName.max(
  V3_SURVEY_NAME_MAX_CHARS,
  `Survey name must be at most ${String(V3_SURVEY_NAME_MAX_CHARS)} characters`
);

/**
 * Ceilings on the top-level arrays of a survey document (ENG-1652, ENG-3384). Each sits far above any
 * survey seen in production (the largest has 31 blocks) and is advertised as `maxItems` in the OpenAPI
 * reference and in the MCP tool schemas. The arrays nested inside blocks — elements, choices, rows,
 * logic — belong to the shared `@formbricks/types` schemas and are bounded by the route-level array
 * budget (`@/app/api/v3/lib/array-budget`) rather than field by field.
 */
export const V3_SURVEY_MAX_BLOCKS = 1000;
export const V3_SURVEY_MAX_ENDINGS = 100;
export const V3_SURVEY_MAX_VARIABLES = 100;
export const V3_SURVEY_MAX_LANGUAGES = 50;
export const V3_SURVEY_MAX_HIDDEN_FIELDS = 200;
export const V3_SURVEY_MAX_TRIGGERS = 50;
/** Rules before the first question (ENG-6932). A screener has a handful; this is a ceiling, not a target. */
export const V3_SURVEY_MAX_START_LOGIC_RULES = MAX_START_LOGIC_RULES;
/** Typed Embedded Data fields on one survey (ENG-6930). */
export const V3_SURVEY_MAX_EMBEDDED_FIELDS = 300;

/**
 * Locale keys one translatable field may carry (ENG-4100). It holds one per survey language, and those
 * come from a catalog of 208 canonical codes, so no stored survey comes near this. Without a cap a single
 * field could hold every key a 2 MB body fits, each one a locale lookup: ~2.7 s of CPU for 150k keys.
 */
export const V3_SURVEY_MAX_TRANSLATIONS = 256;

/**
 * Distinct locale keys a whole document may carry across its translatable fields (ENG-4100). In practice
 * that is one per survey language, at most 50 from the same 208-code catalog, so the same generous 256.
 */
export const V3_SURVEY_MAX_DOCUMENT_LOCALE_KEYS = 256;

/**
 * A document array, capped for request input or plain for the stored document. Typed on the output
 * alone so both variants slot into the same shape; the input side is `unknown` either way once the
 * preprocess wraps it.
 */
function documentArray<TItem extends z.ZodType>(
  item: TItem,
  bounds: { min?: number; max: number; minMessage?: string },
  bound: boolean
): z.ZodType<z.output<TItem>[]> {
  if (bound) {
    return lengthBoundedArray(item, bounds);
  }
  return z.array(item).min(bounds.min ?? 0, bounds.minMessage ? { message: bounds.minMessage } : undefined);
}

const createZV3SurveyBlocks = (bound: boolean) =>
  documentArray(
    ZSurveyBlocks.element,
    { min: 1, max: V3_SURVEY_MAX_BLOCKS, minMessage: "At least one block is required" },
    bound
  );
const createZV3SurveyEndings = (bound: boolean) =>
  documentArray(ZSurveyEndings.element, { max: V3_SURVEY_MAX_ENDINGS }, bound);
const createZV3SurveyVariables = (bound: boolean) =>
  documentArray(ZSurveyVariables.element, { max: V3_SURVEY_MAX_VARIABLES }, bound);
/**
 * Rules before the first question (ENG-6932, json-shapes.md section 4): the block-rule format. Which
 * actions and operands they may use is checked with the merged document (`validateStartLogic`), so a
 * rule naming a block the same request removes is caught too.
 */
const createZV3SurveyStartLogic = (bound: boolean) =>
  documentArray(ZSurveyBlockLogic, { max: V3_SURVEY_MAX_START_LOGIC_RULES }, bound);
const createZV3SurveyEmbeddedFields = (bound: boolean) =>
  documentArray(ZV3SurveyEmbeddedField, { max: V3_SURVEY_MAX_EMBEDDED_FIELDS }, bound);
const createZV3SurveyHiddenFields = (bound: boolean): z.ZodType<z.output<typeof ZSurveyHiddenFields>> =>
  bound
    ? ZSurveyHiddenFields.extend({
        fieldIds: lengthBoundedArray(ZSurveyHiddenFields.shape.fieldIds.unwrap().element, {
          max: V3_SURVEY_MAX_HIDDEN_FIELDS,
        }).optional(),
      })
    : ZSurveyHiddenFields;

// App-survey trigger references an existing workspace action class by id.
// Existence/uniqueness is validated against workspace action classes at write time.
const ZV3SurveyTrigger = z.object({ actionClassId: z.cuid2() }).strict();

/**
 * App-survey runtime/distribution settings. Scalar defaults mirror the Survey DB defaults so a
 * provided `distribution` object fully determines the runtime config (top-level replacement semantics).
 * Only honored when `type === "app"`; rejected for link surveys (see addAppDistributionIssues).
 */
const createZV3SurveyDistribution = (bound: boolean) =>
  z
    .object({
      displayOption: ZSurveyDisplayOption.prefault("displayOnce"),
      displayPercentage: z.number().min(0.01).max(100).nullable().prefault(null),
      displayLimit: z.number().int().nonnegative().nullable().prefault(null),
      recontactDays: z.number().int().nonnegative().nullable().prefault(null),
      autoClose: z.number().int().nonnegative().nullable().prefault(null),
      keepEndingCardOpen: z.boolean().prefault(false),
      autoComplete: z
        .number()
        .int()
        .min(1, "Response limit must be greater than 0")
        .nullable()
        .prefault(null),
      delay: z.number().int().nonnegative().prefault(0),
      // Every plan, so deliberately outside `targeting` and its Contacts entitlement (ENG-3573).
      showConditions: ZShowConditions.prefault(null),
      triggers: documentArray(ZV3SurveyTrigger, { max: V3_SURVEY_MAX_TRIGGERS }, bound).prefault([]),
    })
    .strict();

const ZV3SurveyDistribution = createZV3SurveyDistribution(true);

// App-survey contact targeting. `filters: []` means "show to everyone".
const ZV3SurveyTargeting = z.object({ filters: ZSegmentFilters }).strict();

// ENG-7746: or a saved segment of the contact directory the survey's workspace uses. What a PATCH sends, and
// what GET returns for a survey targeted with a saved segment; never both forms at once.
const ZV3SurveySegmentTargeting = z.object({ segmentId: z.cuid2() }).strict();
const ZV3SurveyDocumentTargeting = z.union([ZV3SurveyTargeting, ZV3SurveySegmentTargeting]);

/**
 * Body-level validation for app-survey distribution/targeting: `distribution`/`targeting` are
 * app-only, so reject them on explicit `link` surveys. Within `distribution`, `displaySome` ("show a
 * limited number of times") must carry a `displayLimit` >= 1 (mirrors the editor's required "show
 * maximum of N times" input). `displayPercentage` is an INDEPENDENT throttle valid with ANY
 * `displayOption` — never coupled to `displaySome` — matching `ZSurvey` and the js-core runtime.
 */
function addAppDistributionIssues(
  survey: {
    distribution?: z.infer<typeof ZV3SurveyDistribution>;
    targeting?: z.infer<typeof ZV3SurveyDocumentTargeting>;
  },
  surveyType: TSurveyType | undefined,
  ctx: z.RefinementCtx
): void {
  if (surveyType === "link") {
    if (survey.distribution !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "'distribution' is only supported for app surveys (type: 'app')",
        params: { code: "unsupported_field" },
        path: ["distribution"],
      });
    }
    if (survey.targeting !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "'targeting' is only supported for app surveys (type: 'app')",
        params: { code: "unsupported_field" },
        path: ["targeting"],
      });
    }
    return;
  }

  // "displaySome" is capped by displayLimit, so a "limited" survey must specify a real limit (>= 1),
  // mirroring the editor. displayPercentage stays independent and is validated by the field schema.
  const distribution = survey.distribution;
  if (
    distribution?.displayOption === "displaySome" &&
    (distribution.displayLimit === null ||
      distribution.displayLimit === undefined ||
      distribution.displayLimit < 1)
  ) {
    ctx.addIssue({
      code: "custom",
      message: "displayLimit must be at least 1 when displayOption is 'displaySome'",
      params: { code: "missing_required_field" },
      path: ["distribution", "displayLimit"],
    });
  }
}

/**
 * Survey custom CSS as an API caller writes it (ENG-3641): source only, both keys required, strict — a
 * caller-supplied `compiled` or `processorVersion` is rejected, never trusted. `null` (or an empty
 * string) for a field means no CSS for it; `customCss: null` clears both. Processed on every write by
 * the shared custom CSS service, which also enforces the 20 000-byte survey budget.
 */
export const ZV3SurveyCustomCss = ZCustomCssInput.nullable().describe(
  "Survey custom CSS source: `{ light, dark }`, both keys required, each a CSS string or null. Light applies in both appearances, dark adds overrides. null clears both. Source only — compiled output is computed by the server."
);

// Multi-language respondent settings. Nullable to mirror the Survey columns: `null` and `false` both
// mean "off". On PATCH, omitting a key keeps the stored value and `null` clears it.
const ZV3SurveyLanguageSetting = z.boolean().nullable();

/** `bound: false` is for the stored document only — see `TV3SurveyDocumentSchemaOptions.boundArrays`. */
function createV3SurveyDocumentShape(options?: TV3LanguageCompatibilityOptions, bound = true) {
  return {
    name: ZV3SurveyName,
    status: ZSurveyStatus.prefault("draft"),
    metadata: ZSurveyMetadata.prefault({}),
    defaultLanguage: createZV3SurveyLanguageTag(options).prefault(DEFAULT_V3_SURVEY_LANGUAGE),
    languages: documentArray(
      createZV3SurveyLanguageInput(options),
      { max: V3_SURVEY_MAX_LANGUAGES },
      bound
    ).prefault([]),
    showLanguageSwitch: ZV3SurveyLanguageSetting.prefault(null),
    autoSelectLanguage: ZV3SurveyLanguageSetting.prefault(null),
    welcomeCard: ZSurveyWelcomeCard.prefault({ enabled: false }),
    blocks: createZV3SurveyBlocks(bound),
    endings: createZV3SurveyEndings(bound).prefault([]),
    hiddenFields: createZV3SurveyHiddenFields(bound).prefault({ enabled: false }),
    variables: createZV3SurveyVariables(bound).prefault([]),
    startLogic: createZV3SurveyStartLogic(bound).prefault([]),
    // ENG-6930: typed Embedded Data. Absent unless the request sent it: the legacy keys above are then
    // derived from it (`settleV3EmbeddedFieldFormats`), and the stored survey is parsed without it.
    embeddedFields: createZV3SurveyEmbeddedFields(bound).optional(),
    distribution: createZV3SurveyDistribution(bound).optional(),
    targeting: ZV3SurveyDocumentTargeting.optional(),
    customCss: ZV3SurveyCustomCss.optional(),
  };
}

/** How many option texts one PATCH may unlock: every option of a large survey in several languages. */
export const V3_SURVEY_MAX_UNLOCKED_OPTION_TEXTS = 10_000;
/**
 * ADR 0069: the option texts the caller deliberately unlocked on a published survey. The published lock
 * lets exactly these change. `language` is the language code, the default language's included.
 */
export const ZV3UnlockedOptionTexts = lengthBoundedArray(ZUnlockedOptionText, {
  max: V3_SURVEY_MAX_UNLOCKED_OPTION_TEXTS,
});

function createV3SurveyPatchShape(options?: TV3LanguageCompatibilityOptions) {
  return {
    unlockedOptionTexts: ZV3UnlockedOptionTexts.optional(),
    name: ZV3PatchSurveyName.optional(),
    status: ZSurveyStatus.optional(),
    metadata: ZSurveyMetadata.optional(),
    languages: lengthBoundedArray(createZV3SurveyLanguageInput(options), {
      max: V3_SURVEY_MAX_LANGUAGES,
    }).optional(),
    showLanguageSwitch: ZV3SurveyLanguageSetting.optional(),
    autoSelectLanguage: ZV3SurveyLanguageSetting.optional(),
    welcomeCard: ZSurveyWelcomeCard.optional(),
    blocks: createZV3SurveyBlocks(true).optional(),
    endings: createZV3SurveyEndings(true).optional(),
    hiddenFields: createZV3SurveyHiddenFields(true).optional(),
    variables: createZV3SurveyVariables(true).optional(),
    // Omitted: unchanged. `null` or `[]`: no rules before the first question. An array: replaces them.
    startLogic: createZV3SurveyStartLogic(true)
      .nullable()
      .transform((rules) => rules ?? [])
      .optional(),
    embeddedFields: createZV3SurveyEmbeddedFields(true).optional(),
    distribution: ZV3SurveyDistribution.optional(),
    targeting: ZV3SurveyDocumentTargeting.optional(),
    // Omitted: unchanged. `null`: clear both fields. An object: replaces both fields.
    customCss: ZV3SurveyCustomCss.optional(),
    // ENG-7670: the survey's brand kit. Not part of the survey document: `prepareV3SurveyPatchInput`
    // takes it out before the merge, and the patch checks it is usable in the survey's workspace.
    brandKitId: z.cuid2().optional(),
  };
}

const V3_SURVEY_DOCUMENT_SHAPE = createV3SurveyDocumentShape();

export function createZV3SurveyDocumentBaseSchema(options?: TV3SurveyDocumentSchemaOptions) {
  return z.preprocess(
    createV3SurveyDocumentNormalizer({
      allowInternalDefaultTranslationKey: options?.allowInternalDefaultTranslationKey,
      fallbackDefaultLanguage: options?.fallbackDefaultLanguage,
      applyDefaultLanguage: true,
      allowedLanguageCodes: options?.allowedLanguageCodes,
    }),
    z
      .object(createV3SurveyDocumentShape(options, options?.boundArrays ?? true))
      .strict()
      .superRefine(addLanguageIssues)
  );
}

export const ZV3SurveyDocumentBase = createZV3SurveyDocumentBaseSchema();

const V3_CREATE_SURVEY_DOCUMENT_SHAPE = {
  type: ZSurveyType.prefault("link"),
  ...V3_SURVEY_DOCUMENT_SHAPE,
  // A survey is created with its own filters; a saved segment is set afterwards with PATCH (ENG-7746).
  targeting: ZV3SurveyTargeting.optional(),
};

const { metadata: _metadata, ...V3_FILE_SURVEY_DOCUMENT_SHAPE } = V3_CREATE_SURVEY_DOCUMENT_SHAPE;

/** The create body as a Formbricks file's survey: see `DOCUMENT_ROOT_KEYS` for what it leaves out. */
const ZV3CreateSurveyDocumentObject = z.object(V3_FILE_SURVEY_DOCUMENT_SHAPE).strict();

const normalizeV3CreateSurveyDocument = createV3SurveyDocumentNormalizer({
  applyDefaultLanguage: true,
  generateMissingIds: "new",
});

function addCreateSurveyIssues(body: z.output<typeof ZV3CreateSurveyDocumentObject>, ctx: z.RefinementCtx) {
  addLanguageIssues(body, ctx);
  addAppDistributionIssues(body, body.type, ctx);
}

const ZV3CreateSurveyBodyBase = z.preprocess(
  normalizeV3CreateSurveyDocument,
  z
    .object({
      workspaceId: z.cuid2(),
      // ENG-7670: `brandKitId` is the create body's, not the document's (a Formbricks file has none).
      // Omitted, the survey starts with the workspace's default kit.
      brandKitId: z.cuid2().optional(),
      // ENG-7508: the create-only initial visibility. Omitted, the rule is unchanged: a signed-in
      // creator gets `restricted` when the gates are on, everyone else `workspace`. A requested
      // `restricted` is honoured or refused — never downgraded. PATCH does not accept it.
      visibility: ZSurveyVisibility.optional().describe(
        "Initial visibility, create only. Omitted: a signed-in creator gets `restricted` when survey visibility is enabled for the organization, `workspace` otherwise. `workspace`: readable by everyone with workspace access. `restricted`: owner and organization owners/managers only; needs a signed-in user and the feature, refused 403 `visibility_not_enabled` or 422 `visibility_change_not_allowed` otherwise."
      ),
      ...V3_CREATE_SURVEY_DOCUMENT_SHAPE,
    })
    .strict()
    .superRefine(addCreateSurveyIssues)
);

/**
 * The create body without the workspace it is created in or the link survey's share `metadata`: a
 * survey as a Formbricks file carries it (ADR 0024), so the file holds no server-owned field and
 * imports into whichever workspace the importer picks. Same rules as the create body, and strict, so its JSON Schema tells an AI assistant
 * editing a file which keys exist.
 */
export const ZV3CreateSurveyDocument = z.preprocess(
  normalizeV3CreateSurveyDocument,
  ZV3CreateSurveyDocumentObject.superRefine(addCreateSurveyIssues)
);

/**
 * What a create fills in for the caller (ENG-7264), before the shape pre-pass, which would otherwise
 * report each left-out id as a missing required field and each requested copy as missing options: the
 * ids, then the copies every question asked for (ids first: a copy carries its source option's id).
 * The normalizer's own id pass is then a no-op; it stays for callers that parse
 * `ZV3CreateSurveyDocument` directly.
 */
function completeCreateInput(value: unknown, ctx: z.RefinementCtx): unknown {
  if (!isPlainObject(value)) return value;
  const withIds = fillMissingSurveyDocumentIds(value, "new");
  if (!Array.isArray(withIds.blocks)) return withIds;
  const filled = fillV3SurveyBlocks(withIds.blocks);
  if (!filled.ok) {
    for (const issue of filled.invalidParams) addInvalidParamZodIssue(ctx, issue);
    return z.NEVER;
  }
  return { ...withIds, blocks: filled.blocks };
}

/**
 * {@link ZV3CreateSurveyDocument} as a reader of untrusted input: every key the document does not know,
 * at any depth, is reported as an `unsupported_field` issue at that key, exactly as the create body
 * reports it. A Formbricks file's survey is read with this (ENG-6850); the plain document schema stays
 * what its JSON Schema is generated from, since a pipe from `unknown` has no input shape to publish.
 */
export const ZV3CreateSurveyDocumentInput = z
  .unknown()
  .transform(completeCreateInput)
  .superRefine((value, ctx) => {
    for (const issue of getUnsupportedV3SurveyDocumentFields(value, DOCUMENT_ROOT_KEYS)) {
      addInvalidParamZodIssue(ctx, issue);
    }
  })
  .pipe(ZV3CreateSurveyDocument);

/**
 * A Formbricks file's survey read to *update* a stored survey (ENG-7264): the same checks as
 * {@link ZV3CreateSurveyDocumentInput}, but ids are filled with PATCH's `existing` reach and no copies
 * are filled at read. The file replaces a live survey, so a block, question, option, ending or variable
 * without its id is a dropped id, not a new item. The file states every option, so it takes neither
 * `optionsCopiedFrom` without choices nor `rowsShownIf`: the create schema it is read with refuses both.
 */
const ZV3UpdateSurveyDocument = z.preprocess(
  createV3SurveyDocumentNormalizer({ applyDefaultLanguage: true, generateMissingIds: "existing" }),
  ZV3CreateSurveyDocumentObject.superRefine(addCreateSurveyIssues)
);

export const ZV3SurveyFileUpdateDocumentInput = z
  .unknown()
  .transform((value) => (isPlainObject(value) ? fillMissingSurveyDocumentIds(value, "existing") : value))
  .superRefine((value, ctx) => {
    for (const issue of getUnsupportedV3SurveyDocumentFields(value, DOCUMENT_ROOT_KEYS)) {
      addInvalidParamZodIssue(ctx, issue);
    }
  })
  .pipe(ZV3UpdateSurveyDocument);

const createV3SurveyBodySchema = (rootKeys: Set<string>) =>
  z
    .unknown()
    .transform(completeCreateInput)
    .superRefine((value, ctx) => {
      for (const issue of getUnsupportedV3SurveyDocumentFields(value, rootKeys)) {
        addInvalidParamZodIssue(ctx, issue);
      }
    })
    .pipe(boundedSchema(ZV3CreateSurveyBodyBase));

export const ZV3CreateSurveyBody = createV3SurveyBodySchema(ROOT_KEYS);

/**
 * The create body for a reviewed import draft (`POST /api/internal/surveys/imports`): the client sends the
 * draft back, so like a Formbricks file it cannot choose `visibility` (ENG-7508) — the survey gets the
 * creator's default, and a draft naming one is refused as an `unsupported_field`.
 */
export const ZV3CreateSurveyImportDraftBody = createV3SurveyBodySchema(
  new Set([...ROOT_KEYS].filter((key) => key !== "visibility"))
);

/**
 * Where a created survey came from, for the `survey_created` analytics event and, through the request
 * URL the audit log keeps as `apiUrl`, the audit trail. One list so the query schema, the operation and
 * the clients cannot drift: each used to spell the union out by hand.
 */
export const V3_SURVEY_CREATED_FROM = ["blank", "template", "xm-template", "ai", "import"] as const;

export type TV3SurveyCreatedFrom = (typeof V3_SURVEY_CREATED_FROM)[number];

export const ZV3CreateSurveyQuery = z.object({
  createdFrom: z.enum(V3_SURVEY_CREATED_FROM).optional(),
});

export type TV3CreateSurveyQuery = z.infer<typeof ZV3CreateSurveyQuery>;

function createV3PatchSurveyBodyBase(
  defaultLanguage: string,
  options?: TV3LanguageCompatibilityOptions,
  surveyType?: TSurveyType
) {
  return z.preprocess(
    createV3SurveyDocumentNormalizer({
      fallbackDefaultLanguage: defaultLanguage,
      applyDefaultLanguage: false,
      generateMissingIds: "existing",
      allowedLanguageCodes: options?.allowedLanguageCodes,
    }),
    z
      .object(createV3SurveyPatchShape(options))
      .strict()
      .superRefine((body, ctx) => addLanguageIssues({ ...body, defaultLanguage }, ctx))
      .superRefine((body, ctx) => addAppDistributionIssues(body, surveyType, ctx))
      .refine((body) => Object.keys(body).length > 0, {
        message: "Request body must include at least one updatable field",
      })
  );
}

export function createZV3PatchSurveyBodySchema(
  defaultLanguage = DEFAULT_V3_SURVEY_LANGUAGE,
  options?: TV3LanguageCompatibilityOptions,
  surveyType?: TSurveyType
) {
  return z
    .unknown()
    .superRefine((value, ctx) => {
      for (const issue of getUnsupportedV3SurveyDocumentFields(
        value,
        PATCH_ROOT_KEYS,
        defaultLanguage,
        options,
        PATCH_TARGETING_KEYS
      )) {
        addInvalidParamZodIssue(ctx, issue);
      }
    })
    .pipe(boundedSchema(createV3PatchSurveyBodyBase(defaultLanguage, options, surveyType)));
}

export const ZV3PatchSurveyBody = createZV3PatchSurveyBodySchema();

/**
 * Block-level edit and reorder bodies (ENG-3069), shared by the REST routes and the MCP tools so
 * both surfaces reject the same payloads with the same messages.
 *
 * Two deliberate shape choices:
 *
 * - A tagged op list, not `{update:[], insert:[], remove:[]}` buckets. Ops apply in order against a
 *   working copy, so an `insert … after` may name a block an earlier op inserted; buckets cannot
 *   express that ordering. Slack, Linear and the Artifact DB all use this shape.
 * - References to *existing* blocks are plain non-empty strings, not `z.cuid2()`. A reference is
 *   resolved against the survey's stored ids and a miss is a semantic 422 `dangling_reference`;
 *   rejecting it at the schema as a 400 format error would tell the caller the wrong thing. Only
 *   *new* block ids need to be cuid2, and `ZSurveyBlockId` enforces that downstream.
 */
export const V3_SURVEY_BLOCK_OPS_MAX = 100;

// Bounded per the ENG-1652 policy: a reference is echoed back in `invalid_params[].reason` when it
// does not resolve, so an unbounded id would let a caller inflate the error body. cuid2 is 24-32
// chars; 128 is generous for any legitimate id.
const ZV3BlockRef = z.string().trim().min(1).max(128);

const ZV3SurveyBlockPayload = z
  .record(z.string(), z.unknown())
  .describe("Full block in the v3 survey document shape. Replaces the target block entirely.");

export const ZV3SurveyBlockInsertPosition = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("start").describe("Insert before every existing block.") }),
  z.strictObject({ type: z.literal("end").describe("Insert after every existing block.") }),
  z.strictObject({
    type: z.literal("after").describe("Insert directly after an existing block."),
    blockId: ZV3BlockRef.describe(
      "Block to insert after. May be a block inserted by an earlier op in the same request."
    ),
  }),
]);

export const ZV3SurveyBlockOp = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.literal("update").describe("Replace an existing block."),
    id: ZV3BlockRef.describe("Block to replace."),
    block: ZV3SurveyBlockPayload,
  }),
  z.strictObject({
    op: z.literal("insert").describe("Add a new block."),
    block: ZV3SurveyBlockPayload,
    position: ZV3SurveyBlockInsertPosition.describe("Where the new block goes."),
  }),
  z.strictObject({
    op: z.literal("remove").describe("Delete an existing block and every element in it."),
    id: ZV3BlockRef.describe("Block to delete."),
  }),
]);

export const ZV3ExpectedUpdatedAt = z.iso
  .datetime({ offset: true })
  .describe(
    "Optimistic-concurrency precondition: the survey's `updatedAt` from your last read. The write is rejected with 409 if the survey changed since."
  );

export const ZV3EditSurveyBlocksBody = z.strictObject({
  ops: lengthBoundedArray(ZV3SurveyBlockOp, {
    min: 1,
    max: V3_SURVEY_BLOCK_OPS_MAX,
    description: "Operations applied in order, atomically — all of them or none.",
  }),
  expectedUpdatedAt: ZV3ExpectedUpdatedAt.optional(),
  // ADR 0069: as on the survey PATCH, the option texts the caller deliberately unlocked.
  unlockedOptionTexts: ZV3UnlockedOptionTexts.optional().describe(
    "On a published survey, the option texts the person agreed to change ({ elementId, list, optionId, language }); ask them first, since a changed option keeps its earlier answers. A refused option text names the entry to add."
  ),
});

/**
 * Ceiling on a block order, defence in depth behind `reorderSurveyBlocks`'s bounded diagnostics.
 *
 * Not a batch size like `V3_SURVEY_BLOCK_OPS_MAX` — a valid order lists every block exactly once, so
 * the real bound is blocks-per-survey, which is `V3_SURVEY_MAX_BLOCKS`. Set generously (the largest
 * survey seen is 31 blocks) so no legitimate reorder is refused, while still keeping a 2 MB body from
 * turning into ~419k entries. ENG-1652's policy applied to the input, as `ops` already does.
 */
export const V3_SURVEY_BLOCK_ORDER_MAX = V3_SURVEY_MAX_BLOCKS;

export const ZV3SetSurveyBlockOrderBody = z.strictObject({
  order: lengthBoundedArray(ZV3BlockRef, {
    min: 1,
    max: V3_SURVEY_BLOCK_ORDER_MAX,
    description: "Every current block id, exactly once, in the desired order.",
  }),
  expectedUpdatedAt: ZV3ExpectedUpdatedAt.optional(),
});

/**
 * The CSS-only validation variant (ENG-3641), used by the editor's live check and `validate_survey`.
 * `surveyId`, when given, names an existing survey that must belong to `workspaceId`; survey scope
 * without one validates an unsaved draft. `creativeType` validates a creative's own CSS, compiled for
 * that creative's root element (ENG-4005). Read-only: it processes and reports, it never saves.
 */
export const ZV3SurveyCustomCssValidationRequest = z
  .object({
    operation: z.literal("customCss"),
    workspaceId: z.cuid2(),
    scope: ZCustomCssScope,
    surveyId: z.cuid2().optional(),
    creativeType: z.enum(["feedbackButton", "banner"]).optional(),
    data: z.object({ customCss: ZV3SurveyCustomCss }).strict(),
  })
  .strict()
  .refine((body) => body.scope === "survey" || body.surveyId === undefined, {
    message: "surveyId is only valid with scope 'survey'",
    path: ["surveyId"],
  })
  .refine(
    (body) => body.creativeType === undefined || (body.scope === "survey" && body.surveyId === undefined),
    { message: "creativeType is only valid with scope 'survey' and without surveyId", path: ["creativeType"] }
  );

export const ZV3SurveyValidationRequestBody = z.discriminatedUnion("operation", [
  z
    .object({
      operation: z.literal("create"),
      data: z.unknown(),
    })
    .strict(),
  z
    .object({
      operation: z.literal("patch"),
      surveyId: z.cuid2(),
      data: z.unknown(),
    })
    .strict(),
  ZV3SurveyCustomCssValidationRequest,
]);

/**
 * `-fLang-` is an editor-only delimiter: the shared label validators embed it in the issue message so
 * the editor can split the language list off for its toast (`survey-menu-bar.tsx`). v3 clients receive
 * these messages verbatim as `invalid_params[].reason`, so the marker is stripped here rather than in
 * the shared validators the editor still depends on. The suffix it precedes already ends in ": ", so
 * the segments are trimmed and rejoined with a single space.
 *
 * Deliberately not a regex. Wrapping the literal in a `\s*` on each side is quadratic on a long
 * whitespace run that contains no marker (Sonar S8786): the leading `\s*` matches to the end at every
 * start position, then backtracks looking for a literal that is not there. That run is reachable from
 * one request: `createZV3SurveyLanguageTag` interpolates the caller's raw language code into its
 * message and `.trim()` strips only the ends, so interior whitespace arrives here. Splitting on the
 * literal is linear by construction, with no bound to tune and nothing to backtrack.
 */
const FIELD_LANGUAGE_MARKER = "-fLang-";

function toV3InvalidParamReason(message: string): string {
  if (!message.includes(FIELD_LANGUAGE_MARKER)) {
    return message;
  }

  return message
    .split(FIELD_LANGUAGE_MARKER)
    .map((segment) => segment.trim())
    .join(" ");
}

/** Bounded like `formatZodIssues` in the wrapper: the issue list is as long as the caller made it. */
export function formatV3ZodInvalidParams(error: z.ZodError, fallbackName: string): InvalidParam[] {
  const invalidParams = new BoundedInvalidParams();

  for (const issue of error.issues) {
    invalidParams.push(() => {
      const params = "params" in issue && isPlainObject(issue.params) ? issue.params : {};
      const code = isInvalidParamCode(params.code) ? params.code : undefined;
      // The fields a custom issue carries from `addInvalidParamZodIssue` (a server fill refusal names the
      // reference it could not resolve), so a create reports them as PATCH and block edits do.
      const { identifier, referenceType, missingId } = params;

      return {
        name: issue.path.length > 0 ? issue.path.join(".") : fallbackName,
        reason: toV3InvalidParamReason(issue.message),
        ...(code ? { code } : {}),
        ...(typeof identifier === "string" ? { identifier } : {}),
        ...(typeof referenceType === "string"
          ? { referenceType: referenceType as NonNullable<InvalidParam["referenceType"]> }
          : {}),
        ...(typeof missingId === "string" ? { missingId } : {}),
      };
    });
  }

  return invalidParams.report(fallbackName, "request");
}

export type TV3SurveyBlockOp = z.infer<typeof ZV3SurveyBlockOp>;
export type TV3SurveyBlockInsertPosition = z.infer<typeof ZV3SurveyBlockInsertPosition>;
export type TV3EditSurveyBlocksBody = z.infer<typeof ZV3EditSurveyBlocksBody>;
export type TV3SetSurveyBlockOrderBody = z.infer<typeof ZV3SetSurveyBlockOrderBody>;
export type TV3SurveyDocument = z.infer<typeof ZV3SurveyDocumentBase>;
export type TV3CreateSurveyBody = z.infer<typeof ZV3CreateSurveyBody>;
/**
 * What a client sends to `POST /api/v3/surveys`: the schema's input, before parsing fills defaults and
 * maps the default language to the internal `default` translation key. Not interchangeable with
 * `TV3CreateSurveyBody`, the parsed result — a parsed body sent back is refused for that key.
 */
export type TV3CreateSurveyRequestBody = z.input<typeof ZV3CreateSurveyBody>;
export type TV3PatchSurveyBody = z.infer<typeof ZV3PatchSurveyBody>;
export type TV3SurveyValidationRequestBody = z.infer<typeof ZV3SurveyValidationRequestBody>;
export type TV3SurveyCustomCssValidationRequest = z.infer<typeof ZV3SurveyCustomCssValidationRequest>;
export type TV3SurveyDistribution = z.infer<typeof ZV3SurveyDistribution>;
export type TV3SurveyTargeting = z.infer<typeof ZV3SurveyDocumentTargeting>;
export type TV3SurveyFilterTargeting = z.infer<typeof ZV3SurveyTargeting>;
export type TV3SurveyTargetingFilters = TV3SurveyFilterTargeting["filters"];
export type TV3SurveyTrigger = z.infer<typeof ZV3SurveyTrigger>;
