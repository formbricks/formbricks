import { z } from "zod";
import type { Prisma } from "@formbricks/database/prisma";
import {
  EMBEDDED_DATA_DEFAULT_VALUE_MAX_LENGTH,
  EMBEDDED_DATA_NAME_MAX_LENGTH,
  NULL_BYTE_MESSAGE,
  type TEmbeddedData,
  ZEmbeddedDataDefaultValue,
  ZEmbeddedDataSource,
  ZEmbeddedDataType,
  hasNoNullByte,
} from "@formbricks/types/embedded-data";
import { InvalidInputError, OperationNotAllowedError } from "@formbricks/types/errors";
import { ZSurveyStatus } from "@formbricks/types/surveys/types";
import { EMBEDDED_DATA_LIBRARY_MAX_FIELDS } from "./limits";

/**
 * A shared (library) Embedded Data field: the same row as a local one, narrowed to the half of the
 * `key` / `surveyId` pair that the library holds. `ZEmbeddedData` already refuses any other
 * combination; this type is what lets a reader stop re-checking it.
 */
export type TSharedEmbeddedData = Omit<TEmbeddedData, "key" | "surveyId"> & {
  key: string;
  surveyId: null;
};

/** A library row as the manager lists it — the definition plus how many surveys link it. */
export type TSharedEmbeddedDataListItem = TSharedEmbeddedData & { surveyCount: number };

/** One survey that links a field. Enough to render the usage popover without a second fetch. */
export const ZEmbeddedDataUsageItem = z.object({
  id: z.cuid2(),
  name: z.string(),
  status: ZSurveyStatus,
});

export type TEmbeddedDataUsageItem = z.infer<typeof ZEmbeddedDataUsageItem>;

/**
 * The surveys linking a field, as one reader may see them. A Restricted survey the reader cannot see is
 * counted but never named (ENG-6811), so `surveys.length + hiddenSurveyCount` is the same total the
 * library list's `surveyCount` reports.
 */
export type TEmbeddedDataUsage = {
  surveys: TEmbeddedDataUsageItem[];
  hiddenSurveyCount: number;
};

/**
 * A library row with its usage in one read: the first few surveys the reader may see by name, how many
 * link it in all, and how many of those the reader may not see.
 */
export type TSharedEmbeddedDataWithUsage = TSharedEmbeddedDataListItem & TEmbeddedDataUsage;

/** Every survey linking the field, seen or not. */
export const getEmbeddedDataUsageTotal = (usage: TEmbeddedDataUsage): number =>
  usage.surveys.length + usage.hiddenSurveyCount;

/** The reader's survey visibility, resolved only on the paths that name surveys. */
export type TResolveVisibleSurveyWhere = () => Promise<Prisma.SurveyWhereInput>;

/**
 * What a caller may supply when adding a field to the library.
 *
 * Deliberately only the columns an author picks: `key` and `source` are here because they are set
 * once, and `surveyId` is absent because a library field belongs to no survey. The cross-field rules
 * — a default that agrees with `dataType`, `locked` only on ingested, computed limited to string or
 * number, the key's charset and the reserved-name refusal — are **not** restated. They live on
 * `ZEmbeddedData`, which the service runs over the whole prospective row, so this schema and the row
 * schema cannot drift into disagreeing about what a valid field is.
 */
/**
 * The create-time length caps `ZEmbeddedDataName` defers to this path.
 *
 * `ZEmbeddedData` deliberately leaves `name` uncapped so the backfill can read back a row copied
 * from a variable name or a hidden field id, neither of which is bounded — and it says the limit
 * belongs here instead. It matters because `ZLinkedEmbeddedField` carries `name` and `defaultValue`
 * into public survey payloads, so one oversized library field inflates every linked survey's
 * payload for every respondent.
 */
const NAME_MAX = EMBEDDED_DATA_NAME_MAX_LENGTH;
const DESCRIPTION_MAX = 1000;
const DEFAULT_VALUE_MAX = EMBEDDED_DATA_DEFAULT_VALUE_MAX_LENGTH;

/** A string default, capped; the other branches are scalars and bounded by their own types. */
const ZCappedDefaultValue = ZEmbeddedDataDefaultValue.refine(
  (value) => typeof value !== "string" || value.length <= DEFAULT_VALUE_MAX,
  `A default value may be at most ${String(DEFAULT_VALUE_MAX)} characters`
).refine(
  (value) => typeof value !== "string" || hasNoNullByte(value),
  `A default value ${NULL_BYTE_MESSAGE}`
);

