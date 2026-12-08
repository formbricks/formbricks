import {
  type TKnowledgeGraphCredentialAccessInput,
  type TKnowledgeGraphCredentialGrant,
  ZKnowledgeGraphCredentialAccessInput,
} from "./credential-schemas";

export type TKnowledgeGraphCredentialAccess = {
  updatedAt: string | null;
  canCreate: boolean;
  grants: TKnowledgeGraphCredentialGrant[];
  nextCursor: string | null;
};

export class IncompleteKnowledgeGraphGrantSelectionError extends Error {
  constructor() {
    super("Incomplete Knowledge Graph grant selection");
    this.name = "IncompleteKnowledgeGraphGrantSelectionError";
  }
}

export const prepareKnowledgeGraphCredentialUpdate = (
  baseline: TKnowledgeGraphCredentialAccess,
  draft: { canCreate: boolean; grants: TKnowledgeGraphCredentialGrant[] }
): TKnowledgeGraphCredentialAccessInput | null => {
  const update: TKnowledgeGraphCredentialAccessInput = { expectedUpdatedAt: baseline.updatedAt };
  if (draft.canCreate !== baseline.canCreate) update.canCreate = draft.canCreate;
  const existing = new Map(baseline.grants.map(({ graphId, permission }) => [graphId, permission]));
  const unchanged =
    baseline.grants.length === draft.grants.length &&
    new Set(draft.grants.map(({ graphId }) => graphId)).size === draft.grants.length &&
    draft.grants.every(({ graphId, permission }) => existing.get(graphId) === permission);
  if (!unchanged) {
    if (baseline.nextCursor !== null) throw new IncompleteKnowledgeGraphGrantSelectionError();
    update.grants = draft.grants;
  }
  if (update.canCreate === undefined && update.grants === undefined) return null;
  return ZKnowledgeGraphCredentialAccessInput.parse(update);
};
