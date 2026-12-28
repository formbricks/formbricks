import { z } from "zod";
import { RESERVED_FIELD_NAMES } from "./reserved-field-names";
import { isLegacyIdCharset, isSafeIdentifier } from "./safe-identifier";
import { RESERVED_DECLARED_FIELD_NAMES } from "./surveys/validation";

/**
 * Longest allowed library key.
 *
 * Deliberately not applied to `name`: a key is always newly authored, but a name can arrive from a
 * migrated variable or hidden field, and the legacy schemas cap neither. See {@link ZEmbeddedData}.
 */
export const EMBEDDED_DATA_KEY_MAX_LENGTH = 255;

/**
 * Authoring caps on a field's display name and string default: what a write that *declares* a field
 * may send (the library manager, the v3 survey document). Not applied when reading a stored row; see
 * `ZEmbeddedDataName`.
 */
export const EMBEDDED_DATA_NAME_MAX_LENGTH = 255;
export const EMBEDDED_DATA_DEFAULT_VALUE_MAX_LENGTH = 1000;

const NULL_BYTE = "\u0000";

/** Postgres text cannot hold U+0000; no stored value has one, so refusing it never hides a row. */
export const hasNoNullByte = (value: string): boolean => !value.includes(NULL_BYTE);

export const NULL_BYTE_MESSAGE = "must not contain NULL bytes";

/**
 * Where an Embedded Data field's value comes from.
 *
 * - `computed` — set inside the survey by logic (what used to be a "variable")
 * - `ingested` — arrives from outside via URL param or SDK (what used to be a "hidden field")
 * - `reserved` — auto-captured system metadata. Read-only, globally available to every survey, and
 *   **never stored as a row**: reserved fields are a static catalog in code (ENG-1839). The value
 *   lives in this enum so the resolver and the catalog share one vocabulary; `ZEmbeddedData`
 *   rejects it, because that schema describes a stored row.
 */
export const ZEmbeddedDataSource = z.enum(["computed", "ingested", "reserved"]);

export type TEmbeddedDataSource = z.infer<typeof ZEmbeddedDataSource>;

export const ZEmbeddedDataType = z.enum(["string", "number", "boolean", "date"]);

export type TEmbeddedDataType = z.infer<typeof ZEmbeddedDataType>;

/**
 * A field's fallback value.
 * For `computed` fields this is the initial value; for `ingested` fields it is used when nothing
 * arrives from the URL or the SDK. The runtime type has to agree with the field's `dataType` —
 * `ZEmbeddedData` enforces that, since `dataType` is what ingest coerces against.
 */
export const ZEmbeddedDataDefaultValue = z.union([z.string(), z.number(), z.boolean()]).nullable();

export type TEmbeddedDataDefaultValue = z.infer<typeof ZEmbeddedDataDefaultValue>;

/**
 * A field's display name.
 *
 * Blank rather than empty: `name` is the label the library and the editor render, and a
 * whitespace-only one draws a row with nothing to read or click. Checked, not trimmed, so the
 * stored value is never silently rewritten.
 *
 * No length cap, for the same reason `storageKey` has none. A migrated field's name is copied
 * from a variable name or a hidden field id, and neither `ZSurveyVariable` nor
 * `ZSurveyHiddenFields` bounds its length, so a stored survey can carry one longer than any cap
 * we would pick. Capping here would let the backfill write a row that then fails to read back —
 * a failure that only surfaces once ENG-1837 points readers at these tables. The create-time
 * limit belongs on the authoring path, alongside the naming rule.
 */
const ZEmbeddedDataName = z
  .string()
  .refine((value) => value.trim().length > 0, "Name must not be blank")
  .refine(hasNoNullByte, `Name ${NULL_BYTE_MESSAGE}`);

/**
 * A `date` default is stored as a string, so pin it to ISO 8601 — either a date or a datetime. The read
 * side applies the same rule without zod (`./iso-date`); `iso-date.test.ts` keeps the two equal.
 */
export const ZIsoDateOrDateTime = z.union([z.iso.date(), z.iso.datetime()]);

/** Runtime type each non-date `dataType` expects its default value to have. */
const DEFAULT_VALUE_TYPE_BY_DATA_TYPE = {
  string: "string",
  number: "number",
  boolean: "boolean",
} as const;

