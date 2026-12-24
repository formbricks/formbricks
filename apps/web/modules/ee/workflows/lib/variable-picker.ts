import type { TFunction } from "i18next";
import type { TEmbeddedDataType } from "@formbricks/types/embedded-data";
import { getSurveyEmbeddedFields } from "@formbricks/types/embedded-data-resolver";
import type { TI18nString } from "@formbricks/types/i18n";
import { isSurveyElementType } from "@formbricks/types/surveys/constants";
import {
  type TSurveyElement,
  TSurveyElementTypeEnum,
  type TSurveyFormFieldsElement,
} from "@formbricks/types/surveys/elements";
import { toFormFieldPath } from "@formbricks/types/surveys/form-fields";
import type { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getTextContent } from "@formbricks/types/surveys/validation";
import {
  type TWorkflowCreateInviteOutput,
  type TWorkflowDefinition,
  type TWorkflowEmailRecipient,
  type TWorkflowSampleVariables,
  type TWorkflowStepNode,
  type TWorkflowStepNodeOfType,
  type TWorkflowStepType,
  type TWorkflowWebhookTriggerNode,
  WORKFLOW_CREATE_INVITE_OUTPUTS,
  WORKFLOW_LIMITS,
  WORKFLOW_RESPONSE_LINK_PATH,
  WORKFLOW_TRIGGERS,
  detectWebhookVariables,
  getWorkflowInviteLinkStepId,
  getWorkflowStepType,
  isResponseCompletedTrigger,
  isVariableEmailRecipient,
  isWorkflowVariablePath,
} from "@formbricks/workflows";
import { getLocalizedValue } from "@/lib/i18n/utils";
import { getFormFieldDisplayCode } from "@/lib/response/form-fields";
import { extractCompleteRecallIds, replaceRecallInfoWithUnderline } from "@/lib/utils/recall";
import {
  getWorkflowSurveyDeclaredKeys,
  getWorkflowSurveyInfoExample,
  listWorkflowSurveyInfo,
} from "@/modules/ee/workflows/lib/response-variables";
import {
  formatStepOutputChipLabel,
  getCreateInviteOutputLabel,
} from "@/modules/ee/workflows/lib/step-output-labels";
import { getVariableDisplayName } from "@/modules/ee/workflows/lib/variable-name";
import { getReservedFieldLabel } from "@/modules/embedded-data/lib/field-display";
import { isRecallExcludedElementType } from "@/modules/survey/components/element-form-input/utils";
import type { TReferenceChip } from "@/modules/survey/editor/lib/reference-chips";
import { getElementsFromBlocks } from "@/modules/survey/lib/client-utils";
import { formatCodedLabel, getElementBadgeText } from "@/modules/survey/lib/element-code-label";
import type { TEditorRecallSource } from "@/modules/ui/components/editor/components/recall-source";
import type { TEditorLinkTargetOption } from "@/modules/ui/components/editor/lib/link-targets";

/**
 * What the Variable picker (ENG-7113) offers in a step field: the Variables a run will have when it
 * reaches that step, grouped by where they come from — Payload, one group per earlier step, Response
 * (ADR 0045). Pure, so the grouping is tested here and the component only draws it.
 */

/** The hint shown beside a Variable: `boolean` reads "true/false", `empty` is a sample's `null`. */
export type TWorkflowVariableTypeHint = "text" | "number" | "boolean" | "list" | "object" | "empty";

export interface TWorkflowVariableOption {
  /** The prefixed path written into the recall token, e.g. `payload.customer.id`. */
  path: string;
  /** What the picker and the chip show, e.g. `customer.id` or a question's headline. */
  label: string;
  /**
   * Step outputs only: what the chip shows, the label and the step's name (`link · Invite the
   * customer`), since the chip has no group heading to say which step it reads.
   */
  chipLabel?: string;
  typeHint: TWorkflowVariableTypeHint;
  /**
   * False for a payload or step-output list: shown so the author sees why it is missing, but it
   * can't be picked until loops exist (ENG-7173).
   */
  isPickable: boolean;
  /**
   * Response Variables only, for the row's icon, as the survey editor's field pickers draw it: the
   * question type, an Embedded Data field's data type, or a built-in (Survey info) field's own icon.
   */
  iconKey?: TSurveyElementTypeEnum | `dataType:${TEmbeddedDataType}` | `reserved:${string}`;
  /**
   * Response Variables only: the picker section, the survey editor's grouping (Questions, Hidden
   * fields, Embedded Data, Survey info).
   */
  section?: TWorkflowResponseSection;
  /** A survey question's code (or id), which a canvas chip shows, as in the survey flow editor. */
  code?: string;
  /**
   * Survey info only: an example value in the form a run reads it, shown under the picker with the
   * highlighted Variable's path.
   */
  example?: string;
}

