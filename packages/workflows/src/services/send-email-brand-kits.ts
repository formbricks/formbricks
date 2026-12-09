import { WorkflowInvalidInputError, type WorkflowInvalidParam } from "../errors";
import { WORKFLOW_ACTIONS } from "../types/actions/enum";
import type { TWorkflowDefinition } from "../types/document";
import type { WorkflowsTransaction } from "./ports";

/**
 * The brand kit reads a workflow write needs (ADR 0096), injected by the adapter so this package stays
 * free of brand kits and of `@formbricks/database`. Both run inside the write's transaction.
 */
export interface WorkflowBrandKitStore {
  /** The workspace's Workspace default kit, which every workspace has. */
  getWorkspaceDefaultBrandKitId: (tx: WorkflowsTransaction, workspaceId: string) => Promise<string>;
  /**
   * Takes the kit's share lock for this write, so it serializes with a kit delete or a narrowing of its
   * availability. False for a kit that is unknown, of another organization, or not available in the
   * workspace.
   */
  lockBrandKitForUse: (
    tx: WorkflowsTransaction,
    use: { brandKitId: string; workspaceId: string }
  ) => Promise<boolean>;
}

/** What a write does with a step whose kit is not available in the workspace. */
export type TUnavailableSendEmailBrandKit =
  /** A save refuses a kit the caller sets (400), and moves a kit the step already had to the default. */
  | "refuse"
  /** A copy moves every such step to the Workspace default kit. */
  | "replace";

const UNAVAILABLE_KIT_REASON = "This brand kit is not available in the workflow's workspace.";

/** The brand kit each Send email step had in the stored definition, by step id. */
const getStoredKits = (stored: TWorkflowDefinition | null | undefined): Map<string, string | undefined> =>
  new Map(
    (stored?.nodes ?? []).flatMap((node) =>
      node.type === "action" && node.actionType === WORKFLOW_ACTIONS.SEND_EMAIL
        ? [[node.id, node.config.brandKitId] as const]
        : []
    )
  );

/**
 * The definition a write stores, with every Send email step on a kit usable in the workspace (ADR 0096): a
 * step written without a kit keeps the one it has in `stored`, and a new one gets the Workspace default kit;
 * each kit stored is share-locked in `tx`. A step
 * whose kit is not available in the workspace is refused or moved, as `onUnavailable` says. Reads nothing
 * when the definition has no Send email step.
 */
export const settleSendEmailBrandKits = async (
  tx: WorkflowsTransaction,
  store: WorkflowBrandKitStore,
  {
    workspaceId,
    definition,
    stored,
    onUnavailable,
  }: {
    workspaceId: string;
    definition: TWorkflowDefinition;
    /** The definition the write replaces; a step keeping its stored kit is never refused for it. */
    stored?: TWorkflowDefinition | null;
    onUnavailable: TUnavailableSendEmailBrandKit;
  }
): Promise<TWorkflowDefinition> => {
  const hasSendEmailStep = definition.nodes.some(
    (node) => node.type === "action" && node.actionType === WORKFLOW_ACTIONS.SEND_EMAIL
  );
  if (!hasSendEmailStep) return definition;

  const defaultKitId = await store.getWorkspaceDefaultBrandKitId(tx, workspaceId);
  const usable = new Map<string, boolean>();
  // In order, one lock per kit: a definition's kits are a handful, and the same kit is locked once.
  const isUsable = async (brandKitId: string): Promise<boolean> => {
    const known = usable.get(brandKitId);
    if (known !== undefined) return known;
    const locked = await store.lockBrandKitForUse(tx, { brandKitId, workspaceId });
    usable.set(brandKitId, locked);
    return locked;
  };

  const storedKits = getStoredKits(stored);
  const invalidParams: WorkflowInvalidParam[] = [];
  const nodes: TWorkflowDefinition["nodes"] = [];
  let usesDefaultKit = false;
  for (const [index, node] of definition.nodes.entries()) {
    if (node.type !== "action" || node.actionType !== WORKFLOW_ACTIONS.SEND_EMAIL) {
      nodes.push(node);
      continue;
    }
    // Left out, a step keeps the kit it has (a client that never names kits, an editor whose new step was
    // saved since); only a new step gets the Workspace default kit.
    const storedKitId = storedKits.get(node.id);
    const requested = node.config.brandKitId ?? storedKitId ?? defaultKitId;
    let brandKitId = requested;
    if (!(await isUsable(requested))) {
      const keptFromStored = storedKitId === requested;
      if (onUnavailable === "refuse" && !keptFromStored) {
        invalidParams.push({
          name: `definition.nodes.${index.toString()}.config.brandKitId`,
          reason: UNAVAILABLE_KIT_REASON,
          code: "invalid_reference",
          identifier: requested,
        });
      }
      brandKitId = defaultKitId;
    }
    usesDefaultKit ||= brandKitId === defaultKitId;
    nodes.push(
      brandKitId === node.config.brandKitId ? node : { ...node, config: { ...node.config, brandKitId } }
    );
  }

  if (invalidParams.length > 0) {
    throw new WorkflowInvalidInputError(UNAVAILABLE_KIT_REASON, invalidParams);
  }
  // A step moved to the Workspace default kit stores it too, so it is locked like any other kit the write
  // stores. It is available in its own workspace, so a refusal here is a broken invariant (500).
  if (usesDefaultKit && !(await isUsable(defaultKitId))) {
    throw new Error("The workspace's default brand kit is not usable in its workspace");
  }
  return { ...definition, nodes };
};
