import { type InvalidParam, problemResponse } from "./problem-response";

/**
 * ENG-3641: custom CSS that the processor rejected (syntax, size or complexity limits, processing
 * failure). A 422 like any other semantic document failure; `details.errors` carries the processor's
 * located errors (code, scope, appearance, line, column, reason), `invalid_params` the same as fields.
 */
export function problemCustomCssInvalid(
  requestId: string,
  options: { invalid_params: InvalidParam[]; errors: unknown[]; instance?: string }
): Response {
  return problemResponse(422, "Unprocessable Content", "Custom CSS failed validation", requestId, {
    code: "unprocessable_content",
    instance: options.instance,
    invalid_params: options.invalid_params,
    details: { errors: options.errors },
  });
}

/** ENG-3282: `restricted` refused while outbound connections depend on the survey; lists them. */
export function problemVisibilityBlocked(
  requestId: string,
  blockers: ReadonlyArray<Readonly<{ id: string; name: string; type: string }>>,
  instance?: string
): Response {
  return problemResponse(
    409,
    "Conflict",
    "Remove the connections that use this survey before restricting it",
    requestId,
    { code: "visibility_blocked_by_connections", details: { blockers }, instance }
  );
}

/**
 * A survey delete refused while non-archived creatives open or show the survey; lists them so the caller
 * can delete each one (pausing or closing a creative keeps its link).
 */
export function problemSurveyHasLinkedCreatives(
  requestId: string,
  creatives: ReadonlyArray<Readonly<{ id: string; name: string }>>,
  instance?: string
): Response {
  return problemResponse(
    409,
    "Conflict",
    "Delete the creatives that open or show this survey before deleting it",
    requestId,
    {
      code: "survey_has_linked_creatives",
      details: { creatives: creatives.map(({ id, name }) => ({ id, name })) },
      instance,
    }
  );
}

/**
 * A Pop-up delete refused while non-archived feedback buttons or banners open it; lists them, in the
 * shape `problemSurveyHasLinkedCreatives` uses, so the caller can delete each one or point it elsewhere.
 */
export function problemPopupHasLinkedCreatives(
  requestId: string,
  creatives: ReadonlyArray<Readonly<{ id: string; name: string }>>,
  instance?: string
): Response {
  return problemResponse(
    409,
    "Conflict",
    "Delete the creatives that open this Pop-up before deleting it",
    requestId,
    {
      code: "popup_has_linked_creatives",
      details: { creatives: creatives.map(({ id, name }) => ({ id, name })) },
      instance,
    }
  );
}

/**
 * One code, one meaning — this caller cannot make the survey restricted — with the detail each request
 * can act on. A change is told to duplicate the survey; a create (ENG-7508: `restricted` asked by a
 * principal that can own nothing, such as an API key) has no survey to duplicate yet.
 */
const VISIBILITY_CHANGE_NOT_ALLOWED_DETAIL = {
  change: "A survey without an author can't be restricted. Duplicate it to get a restricted copy you own.",
  create:
    'A survey created without an owner can\'t be restricted: only a signed-in user can own a survey. Send visibility "workspace", or create it from the app as a signed-in user.',
} as const;

/** ENG-3282: `restricted` refused because the survey has no owner (Decision log #3). */
export function problemVisibilityChangeNotAllowed(
  requestId: string,
  instance?: string,
  context: "change" | "create" = "change"
): Response {
  return problemResponse(
    422,
    "Unprocessable Content",
    VISIBILITY_CHANGE_NOT_ALLOWED_DETAIL[context],
    requestId,
    { code: "visibility_change_not_allowed", instance }
  );
}

/** ENG-8432: the collaborators list was built on a version someone else has replaced since. */
export function problemSurveyVisibilityChanged(
  requestId: string,
  currentVersion: number,
  instance?: string
): Response {
  return problemResponse(
    409,
    "Conflict",
    "Someone else changed who can see this survey. Read its visibility again, then repeat your change.",
    requestId,
    { code: "survey_visibility_changed", details: { currentVersion }, instance }
  );
}

