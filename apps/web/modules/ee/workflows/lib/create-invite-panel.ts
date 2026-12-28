import type { TFunction } from "i18next";
import type { TSurveyVisibility } from "@formbricks/types/surveys/types";
import {
  type TWorkflowCreateInviteActionConfig,
  type TWorkflowCreateInviteActionNode,
  type TWorkflowCreateInviteProblem,
  type TWorkflowDefinition,
  type TWorkflowInviteLinkParameter,
  type TWorkflowInviteSurveyFacts,
  WORKFLOW_CREATE_INVITE_LIMITS,
  WORKFLOW_INVITE_LINK_PARAMETER_KEYS,
  WORKFLOW_INVITE_PREFILL_KEY,
  checkCreateInviteStepSurvey,
} from "@formbricks/workflows";
import { DATE_DISPLAY_OPTIONS, formatDateTimeForDisplay } from "@/lib/utils/datetime";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import type { TRunDetailCreateInviteRow } from "./run-detail-rows";

/**
 * The Create invite panel's logic (spec 5.3), kept out of the component: the survey as the step's checks
 * read it, the problems Enable would refuse by setting, the Embedded Data rows, the link parameter keys
 * still free, and an invite's expiry as run detail shows it.
 */

/** What the panel reads of `GET /api/v3/surveys/{id}`. */
export interface TV3InviteSurvey {
  id: string;
  type: string;
  archivedAt: string | null;
  /** "restricted" when only some members may see it; the check refuses it while visibility is enforced. */
  visibility: TSurveyVisibility | null;
  embeddedFields: { name: string; storageKey: string; source: string; locked: boolean }[];
  /** The survey's question ids, in order. */
  questionIds: string[];
}

/** A Link the step's invite may belong to, as the Link picker lists it. */
export interface TInviteLinkOption {
  id: string;
  name: string;
  status: NonNullable<TWorkflowInviteSurveyFacts["links"]>[number]["status"];
  isSurveyLink: boolean;
}

const LINK_STATUSES = new Set<unknown>(["draft", "active", "paused", "archived"]);

/**
 * The Links of a page of `GET /api/v3/surveys/{id}/distributions`. Read item by item, so a field the
 * panel doesn't use can change without breaking the picker; an item without the four it does use is left out.
 */
export const toInviteLinkOptions = (data: unknown): TInviteLinkOption[] =>
  (Array.isArray(data) ? data : []).flatMap((item: unknown): TInviteLinkOption[] => {
    const value = item as Record<string, unknown> | null;
    if (
      value?.type !== "link" ||
      typeof value.id !== "string" ||
      typeof value.name !== "string" ||
      !LINK_STATUSES.has(value.status)
    ) {
      return [];
    }
    return [
      {
        id: value.id,
        name: value.name,
        status: value.status as TInviteLinkOption["status"],
        isSurveyLink: value.isSurveyLink === true,
      },
    ];
  });

/**
 * The survey's facts for `checkCreateInviteStepSurvey`, as the browser can know them. `links` is null
 * until the survey's Links load, which only lets the check ask for a missing one. A field an invite
 * can set is an ingested, unlocked field that no question owns; Enable checks it again on the server with
 * the invites module's own rule.
 */
export const toInviteSurveyFacts = (
  survey: TV3InviteSurvey,
  isRestricted: boolean,
  links: TInviteLinkOption[] | null = null
): TWorkflowInviteSurveyFacts => {
  const questionIds = new Set(survey.questionIds);
  let status: TWorkflowInviteSurveyFacts["status"] = "ok";
  if (survey.type !== "link") status = "not_link";
  else if (survey.archivedAt) status = "archived";
  else if (isRestricted) status = "restricted";
  return {
    surveyId: survey.id,
    status,
    fields: survey.embeddedFields.map((field) => ({
      name: field.name,
      settable: field.source === "ingested" && !field.locked && !questionIds.has(field.storageKey),
    })),
    questionIds: survey.questionIds,
    links: links?.map((link) => ({ id: link.id, status: link.status })) ?? null,
  };
};

