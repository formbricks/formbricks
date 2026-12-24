import { createId } from "@paralleldrive/cuid2";
import {
  type TEmbeddedData,
  type TEmbeddedDataDefaultValue,
  type TEmbeddedDataSource,
  type TEmbeddedDataType,
  ZEmbeddedData,
  ZEmbeddedDataSource,
  ZEmbeddedDataType,
  getEmbeddedDataRowIssues,
} from "@formbricks/types/embedded-data";

/**
 * What the library field form may offer, and how a control's draft value maps onto a stored one.
 *
 * Everything here that looks like a rule is **asked of `ZEmbeddedData` rather than restated**: which
 * sources can be authored, which data types a source allows, and whether a source can be locked are
 * all answered by parsing a probe row through the same schema the service validates against
 * (`assertValidRow` in lib/library.ts). A component that hard-coded "computed means text or number"
 * would be a second copy of a rule that already exists, and the copy is the one that drifts when the
 * schema changes.
 */

/**
 * A row that differs from a valid one only in the columns under test.
 *
 * Real ids, because `ZEmbeddedData` checks them as cuid2 and a placeholder would make every probe
 * fail for the wrong reason. `probe_key` is deliberately not a reserved name — the key rule is a
 * different question from the ones asked here, and a reserved key would make every answer `false`.
 */
const PROBE_ROW: TEmbeddedData = {
  id: createId(),
  createdAt: new Date(0),
  updatedAt: new Date(0),
  key: "probe_key",
  name: "Probe",
  description: null,
  source: "ingested",
  dataType: "string",
  defaultValue: null,
  locked: false,
  surveyId: null,
  workspaceId: createId(),
};

/** Whether `ZEmbeddedData` accepts a row that differs from {@link PROBE_ROW} only by `patch`. */
const acceptsField = (patch: Partial<TEmbeddedData>): boolean =>
  ZEmbeddedData.safeParse({ ...PROBE_ROW, ...patch }).success;

/**
 * Display order for the source radios: the passed-in case is the common one, so it leads.
 *
 * Only the *order* is decided here — membership is not. A source the schema accepts but this list
 * does not name still appears, after the ones it does, so gaining one shows up unordered rather than
 * not at all. `reserved` never appears, because the schema refuses it: reserved fields are a code
 * catalog and never stored rows.
 */
const SOURCE_DISPLAY_PRIORITY: readonly TEmbeddedDataSource[] = ["ingested", "computed"];

const sourceDisplayRank = (source: TEmbeddedDataSource): number => {
  const rank = SOURCE_DISPLAY_PRIORITY.indexOf(source);
  return rank === -1 ? SOURCE_DISPLAY_PRIORITY.length : rank;
};

/**
 * The sources an author may pick in the library form.
 *
 * The probe pins `dataType` explicitly rather than inheriting {@link PROBE_ROW}'s: `acceptsField`
 * answers `false` for *any* schema issue, so a source constrained away from `string` would drop out
 * of the radio group entirely instead of appearing unordered. Naming the type here makes the
 * question "can this source exist at all" rather than "can it exist as a string", and keeps the
 * promise below — that a source the schema gains still shows up — true.
 */
export const getAuthorableSources = (): TEmbeddedDataSource[] =>
  ZEmbeddedDataSource.options
    .filter((source) => getDataTypesForSource(source).length > 0)
    .sort((a, b) => sourceDisplayRank(a) - sourceDisplayRank(b));

/** The data types a source may take: what `ZEmbeddedData` accepts for it (every type since ENG-6973). */
export const getDataTypesForSource = (source: TEmbeddedDataSource): TEmbeddedDataType[] =>
  ZEmbeddedDataType.options.filter((dataType) => acceptsField({ source, dataType }));

/** Whether a source's values can be locked against what arrives from outside. */
export const isLockableSource = (source: TEmbeddedDataSource): boolean =>
  acceptsField({ source, locked: true });

/**
 * The data type a form should fall back to when the current one is no longer offered — which happens
 * when the author switches a `date` or `boolean` field to `Calculated`.
 *
 * Keeping the current type when it is still allowed matters: switching source and back must not
 * silently retype the field.
 */
