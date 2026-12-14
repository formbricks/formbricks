/**
 * Save-time limits on a workflow definition (spec §10). Saving a definition over any of them is
 * refused (400 through API v3 and MCP); the runner never re-checks them, so a definition stored
 * before a limit existed keeps running.
 *
 * `maxHttpHeaders`, `maxHttpUrlBytes` and `maxHttpBodyTemplateBytes` are for the HTTP request
 * action (ENG-7179), which applies them in its own schema; its run-time caps are
 * `WORKFLOW_HTTP_RUN_LIMITS` below.
 */
export const WORKFLOW_LIMITS = {
  /** Steps (nodes after the trigger) per workflow. The editor's add-step menu disables at this. */
  maxSteps: 25,
  /** Leaf conditions per If/else, nested groups included. */
  /** Per If/else and per Filter: both take a condition group. */
  maxConditionsPerIfElse: 20,
  /** Cases per Switch, its Default branch not counted (ENG-7157). */
  minSwitchCases: 2,
  maxSwitchCases: 10,
  maxHttpHeaders: 30,
  maxHttpUrlBytes: 2 * 1024,
  maxHttpBodyTemplateBytes: 100 * 1024,
} as const;

/**
 * What one HTTP request step call may take when it runs (spec §10, ENG-7168), applied by the sender in
 * `apps/web` (`lib/http-request/`). Kept beside the save-time HTTP limits so every HTTP request cap is
 * in one place.
 */
export const WORKFLOW_HTTP_RUN_LIMITS = {
  /**
   * The one try of "Send test request" in the step's panel. A try inside a run waits
   * `WORKFLOW_HTTP_REQUEST_TIMEOUT_MS` (30 s by default) or what the run has left (ADR 0088), so a slow
   * target can pass in a run and time out in the test.
   */
  testRequestTimeoutMs: 10_000,
  /** Response bytes read; the rest is never downloaded. */
  maxResponseBytes: 1024 * 1024,
  /** Retries after the first attempt, for timeouts, network errors, 429 and 5xx. */
  retries: 3,
  /** Request and response body bytes run detail and samples keep. */
  loggedBodyBytes: 64 * 1024,
} as const;

/**
 * What a Send email step's Preview may take besides the step itself (ENG-7915): the editor's names for the
 * Variables in its subject and body, which only become placeholder text. A body names each Variable once;
 * far above what a person writes, low enough to bound the lookups. Over a limit, the request answers 400.
 */
export const WORKFLOW_EMAIL_PREVIEW_LIMITS = {
  /** Variable names sent with one preview. */
  maxLabels: 500,
  /** Characters of one Variable's name. */
  maxLabelLength: 200,
  /** Characters of one Variable's token id. */
  maxTokenIdLength: 512,
} as const;