/** Enable's problems for this step, by the setting each sits on (`embeddedData.2.field`). */
export const getCreateInviteProblemsBySetting = (
  node: TWorkflowCreateInviteActionNode,
  survey: TWorkflowInviteSurveyFacts | null,
  options: { isContactsEnabled: boolean; now: Date }
): Map<string, TWorkflowCreateInviteProblem> =>
  new Map(checkCreateInviteStepSurvey(node, survey, options).map((problem) => [problem.configPath, problem]));

export interface TCreateInviteEmbeddedRow {
  field: string;
  value: string;
  /** Index in `config.embeddedData`, or null while the field has no value. */
  index: number | null;
}

/**
 * The Embedded Data card's rows: one per field an invite can set, then every stored row whose field the
 * survey no longer takes (removed or locked), so its error shows and the author can clear it.
 */
export const getCreateInviteEmbeddedRows = (
  config: TWorkflowCreateInviteActionConfig,
  survey: TWorkflowInviteSurveyFacts
): { rows: TCreateInviteEmbeddedRow[]; hiddenCount: number } => {
  const stored = new Map(
    config.embeddedData.map((row, index) => [row.field.toLowerCase(), { ...row, index }])
  );
  const settable = survey.fields.filter((field) => field.settable);
  const rows: TCreateInviteEmbeddedRow[] = settable.map((field) => {
    const row = stored.get(field.name.toLowerCase());
    return { field: field.name, value: row?.value ?? "", index: row?.index ?? null };
  });
  const listed = new Set(settable.map((field) => field.name.toLowerCase()));
  for (const row of stored.values()) {
    if (!listed.has(row.field.toLowerCase()))
      rows.push({ field: row.field, value: row.value, index: row.index });
  }
  return { rows, hiddenCount: survey.fields.length - settable.length };
};

/** The step's Embedded Data with one field's value set; an empty value removes its row. */
export const setCreateInviteEmbeddedValue = (
  rows: TWorkflowCreateInviteActionConfig["embeddedData"],
  field: string,
  value: string
): TWorkflowCreateInviteActionConfig["embeddedData"] => {
  const others = rows.filter((row) => row.field.toLowerCase() !== field.toLowerCase());
  if (value === "") return others;
  const index = rows.findIndex((row) => row.field.toLowerCase() === field.toLowerCase());
  if (index === -1) return [...rows, { field, value }];
  return rows.map((row, i) => (i === index ? { field: row.field, value } : row));
};

/** The keys row `index` may switch to: its own, any key no other row uses, and "Prefill answer" (once per question). */
export const getAvailableLinkParameterKeys = (
  parameters: readonly TWorkflowInviteLinkParameter[],
  index: number
): string[] => {
  const used = new Set(parameters.filter((_, i) => i !== index).map((parameter) => parameter.key));
  return [
    ...WORKFLOW_INVITE_LINK_PARAMETER_KEYS.filter((key) => !used.has(key)),
    WORKFLOW_INVITE_PREFILL_KEY,
  ];
};

/** A new link parameter row: the first key no row uses, else a prefill of a question not yet prefilled. */
export const createLinkParameterRow = (
  parameters: readonly TWorkflowInviteLinkParameter[],
  questionIds: readonly string[]
): TWorkflowInviteLinkParameter | null => {
  const [key] = getAvailableLinkParameterKeys(parameters, -1);
  if (key !== WORKFLOW_INVITE_PREFILL_KEY)
    return { key: key as TWorkflowInviteLinkParameter["key"], value: "" } as TWorkflowInviteLinkParameter;
  const prefilled = new Set(
    parameters.flatMap((parameter) =>
      parameter.key === WORKFLOW_INVITE_PREFILL_KEY ? [parameter.questionId] : []
    )
  );
  const questionId = questionIds.find((id) => !prefilled.has(id));
  return questionId ? { key: WORKFLOW_INVITE_PREFILL_KEY, questionId, value: "" } : null;
};