export const narrowDataTypeToSource = (
  dataType: TEmbeddedDataType,
  source: TEmbeddedDataSource
): TEmbeddedDataType => {
  const allowed = getDataTypesForSource(source);
  if (allowed.includes(dataType)) return dataType;
  // A source the schema allows no type at all cannot reach the form — `getAuthorableSources` filters
  // on exactly that — but the signature accepts one, and `allowed[0]` would hand back `undefined`
  // wearing a `TEmbeddedDataType`. Falling back to `string` keeps the return honest.
  return allowed[0] ?? "string";
};

/**
 * The stored default a form draft stands for.
 *
 * A blank draft is "no default", never `""` — an empty string is a value an ingested field would
 * then be filled with. A draft that cannot be read as the data type is forwarded **as the author
 * typed it** rather than dropped or rejected here: `ZEmbeddedData` is the one place that decides
 * whether a default agrees with its `dataType`, and forwarding lets it answer in its own words
 * instead of this function inventing a second message.
 */
export const parseDefaultValueDraft = (
  draft: string,
  dataType: TEmbeddedDataType
): TEmbeddedDataDefaultValue => {
  if (draft.trim() === "") return null;

  switch (dataType) {
    case "number": {
      const parsed = Number(draft);
      return Number.isFinite(parsed) ? parsed : draft;
    }
    case "boolean": {
      if (draft === "true") return true;
      if (draft === "false") return false;
      return draft;
    }
    // `date` defaults are stored as ISO 8601 strings, so the picker's value passes straight through.
    case "string":
    case "date":
      return draft;
  }
  throw new Error("Unhandled embedded data type", { cause: dataType satisfies never });
};

/** The inverse of {@link parseDefaultValueDraft}: what a control shows for a stored default. */
export const formatDefaultValueDraft = (defaultValue: TEmbeddedDataDefaultValue): string =>
  defaultValue === null ? "" : String(defaultValue);

/**
 * How the "Used in" cell reads, as a shape a component turns into copy.
 *
 * A descriptor rather than a translated string: `t()` calls have to be statically resolvable for the
 * key scanner, so the keys stay in the component and only the branch is decided here.
 *
 * **One `used` branch, not `single` and `multiple`.** Choosing between a "1 survey" key and an
 * "{count} surveys" key would put English's plural rule in TypeScript, and most locales do not share
 * it — Russian needs a third form for 2-4, Romanian a different one from 20 up. The count goes to a
 * single ICU plural key, which resolves the category per locale.
 */
export type TUsageLabel = { kind: "unused" } | { kind: "used"; count: number };

export const getUsageLabel = (surveyCount: number): TUsageLabel =>
  surveyCount <= 0 ? { kind: "unused" } : { kind: "used", count: surveyCount };

/** One of `ZEmbeddedData`'s complaints, addressed to the control that carries the column. */
export interface TFieldDraftIssue {
  message: string;
  path: [string];
}

/**
 * What `ZEmbeddedData` says about a prospective row, as issues a draft form can raise.
 *
 * **This is how a form asks the schema instead of restating it.** The same schema `assertValidRow`
 * runs in the service, over the same prospective row, so the inline message and the one a refused
 * write would have returned are the same sentence — the key charset, the reserved-name list, a
 * default that has to agree with `dataType`, locking only an ingested field, and a calculated field
 * being text or number are each defined exactly once, there.
 *
 * Shared by the two forms that author a row — the workspace library dialog and the survey editor's
 * Embedded Data card — which differ in *which* columns they collect, not in what a valid row is.
 *
 * Issue paths are forwarded as they arrive when the draft has a control for that column. The
 * fallback covers the columns a draft supplies itself, which is unreachable unless its candidate
 * builder is wrong — and putting the schema's own sentence on the name beats a form that refuses to
 * submit with nothing on screen.
 */
export const describeRowIssues = (
  candidate: unknown,
  draftColumns: ReadonlySet<string>,
  storedKey: string | null = null
): TFieldDraftIssue[] =>
  // `storedKey`: editing a field keeps its key even if that name has since become reserved, as the
  // service does (`getEmbeddedDataRowIssues`).
  getEmbeddedDataRowIssues(candidate, storedKey).map((issue) => {
    const [column] = issue.path;
    return {
      message: issue.message,
      path: [typeof column === "string" && draftColumns.has(column) ? column : "name"],
    };
  });