/** The survey editor's field groups, in its order. */
export const WORKFLOW_RESPONSE_SECTIONS = [
  "questions",
  "hiddenFields",
  "embeddedData",
  "surveyInfo",
] as const;
export type TWorkflowResponseSection = (typeof WORKFLOW_RESPONSE_SECTIONS)[number];

export interface TWorkflowPayloadVariableGroup {
  kind: "payload";
  /** False until the workflow has a Sample payload; the picker then says how to get one. */
  hasSample: boolean;
  /** The sample had more paths than were read (`WEBHOOK_VARIABLE_MAX_PATHS`). */
  truncated: boolean;
  options: TWorkflowVariableOption[];
}

export interface TWorkflowStepVariableGroup {
  kind: "step";
  stepId: string;
  stepType: TWorkflowStepType;
  /** The step's own name, when the author gave it one. */
  stepLabel: string | null;
  options: TWorkflowVariableOption[];
}

export interface TWorkflowResponseVariableGroup {
  kind: "response";
  /** Which of the survey editor's field groups this is (Questions, Hidden fields, …). */
  section: TWorkflowResponseSection;
  options: TWorkflowVariableOption[];
}

/** A Schedule run's own Variables (ADR 0086): the firing's scheduled time and date. */
export interface TWorkflowScheduleVariableGroup {
  kind: "schedule";
  options: TWorkflowVariableOption[];
}

export type TWorkflowVariableGroup =
  | TWorkflowPayloadVariableGroup
  | TWorkflowStepVariableGroup
  | TWorkflowResponseVariableGroup
  | TWorkflowScheduleVariableGroup;

/** `schedule.scheduledAt` and `schedule.date`, with the form a run reads them in as the example. */
const getScheduleOptions = (t: TFunction | undefined): TWorkflowVariableOption[] => [
  {
    path: "schedule.scheduledAt",
    label: t ? t("workspace.workflows.run_scheduled_time") : "scheduledAt",
    typeHint: "text",
    isPickable: true,
    example: "2026-12-07T09:00:00+01:00",
  },
  {
    path: "schedule.date",
    label: t ? t("workspace.workflows.run_scheduled_date") : "date",
    typeHint: "text",
    isPickable: true,
    example: "2026-12-07",
  },
];

/** What a step-type provider may read besides the node, filled in by the editor. */
export interface TWorkflowStepVariableContext {
  /**
   * Example outputs keyed by step id, such as an HTTP request's last test response (ENG-7179), for a
   * step type whose output shape is only known from an example.
   */
  stepSamples: Readonly<Record<string, Record<string, unknown>>>;
  /** For outputs with a translated name (Create invite's); without it they read by their key. */
  t?: TFunction;
}

/** Lists the `steps.<id>.…` Variables a step of one type gives the steps after it. */
export interface TWorkflowStepVariableProvider<T extends TWorkflowStepType> {
  /** The step type's short name in its group heading, e.g. "HTTP" in "HTTP · Get customer tier". */
  getTypeLabel: (t: TFunction) => string;
  getVariables: (
    node: TWorkflowStepNodeOfType<T>,
    context: TWorkflowStepVariableContext
  ) => TWorkflowVariableOption[];
}

export type TWorkflowStepVariableProviders = {
  [T in TWorkflowStepType]: TWorkflowStepVariableProvider<T>;
};

const noVariables = () => [];

/**
 * An HTTP request gives later steps `steps.<id>.status` and `steps.<id>.body…`, and only in "Wait and
 * use it" mode: with "Don't wait" the run moves on before any answer. The status is always there; the
 * body's fields are known from the step's sample, its last Test request response (ENG-7179).
 */
