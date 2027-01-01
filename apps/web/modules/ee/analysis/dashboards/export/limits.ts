/** What one download may take from the server and from its reader's query budget (ENG-8568). */

/** The most responses of one Response table a download holds. */
export const MAX_EXPORTED_RESPONSES = 5000;

/**
 * The most cells of one file, which is built in memory: about 0.4 kB a cell, as measured for the survey
 * export (`EXCEL_EXPORT_MAX_CELLS`). Room for six full Response tables of 15 columns.
 */
export const MAX_EXPORTED_CELLS = 500_000;

/** Files a server process builds at once, and per person. Two full ones take about 0.4 GB. */
export const MAX_CONCURRENT_EXPORTS = 2;
export const MAX_CONCURRENT_EXPORTS_PER_PERSON = 1;

/** Charts read at once: fewer than a dashboard page load asks for, so a download never crowds one out. */
export const CHART_CONCURRENCY = 4;

/** How long one chart waits in all for its reader's query slots and budget; the budget refills every minute. */
export const MAX_BUSY_WAIT_SECONDS = 60;

/** After this no further chart is read, and the file says which ones are missing. */
export const EXPORT_TIME_LIMIT_MS = 5 * 60 * 1000;