/**
 * The `dataType`s a computed field may have: what the logic engine can calculate.
 *
 * The one place this rule lives, so a new computed type is one edit here: the row schema below, the
 * v3 survey document (`apps/web/app/api/v3/surveys/embedded-fields.ts`) and every other writer read
 * it. ENG-6935 added `date`: Set value computes dates (`now()`), stored in `response.variables` as
 * ISO 8601 UTC strings, and the legacy `variables` projection leaves them out (json-shapes §6).
 * ENG-6973 added `boolean`: Set value assigns True, False or another true/false field in one step,
 * stored in `response.variables` as a real boolean, and left out of the legacy projection like dates.
 */
export const COMPUTED_EMBEDDED_DATA_TYPES: readonly TEmbeddedDataType[] = [
  "string",
  "number",
  "date",
  "boolean",
];

/** One broken definition rule, keyed by the field it is about. */
export interface TEmbeddedFieldDefinitionIssue {
  path: "dataType" | "defaultValue" | "locked";
  message: string;
}

/**
 * The rules a field definition has to satisfy whoever writes it, as plain issues.
 *
 * Shared by the row schema ({@link ZEmbeddedData}) and the v3 survey document, which takes a field's
 * definition without the row's ownership columns: both have to refuse the same definitions with the
 * same messages, or a field the API accepted could fail to load as a row.
 */
export const getEmbeddedFieldDefinitionIssues = (field: {
  source: TEmbeddedDataSource;
  dataType: TEmbeddedDataType;
  defaultValue: TEmbeddedDataDefaultValue;
  locked: boolean;
}): TEmbeddedFieldDefinitionIssue[] => {
  const issues: TEmbeddedFieldDefinitionIssue[] = [];

  // Locking blocks writes from outside, which only ingested fields receive.
  if (field.locked && field.source !== "ingested") {
    issues.push({ path: "locked", message: "Only ingested fields can be locked" });
  }

  // The logic engine can only calculate the types in COMPUTED_EMBEDDED_DATA_TYPES.
  if (field.source === "computed" && !COMPUTED_EMBEDDED_DATA_TYPES.includes(field.dataType)) {
    const leading = COMPUTED_EMBEDDED_DATA_TYPES.slice(0, -1).join(", ");
    const [last] = COMPUTED_EMBEDDED_DATA_TYPES.slice(-1);
    issues.push({ path: "dataType", message: `Computed fields support only ${leading} or ${last}` });
  }

  // `dataType` is what ingest coerces against, so a default that disagrees with it would surface
  // far from here — as a wrong value in the resolver, or a coercion failure at ingest.
  if (field.defaultValue !== null) {
    if (field.dataType === "date") {
      const isIsoString =
        typeof field.defaultValue === "string" && ZIsoDateOrDateTime.safeParse(field.defaultValue).success;
      if (!isIsoString) {
        issues.push({
          path: "defaultValue",
          message: "A date field's default value must be an ISO 8601 date or datetime string",
        });
      }
    } else {
      const expectedType = DEFAULT_VALUE_TYPE_BY_DATA_TYPE[field.dataType];
      if (typeof field.defaultValue !== expectedType) {
        issues.push({
          path: "defaultValue",
          message: `A ${field.dataType} field's default value must be a ${expectedType}`,
        });
      }
    }
  }

  return issues;
};

/**
 * One Embedded Data field definition, owned by a workspace.
 *
 * A field is either **local** (used by a single survey) or **shared** (part of the workspace
 * library). That isn't stored as a flag: `surveyId` is the owner and `key` is the library name, so a
 * local field has `surveyId` set and `key` null, and a shared field the other way round. Use
 * {@link isLocalEmbeddedData} rather than re-deriving it at each call site.
 */
/** What `ZEmbeddedData` says about a library key on one of the reserved lists. */
export const RESERVED_EMBEDDED_DATA_KEY_MESSAGE = "Key is reserved";