const getHttpRequestVariables: TWorkflowStepVariableProvider<"http_request">["getVariables"] = (
  node,
  { stepSamples }
) => {
  if (node.config.responseMode !== "wait") return [];
  const sample = stepSamples[node.id];
  if (!sample) {
    return [{ path: `steps.${node.id}.status`, label: "status", typeHint: "number", isPickable: true }];
  }
  return getStepOutputOptionsFromSample(node.id, { status: sample.status, body: sample.body });
};

const CREATE_INVITE_TYPE_HINTS: Record<TWorkflowCreateInviteOutput, TWorkflowVariableTypeHint> = {
  surveyInviteLink: "text",
  surveyInviteId: "text",
  contactId: "text",
  contactEmail: "text",
  isContactFound: "boolean",
  isNewInvite: "boolean",
};

/** The outputs about the invite's contact: always empty when the step names no contact. */
const CONTACT_OUTPUTS: ReadonlySet<TWorkflowCreateInviteOutput> = new Set([
  "contactId",
  "contactEmail",
  "isContactFound",
]);

/**
 * A Create survey invite step's outputs as `steps.<id>.<output>` Variables, named Survey invite link,
 * Survey invite ID, Formbricks contact ID, Contact email, Is contact found and Is new invite (by their key
 * without `t`). The contact ones only when the step names a contact: without one they are always
 * empty. The picker, the Send to field (the email is how a Schedule run reaches the contact) and the
 * panel's Variables card list them.
 */
export const getCreateInviteVariables = (
  node: Pick<TWorkflowStepNodeOfType<"create_invite">, "id" | "config">,
  t?: TFunction
): TWorkflowVariableOption[] =>
  WORKFLOW_CREATE_INVITE_OUTPUTS.filter(
    (output) => !CONTACT_OUTPUTS.has(output) || node.config.contact !== null
  ).map((output) => ({
    path: `steps.${node.id}.${output}`,
    label: t ? getCreateInviteOutputLabel(output, t) : output,
    typeHint: CREATE_INVITE_TYPE_HINTS[output],
    isPickable: true,
  }));

/**
 * One provider per step type, so a new step type fails to compile until it says what later steps
 * can read from it. Send email's output (`messageId`, `provider`) and If/else's branch are
 * bookkeeping, not values to insert.
 */
export const WORKFLOW_STEP_VARIABLE_PROVIDERS: TWorkflowStepVariableProviders = {
  send_email: { getTypeLabel: (t) => t("workspace.workflows.send_email"), getVariables: noVariables },
  if_else: { getTypeLabel: (t) => t("workspace.workflows.if_else"), getVariables: noVariables },
  // A step after a Filter only runs when it passed, so its result is nothing to read.
  filter: { getTypeLabel: (t) => t("workspace.workflows.filter"), getVariables: noVariables },
  switch: { getTypeLabel: (t) => t("workspace.workflows.switch"), getVariables: noVariables },
  http_request: {
    getTypeLabel: (t) => t("workspace.workflows.http_request"),
    getVariables: getHttpRequestVariables,
  },
  // "Create survey invite · <step name>": its six outputs (ADR 0080), the contact ones only with a contact.
  create_invite: {
    getTypeLabel: (t) => t("workspace.workflows.create_invite"),
    getVariables: (node, { t }) => getCreateInviteVariables(node, t),
  },
};

export interface TBuildWorkflowVariableGroupsInput {
  definition: TWorkflowDefinition | null;
  /** The step whose field asks for a Variable. */
  nodeId: string;
  /** Variables of the workflow's Sample payload (`GET /api/v3/workflows/{id}/webhook`), if any. */
  sampleVariables: TWorkflowSampleVariables | null;
  /** The survey a Response completed trigger is bound to, when the editor could load it. */
  survey: TSurvey | null;
  /** Defaults to `WORKFLOW_STEP_VARIABLE_PROVIDERS`. */
  stepProviders?: TWorkflowStepVariableProviders;
  stepContext?: TWorkflowStepVariableContext;
  /** For the built-in (Survey info) fields' labels; without it they read by their key. */
  t?: TFunction;
  /** The organization has the contacts licence: Survey info then lists the contact's ID (ADR 0076). */
  isContactsEnabled?: boolean;
}

const SAMPLE_VALUE_TYPE_HINTS = {
  string: "text",
  number: "number",
  boolean: "boolean",
  null: "empty",
} as const satisfies Record<string, TWorkflowVariableTypeHint>;

