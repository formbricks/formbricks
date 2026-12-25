import type { TFunction } from "i18next";
import { formatDateTimeForDisplay, formatStoredDateValue } from "@/lib/utils/datetime";
import {
  SENTIMENT_DIMENSION_ID,
  getTranslatedDimensionValueLabel,
  getTranslatedFieldLabel,
} from "@/modules/ee/analysis/lib/schema-definition";
import type { TChartDataRow } from "@/modules/ee/analysis/types/analysis";
import { isEmbeddedMemberName } from "../embedded-data-fields";
import type { TResponseTableCellType, TResponseTableColumn } from "./query";

/** What reading a cell takes: the reader's language, and the organization's reporting time zone. */
export type TCellTextContext = { t: TFunction; locale: string; timeZone: string };

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/** The sentiments of a response: its records' distinct ones, which the reader joined. */
export const splitSentiments = (value: string): string[] => value.split(", ");

const getFieldValueText = (field: string, value: string, t: TFunction): string => {
  // Several sentiments of one response are translated one by one; topic names can hold a comma, so they are not.
  const values = field === SENTIMENT_DIMENSION_ID ? splitSentiments(value) : [value];
  return values.map((part) => getTranslatedDimensionValueLabel(field, part, t) ?? part).join(", ");
};

/** One cell of a Response table as people read it; "" for a response without a value. */
export const getResponseTableCellText = (
  { type, field }: { type: TResponseTableCellType; field?: string },
  value: TChartDataRow[string],
  { t, locale, timeZone }: TCellTextContext
): string => {
  if (value === null || value === undefined || value === "") return "";
  if (type === "number" && typeof value === "number") return value.toLocaleString(locale);
  const text = String(value);
  if (type === "time") {
    const time = new Date(text);
    if (Number.isNaN(time.getTime())) return text;
    return formatDateTimeForDisplay(time, locale, { ...DATE_TIME_OPTIONS, timeZone });
  }
  if (type === "date") return formatStoredDateValue(text, locale, timeZone) ?? text;
  return field ? getFieldValueText(field, text, t) : text;
};

/**
 * What heads a column the server described, and the field its cells are read by. The server names an unnamed
 * field in English; an embedded key's name is its own in every language.
 */
export const readResponseTableColumn = (
  { id, label }: { id: string; label: string },
  columns: readonly TResponseTableColumn[],
  t: TFunction
): { header: string; field: string | undefined } => {
  const column = columns.find((candidate) => candidate.id === id);
  const field = column?.type === "field" ? column.field : undefined;
  const isUnnamed = field !== undefined && !column?.label && !isEmbeddedMemberName(field);
  return { header: isUnnamed ? getTranslatedFieldLabel(field, t) : label, field };
};
