import { formatDateTimeForDisplay } from "@/lib/utils/datetime";

// A short month keeps date and time inside the column; the tooltip carries the long form.
const COMPACT_DATE_TIME: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

const LONG_DATE_TIME: Intl.DateTimeFormatOptions = { ...COMPACT_DATE_TIME, month: "long" };

/**
 * The Date column's text for when a response was created, and the long form for its tooltip, in
 * `timeZone`. Never the runtime's default zone: the server's and the browser's differ, and so would
 * the text (ENG-7069).
 */
export const formatResponseDateCell = (
  createdAt: Date | string,
  locale: string,
  timeZone: string
): { text: string; title: string } => {
  const date = new Date(createdAt);
  return {
    text: formatDateTimeForDisplay(date, locale, { ...COMPACT_DATE_TIME, timeZone }),
    title: formatDateTimeForDisplay(date, locale, { ...LONG_DATE_TIME, timeZone }),
  };
};
