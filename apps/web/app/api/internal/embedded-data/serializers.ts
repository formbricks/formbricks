import type {
  TBulkCreateRow,
  TEmbeddedDataUsage,
  TSharedEmbeddedData,
  TSharedEmbeddedDataListItem,
  TSharedEmbeddedDataWithUsage,
} from "@/modules/embedded-data/types";

/**
 * A library field as the API answers with it: the definition, with ISO timestamps. The workspace is the
 * one the caller asked about, and `surveyId` is always null for a library field, so neither is repeated.
 */
export type TEmbeddedDataResource = Omit<
  TSharedEmbeddedData,
  "createdAt" | "updatedAt" | "workspaceId" | "surveyId"
> & {
  createdAt: string;
  updatedAt: string;
};

/** A library row as the settings page lists it: the definition plus how many surveys link it. */
export type TEmbeddedDataListItemResource = TEmbeddedDataResource & { surveyCount: number };

/** The surveys linking a field: the caller's visible ones named, the Restricted rest only counted. */
export type TEmbeddedDataUsageResource = TEmbeddedDataUsage;

/**
 * Why a write was refused with a 409, in the problem's `details`: a key another field already holds
 * (`existingId` is that field, set only by promote), or surveys that depend on the field as it is. Promoting
 * by storage key, which only MCP does, also answers `already_shared` for a field already in the library.
 */
export type TEmbeddedDataConflictDetails =
  | { reason: "key_conflict"; existingId: string | null }
  | { reason: "in_use"; usage: TEmbeddedDataUsage };

export const serializeEmbeddedData = (field: TSharedEmbeddedData): TEmbeddedDataResource => ({
  id: field.id,
  key: field.key,
  name: field.name,
  description: field.description,
  source: field.source,
  dataType: field.dataType,
  defaultValue: field.defaultValue,
  locked: field.locked,
  createdAt: field.createdAt.toISOString(),
  updatedAt: field.updatedAt.toISOString(),
});

export const serializeEmbeddedDataListItem = (
  field: TSharedEmbeddedDataListItem
): TEmbeddedDataListItemResource => ({ ...serializeEmbeddedData(field), surveyCount: field.surveyCount });

/** A library row with its usage in the same read: at most the first few visible surveys are named. */
export type TEmbeddedDataWithUsageResource = TEmbeddedDataListItemResource & TEmbeddedDataUsageResource;

export const serializeEmbeddedDataWithUsage = (
  field: TSharedEmbeddedDataWithUsage
): TEmbeddedDataWithUsageResource => ({
  ...serializeEmbeddedDataListItem(field),
  surveys: field.surveys.map(({ id, name, status }) => ({ id, name, status })),
  hiddenSurveyCount: field.hiddenSurveyCount,
});

/** One requested field of a bulk create. `stored` is there only on a conflict: the definition that stays. */
export type TEmbeddedDataBulkCreateRowResource = {
  index: number;
  key: string;
  id: string;
  status: TBulkCreateRow["status"];
  stored?: TEmbeddedDataResource;
};

export type TEmbeddedDataBulkCreateResource = {
  summary: Record<TBulkCreateRow["status"], number>;
  rows: TEmbeddedDataBulkCreateRowResource[];
};

export const serializeEmbeddedDataBulkCreate = (rows: TBulkCreateRow[]): TEmbeddedDataBulkCreateResource => {
  const countOf = (status: TBulkCreateRow["status"]) => rows.filter((row) => row.status === status).length;
  return {
    summary: {
      created: countOf("created"),
      unchanged: countOf("unchanged"),
      conflict: countOf("conflict"),
    },
    rows: rows.map(({ status, field }, index) => ({
      index,
      key: field.key,
      id: field.id,
      status,
      ...(status === "conflict" ? { stored: serializeEmbeddedData(field) } : {}),
    })),
  };
};