/**
 * Scalars only, as the trigger panel lists them: an object path is a waypoint, not a value an author
 * puts in a subject or a condition. Lists follow the scalars, unpickable (the sample variables keep
 * them apart, so their document order relative to the scalars is not known).
 */
const getSampleOptions = (
  sampleVariables: TWorkflowSampleVariables,
  toOption: (path: string) => { path: string; label: string }
): TWorkflowVariableOption[] => {
  const options: TWorkflowVariableOption[] = [];
  for (const { path, valueType } of sampleVariables.variables) {
    if (valueType === "object") continue;
    options.push({ ...toOption(path), typeHint: SAMPLE_VALUE_TYPE_HINTS[valueType], isPickable: true });
  }
  for (const { path, reason } of sampleVariables.notSupported) {
    if (reason !== "list") continue;
    options.push({ ...toOption(path), typeHint: "list", isPickable: false });
  }
  return options;
};

const getPayloadOptions = (sampleVariables: TWorkflowSampleVariables): TWorkflowVariableOption[] =>
  getSampleOptions(sampleVariables, (path) => ({ path, label: getVariableDisplayName(path) }));

const PAYLOAD_PREFIX = "payload.";

/**
 * A step's example output as `steps.<stepId>.…` Variables, detected the way a Sample payload is (same
 * path limit, lists flagged), for providers whose output is only known from an example.
 */
export const getStepOutputOptionsFromSample = (
  stepId: string,
  sample: Record<string, unknown>
): TWorkflowVariableOption[] =>
  getSampleOptions(detectWebhookVariables(sample), (payloadPath) => {
    const relative = payloadPath.slice(PAYLOAD_PREFIX.length);
    return { path: `steps.${stepId}.${relative}`, label: relative };
  });

/**
 * The steps that always run before `nodeId`, nearest the trigger first. Branches never join (ADR
 * 0047), so each step has one way in and walking back from it is the whole answer. Bounded by the
 * step limit, so a draft with a cycle still ends.
 */
export const getEarlierWorkflowSteps = (
  definition: TWorkflowDefinition,
  nodeId: string
): TWorkflowStepNode[] => {
  const stepsById = new Map(definition.nodes.map((node) => [node.id, node]));
  const parentById = new Map(definition.edges.map((edge) => [edge.target, edge.source]));
  const earlier: TWorkflowStepNode[] = [];
  const seen = new Set<string>([nodeId]);

  let parentId = parentById.get(nodeId);
  while (parentId !== undefined && !seen.has(parentId) && earlier.length <= WORKFLOW_LIMITS.maxSteps) {
    seen.add(parentId);
    const step = stepsById.get(parentId);
    if (!step) break; // The trigger, or a dangling edge in a draft.
    earlier.push(step);
    parentId = parentById.get(parentId);
  }

  return earlier.reverse();
};

const getStepGroups = (
  definition: TWorkflowDefinition,
  nodeId: string,
  providers: TWorkflowStepVariableProviders,
  context: TWorkflowStepVariableContext,
  t: TFunction | undefined
): TWorkflowStepVariableGroup[] =>
  getEarlierWorkflowSteps(definition, nodeId).flatMap((step) => {
    const stepType = getWorkflowStepType(step);
    const provider = providers[stepType] as TWorkflowStepVariableProvider<TWorkflowStepType>;
    // The step's name as its canvas card shows it: its own, else its type's.
    const stepName = step.label ?? (t ? provider.getTypeLabel(t) : null);
    const options = provider
      .getVariables(step, { ...context, t })
      .map((option) =>
        stepName ? { ...option, chipLabel: formatStepOutputChipLabel(option.label, stepName) } : option
      );
    if (options.length === 0) return [];
    return [{ kind: "step" as const, stepId: step.id, stepType, stepLabel: step.label ?? null, options }];
  });

// The language slot workflow emails author against (the survey's default language).
const DEFAULT_LANGUAGE_CODE = "default";

const ELEMENT_TYPE_HINTS: Partial<Record<TSurveyElementTypeEnum, TWorkflowVariableTypeHint>> = {
  [TSurveyElementTypeEnum.Rating]: "number",
  [TSurveyElementTypeEnum.NPS]: "number",
  [TSurveyElementTypeEnum.CSAT]: "number",
  [TSurveyElementTypeEnum.CES]: "number",
  [TSurveyElementTypeEnum.MultipleChoiceMulti]: "list",
  [TSurveyElementTypeEnum.Ranking]: "list",
};

