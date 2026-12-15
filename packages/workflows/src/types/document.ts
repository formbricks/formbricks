import { z } from "zod";
import { ZWorkflowActionNode } from "./actions";
import { ZWorkflowDefinitionUi } from "./common";
import {
  type TWorkflowConditionOperator,
  WORKFLOW_SWITCH_DEFAULT_BRANCH,
  ZWorkflowFilterNode,
  ZWorkflowIfElseNode,
  ZWorkflowSwitchNode,
  flattenWorkflowConditions,
  getConditionOperatorNameSet,
  isConditionStepNode,
} from "./conditions";
import {
  type TWorkflowExecutableCheckContext,
  WORKFLOW_EXECUTABLE_NODE_CHECKS,
  WORKFLOW_TRIGGER_VARIABLE_SOURCES,
} from "./executable-checks";
import { WORKFLOW_LIMITS } from "./limits";
import { MAX_WORKFLOW_NODE_ID_LENGTH } from "./node-ids";
import { validateWorkflowDefinitionSaveRules } from "./save-rules";
import { getWorkflowStepType } from "./steps";
import { toStrictSchema } from "./strict";
import { WORKFLOW_TRIGGERS, ZWorkflowTriggerNode } from "./triggers";
import { WORKFLOW_SCHEDULE_NO_DAYS_MESSAGE } from "./triggers/schedule";

export const WORKFLOW_SCHEMA_VERSION = 1;
export const ZWorkflowSchemaVersion = z
  .number()
  .int()
  .positive()
  .max(WORKFLOW_SCHEMA_VERSION)
  .default(WORKFLOW_SCHEMA_VERSION)
  .describe("Workflow definition schema version understood by this package.");

// Discriminated on `type` so a malformed node is checked against the variant its `type` names and the
// error points inside it (`nodes.0.config.condition`), rather than one "Invalid input" for the whole
// node from trying every variant (ENG-3081).
export const ZWorkflowChildNode = z.discriminatedUnion("type", [
  ZWorkflowActionNode,
  ZWorkflowIfElseNode,
  ZWorkflowFilterNode,
  ZWorkflowSwitchNode,
]);
export type TWorkflowChildNode = z.infer<typeof ZWorkflowChildNode>;

export const ZWorkflowNode = z.discriminatedUnion("type", [ZWorkflowChildNode, ZWorkflowTriggerNode]);
export type TWorkflowNode = z.infer<typeof ZWorkflowNode>;

export const ZWorkflowIfElseBranch = z.enum(["then", "else"]);
export type TWorkflowIfElseBranch = z.infer<typeof ZWorkflowIfElseBranch>;

export const ZWorkflowEdge = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  target: z.string().min(1),
  sourceHandle: z
    .string()
    .min(1)
    .optional()
    .describe(
      "Use then or else for if_else source branches, and a case id or default for switch source branches."
    ),
  targetHandle: z.string().min(1).optional(),
});
export type TWorkflowEdge = z.infer<typeof ZWorkflowEdge>;

export const ZWorkflowDefinitionBase = z
  .object({
    schemaVersion: ZWorkflowSchemaVersion,
    trigger: ZWorkflowTriggerNode.nullable().describe(
      "Null while the draft has no trigger yet; the user adds one from the canvas."
    ),
    nodes: z.array(ZWorkflowChildNode).default([]),
    edges: z.array(ZWorkflowEdge).default([]),
    entryNodeId: z
      .string()
      .min(1)
      .nullable()
      .describe("Workflow entry point. Must reference the workflow trigger node, or be null without one."),
    ui: ZWorkflowDefinitionUi.optional(),
  })
  .describe("Persisted workflow graph definition.");
export type TWorkflowDefinitionBase = z.infer<typeof ZWorkflowDefinitionBase>;

/**
 * Why an edge's `sourceHandle` doesn't fit the step it leaves, or null: an If/else uses `then` or
 * `else`, a Switch one of its case ids or `default`, and no other step uses `then` or `else`.
 */