const ZDescription = z
  .string()
  .max(DESCRIPTION_MAX)
  .refine(hasNoNullByte, `Description ${NULL_BYTE_MESSAGE}`)
  .nullish();

/** A library key as a caller sends it. Its charset and the reserved names are the row schema's. */
const ZLibraryKey = z.string().refine(hasNoNullByte, `Key ${NULL_BYTE_MESSAGE}`);

export const ZCreateSharedEmbeddedDataInput = z
  .object({
    key: ZLibraryKey,
    name: z.string().max(NAME_MAX),
    description: ZDescription,
    source: ZEmbeddedDataSource,
    dataType: ZEmbeddedDataType.optional(),
    defaultValue: ZCappedDefaultValue.optional(),
    locked: z.boolean().optional(),
  })
  .strict();

export type TCreateSharedEmbeddedDataInput = z.infer<typeof ZCreateSharedEmbeddedDataInput>;

/**
 * What a caller may change on a library field.
 *
 * `key` and `source` are absent because they are immutable, and not for symmetry: a survey stores a
 * field's value under a `storageKey` whose shape depends on the source (a cuid for computed, the URL
 * param name for ingested), so flipping either would point every linked survey at data it can no
 * longer address. `dataType` is editable but guarded — see `updateSharedEmbeddedData`.
 */
export const ZUpdateSharedEmbeddedDataInput = z
  .object({
    name: z.string().max(NAME_MAX).optional(),
    description: ZDescription,
    dataType: ZEmbeddedDataType.optional(),
    defaultValue: ZCappedDefaultValue.optional(),
    locked: z.boolean().optional(),
  })
  .strict();

export type TUpdateSharedEmbeddedDataInput = z.infer<typeof ZUpdateSharedEmbeddedDataInput>;

/** Promoting a local field only needs the library name it will be filed under. */
export const ZPromoteEmbeddedDataInput = z
  .object({
    key: ZLibraryKey,
    description: ZDescription,
  })
  .strict();

export type TPromoteEmbeddedDataInput = z.infer<typeof ZPromoteEmbeddedDataInput>;

/**
 * A library key that is already taken in this workspace.
 *
 * Subclasses `InvalidInputError` rather than replacing it, so any handler that only knows the base
 * class still maps it to the same 400. `name` is deliberately left as the parent's: `isExpectedError`
 * matches on it, and a new name would start reporting a duplicate key to Sentry as a fault.
 *
 * `existingId` is the row already holding the key, and it is only ever populated on promote — the
 * editor offers "replace this field with the library one", which needs the library row's id. A plain
 * create has no such offer to make and passes null.
 */
export class EmbeddedDataKeyConflictError extends InvalidInputError {
  readonly existingId: string | null;

  constructor(existingId: string | null = null) {
    super("Embedded data key already exists");
    this.existingId = existingId;
  }
}

/**
 * A write refused because of the surveys that already link the field — a delete that would strip the
 * field from all of them, or a `dataType` change that would reinterpret responses they have already
 * collected.
 *
 * Carries the usage rather than just a count so the caller can name the surveys in the refusal
 * instead of sending the user to find them.
 */
export class EmbeddedDataInUseError extends OperationNotAllowedError {
  readonly usage: TEmbeddedDataUsage;

  constructor(message: string, usage: TEmbeddedDataUsage) {
    super(message);
    this.usage = usage;
  }
}

/**
 * A create or promote refused because the workspace's library is at its cap. Subclasses
 * `InvalidInputError` for the same reason as {@link EmbeddedDataKeyConflictError}.
 */
export class EmbeddedDataLibraryFullError extends InvalidInputError {
  constructor() {
    super(`A workspace's library can hold at most ${String(EMBEDDED_DATA_LIBRARY_MAX_FIELDS)} fields`);
  }
}

/** One thing a bulk create refuses in the request, on the field at `index`. */
export type TBulkCreateIssue = {
  index: number;
  /** The property it is about. */
  field: string;
  message: string;
  code?: "duplicate_identifier";
};

/**
 * What became of one field of a bulk create: `created`, or already in the library under its key with the
 * same definition (`unchanged`) or another one (`conflict`). `field` is the stored row in every case.
 */
export type TBulkCreateRow = {
  status: "created" | "unchanged" | "conflict";
  field: TSharedEmbeddedData;
};

/** A bulk create: one row per requested field, in order, or every issue and nothing written. */
export type TBulkCreateResult =
  | { ok: true; rows: TBulkCreateRow[] }
  | { ok: false; issues: TBulkCreateIssue[] };

/** The field a survey keeps under one storage key, as far as promoting it needs to know. */
export type TSurveyEmbeddedField = { id: string; libraryKey: string | null };