export const ZEmbeddedData = z
  .object({
    id: z.cuid2(),
    createdAt: z.date(),
    updatedAt: z.date(),
    // Library name — workspace-unique and immutable. Null for local fields, which aren't listed in
    // the shared library and therefore have no library name.
    key: z
      .string()
      .max(EMBEDDED_DATA_KEY_MAX_LENGTH)
      .refine(isSafeIdentifier, "Key must start with a lowercase letter and contain only a-z, 0-9 and _")
      // A library key is always newly authored (local fields carry `key: null`), so it goes through
      // the strict create-time rule. Without this a shared ingested field could be keyed `verify` or
      // `lang`, and ingestion would then refuse to fill it — a field that can never hold a value.
      //
      // Two sets, not one, and they must stay separate. `RESERVED_DECLARED_FIELD_NAMES` is also the
      // capture-refusal list used by `getHiddenFieldsFromSearchParams`, so a name added there stops
      // being ingestible for surveys that already declare it; `RESERVED_FIELD_NAMES` is
      // authoring-only, and merging the two would silently break live URL capture on existing
      // surveys (see reserved-field-names.ts). A reserved-catalog name is refused for the same
      // reason as the rest: the reserved read of that name would permanently shadow the field.
      .refine((key) => {
        const normalizedKey = key.toLowerCase();
        return !RESERVED_DECLARED_FIELD_NAMES.has(normalizedKey) && !RESERVED_FIELD_NAMES.has(normalizedKey);
      }, RESERVED_EMBEDDED_DATA_KEY_MESSAGE)
      .nullable(),
    name: ZEmbeddedDataName,
    description: z.string().nullable(),
    source: ZEmbeddedDataSource,
    dataType: ZEmbeddedDataType.prefault("string"),
    defaultValue: ZEmbeddedDataDefaultValue,
    locked: z.boolean().prefault(false),
    surveyId: z.cuid2().nullable(),
    workspaceId: z.cuid2(),
  })
  .superRefine((field, ctx) => {
    // Reserved fields are a code catalog, never rows. Rejecting the value here keeps the row schema
    // honest about what can be persisted, and gives ENG-1839 an unambiguous starting point.
    if (field.source === "reserved") {
      ctx.addIssue({
        code: "custom",
        message: "Reserved fields are a code catalog and are never stored as rows",
        path: ["source"],
      });
    }

    // A local field belongs to exactly one survey and has no library key; a shared field has a
    // library key and belongs to no single survey. Exactly one of the two is always set.
    if (field.surveyId !== null && field.key !== null) {
      ctx.addIssue({
        code: "custom",
        message: "A field owned by a survey is local and must not have a library key",
        path: ["key"],
      });
    }
    if (field.surveyId === null && field.key === null) {
      ctx.addIssue({
        code: "custom",
        message: "A field must either belong to a survey or have a library key",
        path: ["key"],
      });
    }

    for (const issue of getEmbeddedFieldDefinitionIssues(field)) {
      ctx.addIssue({ code: "custom", message: issue.message, path: [issue.path] });
    }
  });

export type TEmbeddedData = z.infer<typeof ZEmbeddedData>;

/**
 * `ZEmbeddedData`'s issues for a prospective row, **grandfathering a key the row already has**.
 *
 * A library key is immutable, and the reserved lists grow: `latitude` and `longitude` joined them with
 * ENG-7817, after a workspace could already hold a library field under either key. Without this, every
 * later edit of such a field — even a rename — would be refused with "Key is reserved", and nothing the
 * author could change would fix it. So on an existing row (`storedKey`), the reserved-key complaint is
 * dropped while the key is the one stored. A new key, a create and a promotion pass `null` and keep the
 * full rule.
 */
export const getEmbeddedDataRowIssues = (
  candidate: unknown,
  storedKey: string | null = null
): z.core.$ZodIssue[] => {
  const parsed = ZEmbeddedData.safeParse(candidate);
  if (parsed.success) return [];

  const candidateKey: unknown =
    typeof candidate === "object" && candidate !== null && "key" in candidate ? candidate.key : null;
  const isGrandfathered = storedKey !== null && candidateKey === storedKey;
  return parsed.error.issues.filter(
    (issue) =>
      !(isGrandfathered && issue.path[0] === "key" && issue.message === RESERVED_EMBEDDED_DATA_KEY_MESSAGE)
  );
};

/**
 * True when the field is used by a single survey rather than being part of the workspace library.
 * Derived from `surveyId` so there is no stored flag to drift out of step.
 */
export const isLocalEmbeddedData = (field: Pick<TEmbeddedData, "surveyId">): boolean =>
  field.surveyId !== null;