/** A row switched to another key; a prefill takes the first question no other row prefills. */
export const changeLinkParameterKey = (
  parameters: readonly TWorkflowInviteLinkParameter[],
  index: number,
  key: string,
  questionIds: readonly string[]
): TWorkflowInviteLinkParameter => {
  const { value } = parameters[index];
  if (key !== WORKFLOW_INVITE_PREFILL_KEY) {
    return { key: key as Exclude<TWorkflowInviteLinkParameter["key"], "prefill">, value };
  }
  const prefilled = new Set(
    parameters.flatMap((parameter, i) =>
      i !== index && parameter.key === WORKFLOW_INVITE_PREFILL_KEY ? [parameter.questionId] : []
    )
  );
  return { key, questionId: questionIds.find((id) => !prefilled.has(id)) ?? questionIds[0] ?? "", value };
};

/**
 * Whether a failed survey read means the survey is gone for this user: deleted, or restricted so v3
 * answers 403, as it does for whatever the caller can't see. Any other failure (the network, a 500)
 * leaves the survey unknown, which is never shown as a problem.
 */
export const isInviteSurveyGone = (error: unknown): boolean =>
  error instanceof V3ApiError && (error.status === 403 || error.status === 404);

/** A typed number of days as the step stores it: whole, 1 to 3,650; null when nothing usable was typed. */
export const toExpiryDays = (typed: string): number | null => {
  const days = Math.round(Number(typed));
  if (typed.trim() === "" || !Number.isFinite(days)) return null;
  return Math.min(
    WORKFLOW_CREATE_INVITE_LIMITS.maxExpiryDays,
    Math.max(WORKFLOW_CREATE_INVITE_LIMITS.minExpiryDays, days)
  );
};

/**
 * An invite's expiry as run detail shows it: on the clock of the zone the panel picks it in (the
 * organization's display time zone), with that zone named, never the browser's.
 */
export const formatInviteExpiresAt = (expiresAt: string, locale: string, timeZone: string): string =>
  `${formatDateTimeForDisplay(new Date(expiresAt), locale, {
    ...DATE_DISPLAY_OPTIONS,
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  })} (${timeZone})`;

export const getInviteRunResult = (
  row: TRunDetailCreateInviteRow,
  t: TFunction,
  locale: string,
  timeZone: string
): { created: string | null; expires: string; note: string } | null => {
  // A successful Test run can have no ID, and a reused invite has created=false.
  if (row.inviteId === null && row.created === null) return null;

  const isTestRun = row.badge === "would_create";
  let created: string | null = null;
  if (row.created === true) {
    created = isTestRun
      ? t("workspace.workflows.run_invite_would_create")
      : t("workspace.workflows.run_invite_created_by_run");
  } else if (row.created === false) {
    created = t("workspace.workflows.run_invite_existed");
  }
  return {
    created,
    expires: row.expiresAt
      ? formatInviteExpiresAt(row.expiresAt, locale, timeZone)
      : t("workspace.workflows.create_invite_expires_never"),
    note: isTestRun
      ? t("workspace.workflows.run_invite_test_run_note")
      : t("workspace.workflows.run_invite_link_note"),
  };
};

/**
 * The canvas's Valid badge for Create invite steps: a step whose survey checks fail (a field removed or
 * locked, a link parameter named like a field, an archived survey) is a problem at the step, the same
 * one Enable refuses. A survey that is gone ({@link isInviteSurveyGone}) has `null` facts, which the
 * check reports as missing. A step whose survey hasn't loaded is left out: unknown is never shown as a
 * problem. Each problem opens the step, where the panel names the setting.
 */
export const getCreateInviteSurveyValidationProblems = (
  definition: TWorkflowDefinition | null,
  factsBySurveyId: ReadonlyMap<string, TWorkflowInviteSurveyFacts | null>,
  options: { isContactsEnabled: boolean; now: Date }
): { code: "step_needs_setup"; field: string }[] =>
  (definition?.nodes ?? []).flatMap((node, index) => {
    if (node.type !== "action" || node.actionType !== "create_invite") return [];
    if (!factsBySurveyId.has(node.config.surveyId)) return [];
    const facts = factsBySurveyId.get(node.config.surveyId) ?? null;
    return checkCreateInviteStepSurvey(node, facts, options).length > 0
      ? [{ code: "step_needs_setup" as const, field: `nodes.${index.toString()}.config` }]
      : [];
  });
