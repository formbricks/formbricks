import { type TWorkflowCreateInviteActionNode, WORKFLOW_INVITE_PREFILL_KEY } from "./create-invite";

/**
 * The Enable checks of a Create invite step that need its survey and the organization's licence (spec
 * 5.3, "What stops enabling"). One pure function, so Enable and Test (server) and the step's panel
 * (browser) refuse the same things with the same codes; the panel shows each code's text on its field.
 * The step's own run checks everything again through the invites API's create operation.
 */

/** What Enable needs to know about a Create invite step's survey, loaded by the adapter. */
export interface TWorkflowInviteSurveyFacts {
  surveyId: string;
  /** In this order: missing from the workspace, not a link survey, archived, not visible to the whole workspace. */
  status: "ok" | "not_found" | "not_link" | "archived" | "restricted";
  /**
   * The survey's Embedded Data fields by name. `settable` is false for a field an invite can't set: locked,
   * reserved, computed by the survey's logic, or stored under a question's id.
   */
  fields: { name: string; settable: boolean }[];
  /** The ids of the survey's questions, which a "Prefill answer" may name. */
  questionIds: string[];
  /**
   * The survey's Links (distributions of type `link`) and their status, or null while they aren't known
   * (the step's panel before they load). Only a Link takes invites (ADR 0116).
   */
  links: { id: string; status: "draft" | "active" | "paused" | "archived" }[] | null;
}

export const WORKFLOW_CREATE_INVITE_PROBLEM_CODES = [
  "create_invite_survey_missing",
  "create_invite_survey_not_link",
  "create_invite_survey_archived",
  "create_invite_survey_restricted",
  "create_invite_distribution_missing",
  "create_invite_distribution_unknown",
  "create_invite_distribution_archived",
  "create_invite_field_unknown",
  "create_invite_field_locked",
  "create_invite_prefill_question_unknown",
  "create_invite_link_parameter_is_field",
  "create_invite_expiry_passed",
  "create_invite_contacts_not_entitled",
] as const;
export type TWorkflowCreateInviteProblemCode = (typeof WORKFLOW_CREATE_INVITE_PROBLEM_CODES)[number];

export interface TWorkflowCreateInviteProblem {
  code: TWorkflowCreateInviteProblemCode;
  /** The setting, as a path inside the step's `config` (`embeddedData.2.field`). */
  configPath: string;
  /** What is wrong and what to do, in English, for API and MCP callers. */
  message: string;
  /** The Embedded Data field or question the problem names, for the panel's text. */
  name?: string;
}

const MESSAGES: Record<TWorkflowCreateInviteProblemCode, (name: string) => string> = {
  create_invite_survey_missing: () =>
    "The step has no survey, or its survey no longer exists in this workspace. Pick a link survey.",
  create_invite_survey_not_link: () =>
    "The survey is not a link survey, and only a link survey takes invites. Pick a link survey.",
  create_invite_survey_archived: () =>
    "The survey is archived, and an archived survey takes no new invites. Restore the survey, or pick another one.",
  create_invite_survey_restricted: () =>
    "The survey is restricted. Make it visible to its workspace, or pick another survey.",
  create_invite_distribution_missing: () =>
    "The step has no Link. Pick the survey's Link the invites belong to.",
  create_invite_distribution_unknown: () =>
    "The Link is not one of this survey's Links, or no longer exists. Pick another Link.",
  create_invite_distribution_archived: () =>
    "The Link is archived, and an archived Link takes no new invites. Unarchive it, or pick another Link.",
  create_invite_field_unknown: (name) =>
    `"${name}" is not an Embedded Data field of this survey. Remove its value, or add the field to the survey.`,
  create_invite_field_locked: (name) =>
    `The Embedded Data field "${name}" is locked or calculated on the survey, so an invite can't set it. Remove its value.`,
  create_invite_prefill_question_unknown: (name) =>
    `Question ${name} is not in the survey. Pick another question, or remove the link parameter.`,
  create_invite_link_parameter_is_field: (name) =>
    `"${name}" is an Embedded Data field of this survey. Set it under Embedded Data, where its value stays private.`,
  create_invite_expiry_passed: () => "The expiry date has passed. Pick a later one.",
  create_invite_contacts_not_entitled: () =>
    "This step ties its invite to a contact, and your plan doesn't include Contacts. Remove the contact.",
};

const problem = (
  code: TWorkflowCreateInviteProblemCode,
  configPath: string,
  name?: string
): TWorkflowCreateInviteProblem => ({
  code,
  configPath,
  message: MESSAGES[code](name ?? ""),
  ...(name === undefined ? {} : { name }),
});