/** ENG-8432: more collaborators than a survey can have. A team counts as one. */
export function problemSurveyCollaboratorLimitReached(
  requestId: string,
  limit: number,
  instance?: string
): Response {
  return problemResponse(
    422,
    "Unprocessable Content",
    `A survey can have at most ${limit} collaborators. A team counts as one.`,
    requestId,
    { code: "survey_collaborator_limit_reached", details: { limit }, instance }
  );
}

const REFUSED_COLLABORATOR_REASONS = {
  no_workspace_access: "This team or person has no access to the survey's workspace",
  survey_owner: "The survey's owner already has access",
} as const;

/** ENG-8432: the list names teams or people who can't collaborate. Unknown ids read like the rest. */
export function problemSurveyCollaboratorsRefused(
  requestId: string,
  refused: ReadonlyArray<Readonly<{ index: number; reason: keyof typeof REFUSED_COLLABORATOR_REASONS }>>,
  instance?: string
): Response {
  return problemResponse(
    422,
    "Unprocessable Content",
    "Collaborators must be teams or people with access to the survey's workspace, other than its owner",
    requestId,
    {
      code: "survey_collaborators_refused",
      instance,
      ...(refused.length > 0 && {
        invalid_params: refused.map(({ index, reason }) => ({
          name: `collaborators.${index}.id`,
          reason: REFUSED_COLLABORATOR_REASONS[reason],
        })),
      }),
    }
  );
}

/**
 * ENG-3282: a grant was stored but the graph did not acknowledge it in-request. The survey stays
 * restricted until the outbox delivers it; retrying is safe.
 */
export function problemProjectionPending(requestId: string, instance?: string): Response {
  return problemResponse(
    503,
    "Service Unavailable",
    "The change is stored and will take effect shortly; the survey stays restricted until it does",
    requestId,
    { code: "projection_pending", headers: { "Retry-After": "5" }, instance }
  );
}

/**
 * ENG-3282: the workspace already holds `SURVEY_WORKSPACE_LIMIT` surveys. `details` carries the limit
 * and the current count so a client can say how many to archive or delete without a second call.
 */
export function problemWorkspaceSurveyLimit(
  requestId: string,
  limit: number,
  count: number,
  instance?: string
): Response {
  return problemResponse(
    422,
    "Unprocessable Content",
    "This workspace has reached its survey limit",
    requestId,
    {
      code: "workspace_survey_limit_reached",
      details: { count, limit },
      instance,
    }
  );
}

/**
 * ENG-6590: a chart still on a dashboard cannot be deleted — deleting it would break every dashboard that
 * shows it. `details.dashboards` names them, so the caller can take the chart off first. There is no force
 * option.
 */
export function problemChartInUse(
  requestId: string,
  dashboards: { id: string; name: string }[],
  instance?: string
): Response {
  return problemResponse(
    409,
    "Conflict",
    dashboards.length === 1
      ? "This chart is on 1 dashboard, so it was not deleted. Remove it from that dashboard first."
      : `This chart is on ${dashboards.length} dashboards, so it was not deleted. Remove it from them first.`,
    requestId,
    { code: "chart_in_use", instance, details: { dashboards } }
  );
}

/**
 * ENG-7473: a Member attribute that Dashboard Viewer access of a Feedback Dataset matches on cannot be
 * deleted — the dataset's Dashboard Viewers would suddenly match nothing. `details.datasets` names up to
 * 20 of them and `details.datasetCount` says how many there are, so the caller can change their access
 * first. There is no force option.
 */
export function problemMemberAttributeKeyInUse(
  requestId: string,
  datasets: { id: string; name: string }[],
  datasetCount: number,
  instance?: string
): Response {
  return problemResponse(
    409,
    "Conflict",
    `Dashboard Viewer access of ${datasetCount} Feedback Dataset(s) uses this Member attribute, so it was not deleted. Change their Dashboard Viewer access first.`,
    requestId,
    { code: "member_attribute_key_in_use", instance, details: { datasets, datasetCount } }
  );
}
