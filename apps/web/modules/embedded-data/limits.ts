/**
 * The caps on the shared Embedded Data library. Generous on purpose: far above what a workspace keeps, low
 * enough that the library stays one unpaginated read.
 */

/** Library fields one workspace can hold. Checked on what a write adds; a library already past it still reads. */
export const EMBEDDED_DATA_LIBRARY_MAX_FIELDS = 1000;

/** Fields one bulk create takes. */
export const EMBEDDED_DATA_BULK_CREATE_MAX_FIELDS = 100;

/** Surveys the library list with usage names per field; the rest are only in the field's count. */
export const EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS = 20;
