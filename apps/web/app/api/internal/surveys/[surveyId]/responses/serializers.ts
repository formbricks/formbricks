/**
 * A survey's responses are served in the response card's shape (`serializeResponseCard`), which is what
 * the Responses page's table and its cards render; only the count and the
 * in-progress check have shapes of their own.
 */

/** How many of the survey's responses match the filter. */
export type TSurveyResponseCountResource = { count: number };

/** Whether at least one of the checked responses is in progress. Never which one, nor until when. */
export type TSurveyResponsesInProgressCheckResource = { hasResponseInProgress: boolean };