const EMBEDDED_DATA_TYPE_HINTS: Record<TEmbeddedDataType, TWorkflowVariableTypeHint> = {
  string: "text",
  number: "number",
  boolean: "boolean",
  date: "text",
};

const getElementTypeHint = (element: TSurveyElement): TWorkflowVariableTypeHint => {
  if (element.type === TSurveyElementTypeEnum.OpenText && element.inputType === "number") return "number";
  return ELEMENT_TYPE_HINTS[element.type] ?? "text";
};

const toPlainLabel = (text: TI18nString): string =>
  replaceRecallInfoWithUnderline(getTextContent(getLocalizedValue(text, DEFAULT_LANGUAGE_CODE)));

/** A Form fields question as one Variable per form field, each named by its own code and label. */
const getFormFieldOptions = (element: TSurveyFormFieldsElement): TWorkflowVariableOption[] =>
  element.fields.map((field, index) => ({
    path: `response.${toFormFieldPath(element.id, field.id)}`,
    label: formatCodedLabel(field.code && getFormFieldDisplayCode(element, index), toPlainLabel(field.label)),
    typeHint: field.inputType === "number" ? "number" : "text",
    isPickable: true,
    iconKey: element.type,
    section: "questions",
    code: field.code ? getFormFieldDisplayCode(element, index) : getElementBadgeText(element),
  }));

/**
 * The survey's fields as the survey editor's field pickers list them (toSentenceFieldGroups):
 * Questions ("q1 · text", type icon), Hidden fields (links, URL parameters, the SDK) and Embedded Data
 * (computed by Set value rules) with their data type icon, then Survey info, the built-in values
 * (the response's ID and link, timings, URL, device, …) that a survey's own field doesn't shadow, in
 * their fixed order (ADR 0089). A run reads all of them under `response.<id>` (createInitialRunContext).
 */
const getResponseOptions = (
  survey: TSurvey,
  t?: TFunction,
  isContactsEnabled = false
): TWorkflowVariableOption[] => {
  const questions = getElementsFromBlocks(survey.blocks)
    .filter((element) => !isRecallExcludedElementType(element))
    .flatMap((element): TWorkflowVariableOption[] =>
      element.type === TSurveyElementTypeEnum.FormFields
        ? getFormFieldOptions(element)
        : [
            {
              path: `response.${element.id}`,
              label: formatCodedLabel(
                "code" in element ? element.code : undefined,
                toPlainLabel(element.headline)
              ),
              typeHint: getElementTypeHint(element),
              isPickable: true,
              iconKey: element.type,
              section: "questions",
              code: getElementBadgeText(element),
            },
          ]
    );
  const embedded = getSurveyEmbeddedFields(survey).map(
    ({ field, link }): TWorkflowVariableOption => ({
      path: `response.${link.storageKey}`,
      label: field.name.trim() === "" ? link.storageKey : field.name,
      typeHint: EMBEDDED_DATA_TYPE_HINTS[field.dataType],
      isPickable: true,
      iconKey: `dataType:${field.dataType}`,
      section: field.source === "ingested" ? "hiddenFields" : "embeddedData",
    })
  );
  const declaredKeys = getWorkflowSurveyDeclaredKeys(survey);
  const surveyInfo = listWorkflowSurveyInfo({ declaredKeys, isContactsEnabled }).map(
    (entry): TWorkflowVariableOption => {
      const example = getWorkflowSurveyInfoExample(entry.name);
      return {
        path: `response.${entry.name}`,
        label: t ? getReservedFieldLabel(entry.name, t) : entry.name,
        typeHint: EMBEDDED_DATA_TYPE_HINTS[entry.dataType],
        isPickable: true,
        iconKey: `reserved:${entry.name}`,
        section: "surveyInfo",
        ...(example === undefined ? {} : { example }),
      };
    }
  );
  return [...questions, ...embedded, ...surveyInfo];
};

/** A survey's `response.<id>` Variables by path, with their labels, for anywhere they show as text. */
export const getSurveyVariableLabels = (
  survey: TSurvey | null | undefined,
  t?: TFunction,
  isContactsEnabled = false
): Map<string, string> =>
  new Map(
    survey
      ? getResponseOptions(survey, t, isContactsEnabled).map((option) => [option.path, option.label] as const)
      : []
  );