const SURVEY_STATUS_CODES: Record<
  Exclude<TWorkflowInviteSurveyFacts["status"], "ok">,
  TWorkflowCreateInviteProblemCode
> = {
  not_found: "create_invite_survey_missing",
  not_link: "create_invite_survey_not_link",
  archived: "create_invite_survey_archived",
  restricted: "create_invite_survey_restricted",
};

/**
 * Everything Enable refuses on a Create invite step that needs its survey (`survey`, null when the step
 * has none or it is not in the workspace) or the licence. A draft, paused or completed survey passes, as
 * in the invites API. Fields and questions are only checked against a survey that takes invites.
 */
export const checkCreateInviteStepSurvey = (
  node: TWorkflowCreateInviteActionNode,
  survey: TWorkflowInviteSurveyFacts | null,
  { isContactsEnabled, now }: { isContactsEnabled: boolean; now: Date }
): TWorkflowCreateInviteProblem[] => {
  const { config } = node;
  const problems: TWorkflowCreateInviteProblem[] = [];

  if (config.contact && !isContactsEnabled) {
    problems.push(problem("create_invite_contacts_not_entitled", "contact"));
  }
  if (config.expiry.type === "onDate" && new Date(config.expiry.date).getTime() <= now.getTime()) {
    problems.push(problem("create_invite_expiry_passed", "expiry.date"));
  }

  const status = survey?.status ?? "not_found";
  if (!survey || status !== "ok") {
    problems.unshift(problem(SURVEY_STATUS_CODES[status === "ok" ? "not_found" : status], "surveyId"));
    return problems;
  }

  // The invite matches a field case-insensitively, as the invites API does.
  const fields = new Map(survey.fields.map((field) => [field.name.toLowerCase(), field]));
  return [
    ...checkLink(config, survey),
    ...problems,
    ...checkEmbeddedData(config, fields),
    ...checkLinkParameters(config, survey, fields),
  ];
};

/**
 * A step needs one of its survey's Links that isn't archived, as the invites API does. A run of a step
 * saved before distributions has none and uses the Survey link; only Enable asks for one.
 */
const checkLink = (
  config: TWorkflowCreateInviteActionNode["config"],
  survey: TWorkflowInviteSurveyFacts
): TWorkflowCreateInviteProblem[] => {
  if (config.distributionId === "") return [problem("create_invite_distribution_missing", "distributionId")];
  if (!survey.links) return [];
  const link = survey.links.find(({ id }) => id === config.distributionId);
  if (!link) return [problem("create_invite_distribution_unknown", "distributionId")];
  return link.status === "archived" ? [problem("create_invite_distribution_archived", "distributionId")] : [];
};

type TFieldsByName = ReadonlyMap<string, TWorkflowInviteSurveyFacts["fields"][number]>;

/** Each Embedded Data row names a field the survey declares and an invite can set. */
const checkEmbeddedData = (
  config: TWorkflowCreateInviteActionNode["config"],
  fields: TFieldsByName
): TWorkflowCreateInviteProblem[] =>
  config.embeddedData.flatMap((row, index) => {
    const field = fields.get(row.field.toLowerCase());
    const path = `embeddedData.${index.toString()}.field`;
    if (!field) return [problem("create_invite_field_unknown", path, row.field)];
    return field.settable ? [] : [problem("create_invite_field_locked", path, row.field)];
  });

/**
 * A prefill names a question the survey has; another key isn't a field's name, which would let whoever
 * holds the link set that field's value.
 */
const checkLinkParameters = (
  config: TWorkflowCreateInviteActionNode["config"],
  survey: TWorkflowInviteSurveyFacts,
  fields: TFieldsByName
): TWorkflowCreateInviteProblem[] => {
  const questionIds = new Set(survey.questionIds);
  return config.linkParameters.flatMap((parameter, index) => {
    if (parameter.key === WORKFLOW_INVITE_PREFILL_KEY) {
      return questionIds.has(parameter.questionId)
        ? []
        : [
            problem(
              "create_invite_prefill_question_unknown",
              `linkParameters.${index.toString()}.questionId`,
              parameter.questionId
            ),
          ];
    }
    return fields.has(parameter.key.toLowerCase())
      ? [
          problem(
            "create_invite_link_parameter_is_field",
            `linkParameters.${index.toString()}.key`,
            parameter.key
          ),
        ]
      : [];
  });
};