const getSourceHandleProblem = (
  sourceNode: TWorkflowNode | undefined,
  sourceHandle: string | undefined
): string | null => {
  const isIfElseBranch =
    sourceHandle === ZWorkflowIfElseBranch.enum.then || sourceHandle === ZWorkflowIfElseBranch.enum.else;
  if (sourceNode?.type === "if_else") {
    return isIfElseBranch ? null : "if_else edges must use then or else sourceHandle";
  }
  if (sourceNode?.type === "switch") {
    const isSwitchBranch =
      sourceHandle === WORKFLOW_SWITCH_DEFAULT_BRANCH ||
      sourceNode.config.cases.some((switchCase) => switchCase.id === sourceHandle);
    return isSwitchBranch ? null : "switch edges must use one of its case ids or default as sourceHandle";
  }
  return sourceNode && isIfElseBranch ? "Only if_else nodes can use then or else sourceHandle" : null;
};

const validateEdgeReferences = (
  definition: TWorkflowDefinitionBase,
  ids: ReadonlySet<string>,
  nodesById: ReadonlyMap<string, TWorkflowNode>,
  ctx: z.RefinementCtx
): void => {
  for (const [index, edge] of definition.edges.entries()) {
    if (!ids.has(edge.source)) {
      ctx.addIssue({
        code: "custom",
        message: `Edge source does not reference a workflow node: ${edge.source}`,
        path: ["edges", index, "source"],
      });
    }

    if (!ids.has(edge.target)) {
      ctx.addIssue({
        code: "custom",
        message: `Edge target does not reference a workflow node: ${edge.target}`,
        path: ["edges", index, "target"],
      });
    }

    const handleProblem = getSourceHandleProblem(nodesById.get(edge.source), edge.sourceHandle);
    if (handleProblem) {
      ctx.addIssue({ code: "custom", message: handleProblem, path: ["edges", index, "sourceHandle"] });
    }
  }
};

/** Each If/else branch has at most one edge; a branch with none ends the run on that side. */
const validateIfElseBranches = (definition: TWorkflowDefinitionBase, ctx: z.RefinementCtx): void => {
  for (const node of definition.nodes) {
    if (node.type !== "if_else") {
      continue;
    }

    const outgoingEdges = definition.edges.filter((edge) => edge.source === node.id);
    const thenEdges = outgoingEdges.filter((edge) => edge.sourceHandle === ZWorkflowIfElseBranch.enum.then);
    const elseEdges = outgoingEdges.filter((edge) => edge.sourceHandle === ZWorkflowIfElseBranch.enum.else);

    // An empty branch (no edge) is allowed: the run simply ends on that side.
    if (thenEdges.length > 1) {
      ctx.addIssue({
        code: "custom",
        message: `if_else node ${node.id} can have at most one then edge`,
        path: ["edges"],
      });
    }

    if (elseEdges.length > 1) {
      ctx.addIssue({
        code: "custom",
        message: `if_else node ${node.id} can have at most one else edge`,
        path: ["edges"],
      });
    }
  }
};

/** Each Switch branch (a case or Default) has at most one edge; a branch with none ends the run there. */
const validateSwitchBranches = (definition: TWorkflowDefinitionBase, ctx: z.RefinementCtx): void => {
  for (const node of definition.nodes) {
    if (node.type !== "switch") continue;
    const seen = new Set<string>();
    for (const edge of definition.edges) {
      if (edge.source !== node.id || edge.sourceHandle === undefined) continue;
      if (seen.has(edge.sourceHandle)) {
        ctx.addIssue({
          code: "custom",
          message: `switch node ${node.id} can have at most one edge per branch (${edge.sourceHandle})`,
          path: ["edges"],
        });
      }
      seen.add(edge.sourceHandle);
    }
  }
};

const validateBranchesNeverJoin = (definition: TWorkflowDefinitionBase, ctx: z.RefinementCtx): void => {
  // Branches never join again (ADR 0047): with one way in per step, "which Variables exist here"
  // has one answer.
  const incomingCounts = new Map<string, number>();
  for (const edge of definition.edges) {
    incomingCounts.set(edge.target, (incomingCounts.get(edge.target) ?? 0) + 1);
  }
  for (const [nodeId, count] of incomingCounts) {
    if (count > 1 && nodeId !== definition.trigger?.id) {
      ctx.addIssue({
        code: "custom",
        message: `Workflow node ${nodeId} has more than one incoming edge; branches never join`,
        path: ["edges"],
      });
    }
  }
};