/**
 * How a survey's `response.<id>` Variables draw as chips in canvas summaries, as the survey flow
 * editor draws them: a question by its code with its type icon, a hidden field outlined, an Embedded
 * Data field green, a built-in (Survey info) field outlined by its name.
 */
export const getSurveyVariableRefs = (
  survey: TSurvey | null | undefined,
  t?: TFunction,
  isContactsEnabled = false
): Map<string, TReferenceChip> =>
  new Map(
    survey
      ? getResponseOptions(survey, t, isContactsEnabled).map((option): [string, TReferenceChip] => {
          switch (option.section) {
            case "questions":
              return [
                option.path,
                {
                  kind: "question",
                  label: option.code ?? option.label,
                  elementType: isSurveyElementType(option.iconKey) ? option.iconKey : undefined,
                },
              ];
            case "hiddenFields":
              return [option.path, { kind: "hiddenField", label: option.label }];
            case "embeddedData":
              return [option.path, { kind: "field", label: option.label }];
            default:
              return [option.path, { kind: "reserved", label: option.label }];
          }
        })
      : []
  );

const isWebhookTrigger = (
  trigger: TWorkflowDefinition["trigger"] | undefined
): trigger is TWorkflowWebhookTriggerNode => trigger?.triggerType === WORKFLOW_TRIGGERS.WEBHOOK;

/**
 * A Webhook or Schedule trigger: its runs have no survey and no response, so a Send email goes to team
 * members or to an address in a Variable, and its body inserts Variables.
 */
export const isTriggerWithoutSurvey = (trigger: TWorkflowDefinition["trigger"] | undefined): boolean =>
  trigger?.triggerType === WORKFLOW_TRIGGERS.WEBHOOK || trigger?.triggerType === WORKFLOW_TRIGGERS.SCHEDULE;

const EMPTY_STEP_CONTEXT: TWorkflowStepVariableContext = { stepSamples: {} };

/**
 * The picker's groups for a field of `nodeId`, in order: Payload (Webhook trigger) or Schedule trigger,
 * one group per earlier step that gives Variables, Response (Response completed trigger).
 */
export const buildWorkflowVariableGroups = ({
  definition,
  nodeId,
  sampleVariables,
  survey,
  stepProviders = WORKFLOW_STEP_VARIABLE_PROVIDERS,
  stepContext = EMPTY_STEP_CONTEXT,
  t,
  isContactsEnabled = false,
}: TBuildWorkflowVariableGroupsInput): TWorkflowVariableGroup[] => {
  const groups: TWorkflowVariableGroup[] = [];

  if (isWebhookTrigger(definition?.trigger)) {
    groups.push({
      kind: "payload",
      hasSample: sampleVariables !== null,
      truncated: sampleVariables?.truncated ?? false,
      options: sampleVariables ? getPayloadOptions(sampleVariables) : [],
    });
  }

  if (definition?.trigger?.triggerType === WORKFLOW_TRIGGERS.SCHEDULE) {
    groups.push({ kind: "schedule", options: getScheduleOptions(t) });
  }

  if (definition) {
    groups.push(...getStepGroups(definition, nodeId, stepProviders, stepContext, t));
  }

  if (isResponseCompletedTrigger(definition?.trigger) && survey) {
    // One group per survey editor field group, in its order; an empty one is left out.
    const options = getResponseOptions(survey, t, isContactsEnabled);
    for (const section of WORKFLOW_RESPONSE_SECTIONS) {
      const sectionOptions = options.filter((option) => option.section === section);
      if (sectionOptions.length > 0) groups.push({ kind: "response", section, options: sectionOptions });
    }
  }

  return groups;
};

/** What a Variable's chip shows: a step output also names its step (`chipLabel`). */
export const getWorkflowVariableChipLabel = (option: TWorkflowVariableOption): string =>
  option.chipLabel ?? option.label;

/** A Variable's chip label from the groups; undefined for a path they don't offer. */
export const getWorkflowVariableLabel = (
  groups: readonly TWorkflowVariableGroup[],
  path: string
): string | undefined => {
  const option = groups.flatMap((group) => group.options).find((candidate) => candidate.path === path);
  return option && getWorkflowVariableChipLabel(option);
};

