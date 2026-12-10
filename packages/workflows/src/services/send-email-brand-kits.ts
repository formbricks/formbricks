import { WorkflowInvalidInputError, type WorkflowInvalidParam } from "../errors";
import { isSendEmailStep } from "../types/actions/send-email";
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
   * Takes the share lock of each kit for this write, in id order as a kit delete locks its kits, so it
   * serializes with a kit delete or a narrowing of a kit's availability without a lock-order deadlock.
   * Resolves to the kits usable in the workspace: one left out is unknown, of another organization, or
   * not available in the workspace.
   */
  lockBrandKitsForUse: (
    tx: WorkflowsTransaction,
    use: { brandKitIds: readonly string[]; workspaceId: string }
  ) => Promise<ReadonlySet<string>>;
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
      isSendEmailStep(node) ? [[node.id, node.config.brandKitId] as const] : []
    )
  );

/**
 * The definition a write stores, with every Send email step on a kit usable in the workspace (ADR 0096): a
 * step written without a kit keeps the one it has in `stored`, and a new one gets the Workspace default kit;
 * each kit it may store, the default included, is share-locked in `tx` in id order. A step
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
  if (!definition.nodes.some(isSendEmailStep)) return definition;

  const defaultKitId = await store.getWorkspaceDefaultBrandKitId(tx, workspaceId);
  const storedKits = getStoredKits(stored);
  // Left out, a step keeps the kit it has (a client that never names kits, an editor whose new step was
  // saved since); only a new step gets the Workspace default kit.
  const requestedKitId = (node: { id: string; config: { brandKitId?: string } }) =>
    node.config.brandKitId ?? storedKits.get(node.id) ?? defaultKitId;
  // Every kit the write may store, the default a step falls back to included, locked at once in id order:
  // one lock and one availability read for the lot, whatever the number of steps.
  const kitIds = [
    ...new Set([defaultKitId, ...definition.nodes.filter(isSendEmailStep).map(requestedKitId)]),
  ].sort((a, b) => a.localeCompare(b));
  const usable = await store.lockBrandKitsForUse(tx, { brandKitIds: kitIds, workspaceId });

  const invalidParams: WorkflowInvalidParam[] = [];
  const nodes: TWorkflowDefinition["nodes"] = [];
  let usesDefaultKit = false;
  for (const [index, node] of definition.nodes.entries()) {
    if (!isSendEmailStep(node)) {
      nodes.push(node);
      continue;
    }
    const requested = requestedKitId(node);
    let brandKitId = requested;
    if (!usable.has(requested)) {
      const keptFromStored = storedKits.get(node.id) === requested;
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
  // The Workspace default kit is available in its own workspace, so a step on it that is refused is a
  // broken invariant (500).
  if (usesDefaultKit && !usable.has(defaultKitId)) {
    throw new Error("The workspace's default brand kit is not usable in its workspace");
  }
  return { ...definition, nodes };
};