/**
 * Links a survey to an Embedded Data field, and records the key that field's value is stored under
 * inside that survey.
 *
 * `workspaceId` is part of both foreign keys in the schema, so a survey cannot link a field defined
 * in another workspace.
 *
 * `storageKey` holds exactly the restrictions `ZSurveyHiddenFields.fieldIds` already imposes on
 * stored surveys, and no more. Migrated fields keep their original address — a cuid for a computed
 * field, and for an ingested field a legacy name that may carry uppercase letters or hyphens — so
 * anything stricter would fail the ENG-1835 backfill on a name a survey is using today.
 *
 * What that leaves in: `isLegacyIdCharset`, because the load path enforces it, so no survey that
 * still loads can hold a name outside it. That rules out the case with a concrete failure — for an
 * ingested field `storageKey` is the URL param name, so a padded `" plan "` never matches `?plan=`
 * while `@@unique([surveyId, storageKey])` counts it as distinct from `"plan"`, giving one survey
 * two fields where one can never hold a value.
 *
 * What that leaves out: `isSafeIdentifier`, any length cap, and the reserved names. Reserved is the
 * subtle one — `RESERVED_DECLARED_FIELD_NAMES` is `FORBIDDEN_IDS` plus the link-survey system
 * params, so a survey stored before those params were reserved can still hold a hidden field named
 * `lang` and still load. Rejecting it here would strand that survey mid-backfill. The strict rule
 * belongs on the create path instead — see the enforcement points on ENG-1839.
 */
export const ZSurveyEmbeddedData = z.object({
  id: z.cuid2(),
  workspaceId: z.cuid2(),
  surveyId: z.cuid2(),
  embeddedDataId: z.cuid2(),
  storageKey: z
    .string()
    .refine((key) => key.trim().length > 0, "Storage key must not be blank")
    .refine(isLegacyIdCharset, "Storage key must contain only letters, digits, hyphens and underscores"),
});

export type TSurveyEmbeddedData = z.infer<typeof ZSurveyEmbeddedData>;

/**
 * The Zod mirror of `TLinkedEmbeddedField` (embedded-data-resolver.ts) — a stored field definition
 * paired with the survey link that addresses it, as it rides inlined on a survey object.
 *
 * It exists as a schema because ENG-1837 inlines these pairs onto `ZSurveyBase`, and Zod v4 strips
 * keys a schema does not declare: without this the join would survive the fetch and then vanish the
 * first time a survey passed through `ZSurvey.parse` — including on the SDK and link-survey payload
 * paths, which are exactly the ones that need it.
 *
 * Only the columns a reader or a writer actually needs are mirrored — the resolver's
 * `TResolvableEmbeddedField`, plus `name`, plus the two addresses below — never the row's owning
 * survey, workspace or timestamps: this shape ships to public survey payloads, so anything extra
 * would be a leak rather than an unused field. A type-level assignability test in
 * embedded-data-resolver.survey-fields.test.ts keeps the two definitions in step.
 *
 * **One shape for read and write** (ENG-3228). The survey write path accepts these same pairs, so
 * `id` and `key` have to survive the read or the editor could never hand a shared link back: a
 * shared entry says which library row it links by carrying that row's `id`, and `key !== null` is
 * what marks it shared in the first place. Both are the same exposure class as the survey and
 * segment ids that already ship in these payloads.
 *
 * `id` is optional because the pairs `embeddedFieldsFromLegacyInput` builds from legacy input
 * describe no stored row and have no id to give. `key` is not: a row always knows
 * whether it is in the library, and a local one is `null`.
 *
 * Deliberately a plain string rather than {@link ZEmbeddedData}'s `key`, which refuses reserved and
 * non-identifier spellings. That rule belongs where a library key is *authored*; here the key only
 * names a row that already passed it, and re-running it would refuse to read back a row the library
 * accepted under an earlier version of the list.
 */
export const ZLinkedEmbeddedField = z.object({
  field: z.object({
    id: z.cuid2().optional(),
    key: z.string().nullable(),
    name: ZEmbeddedDataName,
    source: ZEmbeddedDataSource,
    dataType: ZEmbeddedDataType,
    defaultValue: ZEmbeddedDataDefaultValue,
    locked: z.boolean(),
  }),
  link: ZSurveyEmbeddedData.pick({ storageKey: true }),
});