/**
 * What a fixed email's body may insert (ADR 0082): the link of each earlier Create invite step, and
 * nothing else. The picker says why (`variable_picker_invite_links_only`).
 */
export const getInviteLinkVariableGroups = (
  groups: readonly TWorkflowVariableGroup[]
): TWorkflowVariableGroup[] =>
  groups.flatMap((group) => {
    if (group.kind !== "step" || group.stepType !== "create_invite") return [];
    const options = group.options.filter((option) => getWorkflowInviteLinkStepId(option.path) !== null);
    return options.length > 0 ? [{ ...group, options }] : [];
  });

/**
 * Adds Variable chips to another recall source, keeping its items and picker: a Response completed
 * email keeps the survey recall picker, while a `response.<id>` or `steps.…` token written through
 * the API still shows as a chip instead of being dropped from the text.
 */
export const withWorkflowVariableItems = (
  source: TEditorRecallSource,
  groups: readonly TWorkflowVariableGroup[]
): TEditorRecallSource => ({
  getRecallItems: (text) => [...source.getRecallItems(text), ...getWorkflowVariableRecallItems(text, groups)],
  getRecallItemLabel: (id) => source.getRecallItemLabel(id) ?? getWorkflowVariableLabel(groups, id),
  renderPicker: source.renderPicker,
  // Workflows only: a run fills in nothing for a missing value, so no fallback is required.
  isFallbackOptional: true,
});

/**
 * The trigger's own Variables, no step's output (ADR 0082): what the link parameters of a Create invite
 * step take when its link goes into a fixed email. Every group but a step's is the trigger's.
 */
export const getTriggerOwnVariableGroups = (
  groups: readonly TWorkflowVariableGroup[]
): TWorkflowVariableGroup[] => groups.filter((group) => group.kind !== "step");

/** A step group's heading, e.g. "Create invite · Invite the customer", or the type alone without a name. */
export const getWorkflowStepGroupLabel = (
  group: Pick<TWorkflowStepVariableGroup, "stepType" | "stepLabel">,
  t: TFunction
): string => {
  const typeLabel = WORKFLOW_STEP_VARIABLE_PROVIDERS[group.stepType].getTypeLabel(t);
  return group.stepLabel ? `${typeLabel} · ${group.stepLabel}` : typeLabel;
};

/** A Variable as the @ picker writes it into a text (ADR 0045): `#recall:<path>/fallback:#`. */
export const toWorkflowVariableToken = (path: string): string => `#recall:${path}/fallback:#`;

/** A "Links to" target of a Send email body, with what the @ picker shows it by (its group's kind, its icon). */
export type TWorkflowEmailLinkTarget = TEditorLinkTargetOption & {
  groupKind: TWorkflowVariableGroup["kind"];
  iconKey?: NonNullable<TWorkflowVariableOption["iconKey"]>;
};

/**
 * The targets the email body's link button offers besides a web address (ADR 0082): each earlier
 * Create invite step's link, listed as the @ picker lists it (the step as the heading, the link's own label),
 * and named "<link label> · <step name>" once picked. The target is the bare Variable.
 */
export const getWorkflowInviteLinkTargets = (
  groups: readonly TWorkflowVariableGroup[],
  t: TFunction,
  { withResponseLink = false }: Readonly<{ withResponseLink?: boolean }> = {}
): TWorkflowEmailLinkTarget[] => {
  // As the @ picker lists them: under the step's heading, each with the Variable's own label and icon.
  const inviteLinks = getInviteLinkVariableGroups(groups).flatMap((group) => {
    if (group.kind !== "step") return [];
    // eslint-disable-next-line typescript/prefer-nullish-coalescing -- an empty step label falls back to the group label
    const stepName = group.stepLabel || getWorkflowStepGroupLabel(group, t);
    return group.options.map((option) => ({
      url: toWorkflowVariableToken(option.path),
      label: option.label,
      group: getWorkflowStepGroupLabel(group, t),
      selectedLabel: `${option.label} · ${stepName}`,
      groupKind: group.kind,
      iconKey: option.iconKey,
    }));
  });
  if (!withResponseLink) return inviteLinks;
  // The response's link in the app, which the server builds (ADR 0089): offered where the run has one.
  const responseLink = groups
    .flatMap((group) => (group.kind === "response" ? group.options : []))
    .find((option) => option.path === WORKFLOW_RESPONSE_LINK_PATH);
  return responseLink
    ? [
        ...inviteLinks,
        {
          url: toWorkflowVariableToken(responseLink.path),
          label: responseLink.label,
          groupKind: "response" as const,
          iconKey: responseLink.iconKey,
        },
      ]
    : inviteLinks;
};

