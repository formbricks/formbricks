/**
 * Excel's cell text limit, shared by every writer of an .xlsx file. Excel rejects a cell holding more
 * than 32,767 characters (SheetJS throws on write, and a hand-written file opens as corrupt), so
 * the text is cut and says so. CSV has no such limit.
 */
export const XLSX_MAX_CELL_LENGTH = 32767;
export const XLSX_TRUNCATION_MARKER = "...[truncated]";

/**
 * Shortens a string that exceeds Excel's cell limit, ending it with a visible marker.
 * The cut never splits a UTF-16 surrogate pair. Non-strings pass through unchanged.
 */
export const truncateForXlsxCell = <T>(value: T): T => {
  if (typeof value !== "string" || value.length <= XLSX_MAX_CELL_LENGTH) {
    return value;
  }
  let end = XLSX_MAX_CELL_LENGTH - XLSX_TRUNCATION_MARKER.length;
  const lastKept = value.charCodeAt(end - 1);
  if (lastKept >= 0xd800 && lastKept <= 0xdbff) {
    // The kept text would end on a lone high surrogate; drop it with its pair.
    end -= 1;
  }
  return `${value.slice(0, end)}${XLSX_TRUNCATION_MARKER}` as T;
};