const validateWorkflowGraph = (definition: TWorkflowDefinitionBase, ctx: z.RefinementCtx): void => {
  const ids = new Set<string>();
  const nodesById = new Map<string, TWorkflowNode>();
  if (definition.trigger) {
    ids.add(definition.trigger.id);
    nodesById.set(definition.trigger.id, definition.trigger);
  }

  for (const node of definition.nodes) {
    if (ids.has(node.id)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate workflow node id: ${node.id}`,
        path: ["nodes"],
      });
      continue;
    }

    ids.add(node.id);
    nodesById.set(node.id, node);
  }

  if (definition.entryNodeId !== (definition.trigger?.id ?? null)) {
    ctx.addIssue({
      code: "custom",
      message: definition.trigger
        ? "entryNodeId must reference the workflow trigger"
        : "entryNodeId must be null while the workflow has no trigger",
      path: ["entryNodeId"],
    });
  }

  validateEdgeReferences(definition, ids, nodesById, ctx);

  // At most one so trigger-only drafts (no nodes/edges yet) stay persistable;
  // the executable definition requires exactly one.
  const triggerEdges = definition.trigger
    ? definition.edges.filter((edge) => edge.source === definition.trigger?.id)
    : [];
  if (triggerEdges.length > 1) {
    ctx.addIssue({
      code: "custom",
      message: "A workflow can have at most one outgoing trigger edge",
      path: ["edges"],
    });
  }

  validateIfElseBranches(definition, ctx);
  validateSwitchBranches(definition, ctx);
  validateConditionOperatorNames(definition, ctx);
};

/** The operators a step compares with: an If/else's or Filter's conditions, a Switch's cases, none otherwise. */
const getComparisonOperators = (node: TWorkflowChildNode): TWorkflowConditionOperator[] => {
  if (isConditionStepNode(node)) {
    return flattenWorkflowConditions(node.config.condition).map((condition) => condition.operator);
  }
  if (node.type === "switch") return node.config.cases.map((switchCase) => switchCase.operator);
  return [];
};

/**
 * One definition uses one operator name set (ADR 0050): the survey names or the deprecated legacy
 * workflow names, never a mix, across every If/else and Switch. Names both sets share (equals, contains) fit either.
 */
const validateConditionOperatorNames = (definition: TWorkflowDefinitionBase, ctx: z.RefinementCtx): void => {
  const sets = new Set<string>();
  for (const node of definition.nodes) {
    for (const operator of getComparisonOperators(node)) {
      const set = getConditionOperatorNameSet(operator);
      if (set !== "shared") sets.add(set);
    }
  }
  if (sets.size > 1) {
    ctx.addIssue({
      code: "custom",
      message:
        "The definition mixes survey operator names with the deprecated workflow operator names; use one set",
      path: ["nodes"],
    });
  }
};

/**
 * A stored definition as read back: graph references checked, but none of the rules added after
 * drafts could already be saved (save-time limits, the Variable path grammar, branches never join).
 * Output schemas use this, so a definition saved before a rule still loads; writes use
 * `ZWorkflowDefinitionInput`.
 */
export const ZWorkflowDefinition = ZWorkflowDefinitionBase.superRefine(validateWorkflowGraph).describe(
  "Persisted workflow definition with graph references validated."
);
export type TWorkflowDefinition = z.infer<typeof ZWorkflowDefinition>;

/** A definition being saved (create, patch, duplicate): the stored shape plus every save-time rule. */
export const ZWorkflowDefinitionInput = ZWorkflowDefinition.superRefine((definition, ctx) => {
  validateBranchesNeverJoin(definition, ctx);
  validateWorkflowDefinitionSaveRules(definition, ctx);
}).describe(
  `Workflow definition with graph references validated. Node ids use letters, digits, _ and - (at most ${MAX_WORKFLOW_NODE_ID_LENGTH} characters), and a step id can't be trigger or start with trigger_. At most ${WORKFLOW_LIMITS.maxSteps} steps, ${WORKFLOW_LIMITS.maxConditionsPerIfElse} conditions per if_else or filter and ${WORKFLOW_LIMITS.minSwitchCases} to ${WORKFLOW_LIMITS.maxSwitchCases} cases per switch; branches never join; Variable paths start with payload., steps. or response.`
);

/**
 * `ZWorkflowDefinitionInput` with every structured object rejecting unknown keys, for MCP writes
 * (ENG-2437): a misspelled key inside a step's config fails, naming the key, instead of being dropped
 * while the call reports success. Builder `ui` metadata stays open. The v3 REST route and the builder
 * keep the lenient schema until the next major.
 */
export const ZWorkflowDefinitionInputStrict = toStrictSchema(ZWorkflowDefinitionInput);

// Executable workflows are the enable-time subset: the trigger (and with it the entry point)
// must exist, so the base's draft-only nullability is tightened back to required here.
const ZWorkflowExecutableDefinitionBase = ZWorkflowDefinitionBase.extend({
  trigger: ZWorkflowTriggerNode,
  entryNodeId: z.string().min(1).describe("Workflow entry point. Must reference the trigger node."),
});
type TWorkflowExecutableDefinitionBase = z.infer<typeof ZWorkflowExecutableDefinitionBase>;

/** No fan-out: only an if_else or a switch picks between next steps; every other step has at most one. */
const validateNoFanOut = (
  outgoingEdgesBySource: ReadonlyMap<string, string[]>,
  nodesById: ReadonlyMap<string, TWorkflowNode>,
  ctx: z.RefinementCtx
): void => {
  for (const [sourceId, targets] of outgoingEdgesBySource) {
    const type = nodesById.get(sourceId)?.type;
    if (targets.length > 1 && type !== "if_else" && type !== "switch") {
      ctx.addIssue({
        code: "custom",
        message: `Workflow node ${sourceId} can have only one next step`,
        path: ["edges"],
      });
    }
  }
};

/** A Schedule trigger runs only on a weekday schedule with at least one day (a draft may have none). */
const validateExecutableTrigger = (
  definition: TWorkflowExecutableDefinitionBase,
  ctx: z.RefinementCtx
): void => {
  const { trigger } = definition;
  if (
    trigger.triggerType === WORKFLOW_TRIGGERS.SCHEDULE &&
    trigger.config.schedule.type === "days_of_week" &&
    trigger.config.schedule.days.length === 0
  ) {
    ctx.addIssue({
      code: "custom",
      message: WORKFLOW_SCHEDULE_NO_DAYS_MESSAGE,
      path: ["trigger", "config", "schedule", "days"],
    });
  }
};

const validateExecutableGraph = (
  definition: TWorkflowExecutableDefinitionBase,
  ctx: z.RefinementCtx
): void => {
  const triggerEdges = definition.edges.filter((edge) => edge.source === definition.trigger.id);
  if (triggerEdges.length !== 1) {
    ctx.addIssue({
      code: "custom",
      message: "An executable workflow must have exactly one outgoing trigger edge",
      path: ["edges"],
    });
  }

  const nodesById = new Map<string, TWorkflowNode>([[definition.trigger.id, definition.trigger]]);
  for (const node of definition.nodes) {
    nodesById.set(node.id, node);
  }

  const outgoingEdgesBySource = new Map<string, string[]>();
  for (const edge of definition.edges) {
    if (!nodesById.has(edge.source) || !nodesById.has(edge.target)) {
      continue;
    }

    const outgoingTargets = outgoingEdgesBySource.get(edge.source) ?? [];
    outgoingTargets.push(edge.target);
    outgoingEdgesBySource.set(edge.source, outgoingTargets);
  }

  validateNoFanOut(outgoingEdgesBySource, nodesById, ctx);

  const reachableNodeIds = new Set<string>();
  const nodesToVisit = [definition.trigger.id];

  while (nodesToVisit.length > 0) {
    const nodeId = nodesToVisit.pop();
    if (!nodeId || reachableNodeIds.has(nodeId)) {
      continue;
    }

    reachableNodeIds.add(nodeId);

    for (const targetId of outgoingEdgesBySource.get(nodeId) ?? []) {
      nodesToVisit.push(targetId);
    }
  }

  const unreachableNodeIds = definition.nodes
    .map((node) => node.id)
    .filter((nodeId) => !reachableNodeIds.has(nodeId));

  if (unreachableNodeIds.length > 0) {
    ctx.addIssue({
      code: "custom",
      message: `Executable workflow contains unreachable node ids: ${unreachableNodeIds.join(", ")}`,
      path: ["nodes"],
    });
  }

  const visitedNodeIds = new Set<string>();
  const activeNodeIds = new Set<string>();

  const hasCycle = (nodeId: string): boolean => {
    if (activeNodeIds.has(nodeId)) {
      return true;
    }

    if (visitedNodeIds.has(nodeId)) {
      return false;
    }

    visitedNodeIds.add(nodeId);
    activeNodeIds.add(nodeId);

    for (const targetId of outgoingEdgesBySource.get(nodeId) ?? []) {
      if (hasCycle(targetId)) {
        return true;
      }
    }

    activeNodeIds.delete(nodeId);
    return false;
  };

  for (const nodeId of nodesById.keys()) {
    if (hasCycle(nodeId)) {
      ctx.addIssue({
        code: "custom",
        message: "Executable workflow graph must be acyclic",
        path: ["edges"],
      });
      break;
    }
  }
};

/**
 * The ids of the steps on the one path from the trigger to each node (branches never join, so the
 * path is unique). A step may read `steps.<id>` only for these.
 */
const getUpstreamStepIds = (definition: TWorkflowExecutableDefinitionBase): Map<string, Set<string>> => {
  const childNodeIds = new Set(definition.nodes.map((node) => node.id));
  const upstream = new Map<string, Set<string>>([[definition.trigger.id, new Set()]]);
  const queue = [definition.trigger.id];

  while (queue.length > 0) {
    const nodeId = queue.shift() as string;
    const before = upstream.get(nodeId) ?? new Set<string>();
    const forChildren = childNodeIds.has(nodeId) ? new Set([...before, nodeId]) : before;
    for (const edge of definition.edges) {
      if (edge.source !== nodeId || upstream.has(edge.target)) continue;
      upstream.set(edge.target, forChildren);
      queue.push(edge.target);
    }
  }

  return upstream;
};

/** Per-step-type checks (`WORKFLOW_EXECUTABLE_NODE_CHECKS`) run on every node. */
const validateExecutableNodes = (
  definition: TWorkflowExecutableDefinitionBase,
  ctx: z.RefinementCtx
): void => {
  const upstream = getUpstreamStepIds(definition);
  const availableSources = new Set(WORKFLOW_TRIGGER_VARIABLE_SOURCES[definition.trigger.triggerType]);
  const stepTypes = new Map(definition.nodes.map((node) => [node.id, getWorkflowStepType(node)]));
  const steps = new Map(definition.nodes.map((node) => [node.id, node]));

  for (const [index, node] of definition.nodes.entries()) {
    const context: TWorkflowExecutableCheckContext = {
      upstreamStepIds: upstream.get(node.id) ?? new Set(),
      stepTypes,
      steps,
      availableSources,
      addIssue: (message, path = []) =>
        ctx.addIssue({ code: "custom", message, path: ["nodes", index, ...path] }),
    };
    const check = WORKFLOW_EXECUTABLE_NODE_CHECKS[getWorkflowStepType(node)] as (
      node: TWorkflowChildNode,
      context: TWorkflowExecutableCheckContext
    ) => void;
    check(node, context);
  }
};

export const ZWorkflowExecutableDefinition = ZWorkflowExecutableDefinitionBase.superRefine(
  (definition, ctx) => {
    validateWorkflowGraph(definition, ctx);
    validateBranchesNeverJoin(definition, ctx);
    validateExecutableTrigger(definition, ctx);
    validateExecutableGraph(definition, ctx);
    validateExecutableNodes(definition, ctx);
  }
).describe("Workflow definition subset that the current runner can execute.");
export type TWorkflowExecutableDefinition = z.infer<typeof ZWorkflowExecutableDefinition>;

/**
 * What enable (and a test of it) checks: executable, plus the save-time rules. The runner and the
 * run resources use `ZWorkflowExecutableDefinition`, so a live version saved before a rule keeps running.
 */
export const ZWorkflowEnableDefinition = ZWorkflowExecutableDefinition.superRefine(
  validateWorkflowDefinitionSaveRules
);