/**
 * Which `@` picker a Send email body gets:
 * - `inviteLinks` when a Variable chooses the recipient: the caller then picks who gets the email, so
 *   its content must be fixed, and its body inserts Create invite links and nothing else (ENG-7169,
 *   ADR 0082, checked on Enable);
 * - `none` before there is a trigger.
 * - `survey` for a Response completed trigger: the recall picker it has always had (answers,
 *   Embedded Data, auto-captured fields), with the earlier steps' outputs added as groups.
 * - `variables` for a Webhook or Schedule trigger: the Variable picker.
 */
export const getSendEmailBodyRecall = (
  trigger: TWorkflowDefinition["trigger"] | undefined,
  to: TWorkflowEmailRecipient
): "none" | "inviteLinks" | "survey" | "variables" => {
  if (isVariableEmailRecipient(to)) return "inviteLinks";
  if (isResponseCompletedTrigger(trigger)) return "survey";
  if (isTriggerWithoutSurvey(trigger)) return "variables";
  return "none";
};

export type TWorkflowVariableListOption = TWorkflowVariableOption & {
  /** Position in the keyboard order across all groups; null for a row that can't be picked. */
  index: number | null;
};

type TWithListOptions<TGroup> = TGroup extends TWorkflowVariableGroup
  ? Omit<TGroup, "options"> & { options: TWorkflowVariableListOption[] }
  : never;

export type TWorkflowVariableListGroup = TWithListOptions<TWorkflowVariableGroup>;

export interface TWorkflowVariableList {
  groups: TWorkflowVariableListGroup[];
  pickableCount: number;
}

/**
 * The groups as the picker draws them for a search: rows whose label or path contains the query
 * (case-insensitive), groups left empty dropped, and pickable rows numbered continuously across
 * groups, since arrow keys walk the whole list by that number.
 */
export const filterWorkflowVariableGroups = (
  groups: readonly TWorkflowVariableGroup[],
  search: string
): TWorkflowVariableList => {
  const query = search.trim().toLowerCase();
  const matches = (option: TWorkflowVariableOption) =>
    query === "" || option.label.toLowerCase().includes(query) || option.path.toLowerCase().includes(query);

  let pickableCount = 0;
  const listed: TWorkflowVariableListGroup[] = [];
  for (const group of groups) {
    const options = group.options.filter(matches).map((option) => ({
      ...option,
      index: option.isPickable ? pickableCount++ : null,
    }));
    if (options.length > 0) listed.push({ ...group, options });
  }
  return { groups: listed, pickableCount };
};

/**
 * The row the line under the picker describes: the one the author points at or moved to with the
 * arrow keys while it is still listed, else the first row that can be picked.
 */
export const getHighlightedWorkflowVariable = (
  list: TWorkflowVariableList,
  activePath: string | null
): TWorkflowVariableListOption | null => {
  const options = list.groups.flatMap((group) => group.options);
  return (
    options.find((option) => option.path === activePath) ??
    options.find((option) => option.isPickable) ??
    null
  );
};

/**
 * The recall items for the Variable tokens complete in a text, so the editor shows them as chips.
 * A path the picker no longer offers (the sample changed, a step went away) still gets a chip named
 * after its path: the token stays in the text, and an editor that can't label a token drops it.
 * Bare-id tokens are survey answers, left to survey recall.
 */
export const getWorkflowVariableRecallItems = (
  text: string,
  groups: readonly TWorkflowVariableGroup[]
): TSurveyRecallItem[] => {
  if (!text.includes("#recall:")) return [];
  const labels = new Map(
    groups.flatMap((group) =>
      group.options.map((option) => [option.path, getWorkflowVariableChipLabel(option)] as const)
    )
  );
  return extractCompleteRecallIds(text)
    .filter((id) => isWorkflowVariablePath(id))
    .map((path) => ({
      id: path,
      label: labels.get(path) ?? getVariableDisplayName(path),
      type: "variable" as const,
    }));
};
