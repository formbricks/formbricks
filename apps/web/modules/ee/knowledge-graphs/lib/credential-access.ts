import "server-only";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { ZId } from "@formbricks/types/common";
import { InvalidInputError, OperationNotAllowedError, ResourceNotFoundError } from "@formbricks/types/errors";
import { KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS } from "@/lib/authzed/knowledge-graph-credential-timeouts";
import { validateInputs } from "@/lib/utils/validate";
import {
  type TGraphCredential,
  countOtherGraphCredentials,
  findGraphCredential,
  narrowGraphCredentialBeforeCommit,
  projectGraphCredentialAfterCommit,
  readGraphCredentialAccessRow,
  readGraphCredentialGrantPage,
  writeGraphCredentialAccess,
} from "./credential-access-repository";
import { KNOWLEDGE_GRAPH_LIMITS } from "./document";
import { KnowledgeGraphConflictError, KnowledgeGraphLimitError, knowledgeGraphInputError } from "./schemas";
import { lockKnowledgeGraphOrganization } from "./service";

const ZCredentialAccess = z
  .object({
    expectedUpdatedAt: z.string().datetime({ offset: true }).nullable(),
    canCreate: z.boolean().optional(),
    grants: z
      .array(z.object({ graphId: ZId, permission: z.enum(["read", "manage"]) }).strict())
      .max(KNOWLEDGE_GRAPH_LIMITS.credentialSelections)
      .optional(),
  })
  .strict()
  .refine(
    (input) => input.canCreate !== undefined || input.grants !== undefined,
    "Provide a capability or graph grant update"
  )
  .refine(
    (input) =>
      !input.grants || new Set(input.grants.map(({ graphId }) => graphId)).size === input.grants.length,
    "Each Knowledge Graph may be selected once"
  );

const ZGrantCursor = z
  .object({
    organizationId: ZId,
    credentialId: ZId,
    credentialType: z.enum(["apiKey", "mcpGrant"]),
    afterGraphId: ZId,
    updatedAt: z.string().datetime(),
  })
  .strict();

const readCursor = (cursor: unknown, organizationId: string, credential: TGraphCredential) => {
  if (cursor === null) return undefined;
  const encoded = z
    .string()
    .max(KNOWLEDGE_GRAPH_LIMITS.credentialCursorCharacters)
    .regex(/^[A-Za-z0-9_-]+$/)
    .safeParse(cursor);
  if (!encoded.success) {
    throw knowledgeGraphInputError(encoded.error, "Invalid Knowledge Graph credential cursor");
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(encoded.data, "base64url").toString("utf8"));
  } catch {
    throw new InvalidInputError("Invalid Knowledge Graph credential cursor");
  }
  const parsed = ZGrantCursor.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.organizationId !== organizationId ||
    parsed.data.credentialId !== credential.id ||
    parsed.data.credentialType !== credential.type
  ) {
    throw new InvalidInputError("Invalid Knowledge Graph credential cursor");
  }
  return parsed.data;
};

const readAccess = async (
  db: Prisma.TransactionClient,
  organizationId: string,
  credential: TGraphCredential,
  cursor?: z.infer<typeof ZGrantCursor>
) => {
  const row = await readGraphCredentialAccessRow(db, organizationId, credential);
  if (cursor && cursor.updatedAt !== row?.updatedAt.toISOString()) {
    throw new KnowledgeGraphConflictError("Credential graph access changed; reload its current version");
  }
  const page = row
    ? await readGraphCredentialGrantPage(
        db,
        organizationId,
        credential,
        KNOWLEDGE_GRAPH_LIMITS.credentialReadPage + 1,
        cursor?.afterGraphId
      )
    : [];
  const grants = page.slice(0, KNOWLEDGE_GRAPH_LIMITS.credentialReadPage);
  const nextCursor =
    page.length > grants.length && row
      ? Buffer.from(
          JSON.stringify({
            organizationId,
            credentialId: credential.id,
            credentialType: credential.type,
            afterGraphId: grants[grants.length - 1].graphId,
            updatedAt: row.updatedAt.toISOString(),
          })
        ).toString("base64url")
      : null;
  return { canCreate: row?.canCreate ?? false, updatedAt: row?.updatedAt ?? null, grants, nextCursor };
};

/** Storage boundary: the session-only operation authorizes the issuer, then every query retains its org scope. */
const getGraphCredentialAccess = async (
  organizationId: string,
  credential: TGraphCredential,
  cursor: unknown = null
) => {
  validateInputs([organizationId, ZId], [credential.id, ZId]);
  if (credential.type === "mcpGrant") validateInputs([credential.userId, ZId]);
  const decodedCursor = readCursor(cursor, organizationId, credential);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      if (!(await findGraphCredential(tx, organizationId, credential, false))) {
        throw new ResourceNotFoundError(
          credential.type === "apiKey" ? "API key" : "MCP connection",
          credential.id
        );
      }
      return readAccess(tx, organizationId, credential, decodedCursor);
    },
    { isolationLevel: "RepeatableRead" }
  );
};

const setGraphCredentialAccess = async (
  organizationId: string,
  credential: TGraphCredential,
  input: unknown
) => {
  validateInputs([organizationId, ZId], [credential.id, ZId]);
  if (credential.type === "mcpGrant") validateInputs([credential.userId, ZId]);
  const parsed = ZCredentialAccess.safeParse(input);
  if (!parsed.success)
    throw knowledgeGraphInputError(parsed.error, "Invalid Knowledge Graph credential grants or update token");
  const requestedGrants = parsed.data.grants?.toSorted((a, b) => {
    if (a.graphId === b.graphId) return 0;
    return a.graphId < b.graphId ? -1 : 1;
  });
  const result = await prisma.$transaction(
    async (tx) => {
      await lockKnowledgeGraphOrganization(tx, organizationId);
      if (!(await findGraphCredential(tx, organizationId, credential, true))) {
        throw new ResourceNotFoundError(
          credential.type === "apiKey" ? "API key" : "MCP connection",
          credential.id
        );
      }
      const current = await readAccess(tx, organizationId, credential);
      const canCreate = parsed.data.canCreate ?? current.canCreate;
      const sameGrants =
        requestedGrants === undefined ||
        (current.nextCursor === null &&
          current.grants.length === requestedGrants.length &&
          current.grants.every(
            (grant, index) =>
              grant.graphId === requestedGrants[index].graphId &&
              grant.permission === requestedGrants[index].permission
          ));
      if (current.canCreate === canCreate && sameGrants) {
        await narrowGraphCredentialBeforeCommit(tx, credential);
        return current;
      }
      if (
        current.updatedAt?.getTime() !==
        (parsed.data.expectedUpdatedAt ? new Date(parsed.data.expectedUpdatedAt).getTime() : undefined)
      ) {
        throw new KnowledgeGraphConflictError("Credential graph access changed; reload its current version");
      }
      const graphIds = requestedGrants?.map(({ graphId }) => graphId) ?? [];
      const graphs = await tx.knowledgeGraph.findMany({
        where: { id: { in: graphIds }, organizationId, archivedAt: null },
        select: { id: true },
        take: graphIds.length,
      });
      if (graphs.length !== graphIds.length) {
        throw new OperationNotAllowedError(
          "Every selected Knowledge Graph must be active and belong to this organization"
        );
      }
      const counts = await countOtherGraphCredentials(tx, organizationId, credential, graphIds);
      if (counts.some((count) => count >= KNOWLEDGE_GRAPH_LIMITS.credentialsPerGraph)) {
        throw new KnowledgeGraphLimitError(
          `A Knowledge Graph supports at most ${KNOWLEDGE_GRAPH_LIMITS.credentialsPerGraph} credential grants`
        );
      }
      const updatedAt = new Date(Math.max(Date.now(), (current.updatedAt?.getTime() ?? 0) + 1));
      await writeGraphCredentialAccess(tx, organizationId, credential, canCreate, updatedAt, requestedGrants);
      await narrowGraphCredentialBeforeCommit(tx, credential);
      return readAccess(tx, organizationId, credential);
    },
    { timeout: KNOWLEDGE_GRAPH_CREDENTIAL_SAVE_TIMEOUT_MS }
  );
  await projectGraphCredentialAfterCommit(credential);
  return result;
};

export const getApiKeyKnowledgeGraphAccess = (
  organizationId: string,
  apiKeyId: string,
  cursor: unknown = null
) => getGraphCredentialAccess(organizationId, { type: "apiKey", id: apiKeyId }, cursor);

export const setApiKeyKnowledgeGraphAccess = (organizationId: string, apiKeyId: string, input: unknown) =>
  setGraphCredentialAccess(organizationId, { type: "apiKey", id: apiKeyId }, input);

export const getMcpKnowledgeGraphAccess = (
  organizationId: string,
  userId: string,
  grantId: string,
  cursor: unknown = null
) => getGraphCredentialAccess(organizationId, { type: "mcpGrant", id: grantId, userId }, cursor);

export const setMcpKnowledgeGraphAccess = (
  organizationId: string,
  userId: string,
  grantId: string,
  input: unknown
) => setGraphCredentialAccess(organizationId, { type: "mcpGrant", id: grantId, userId }, input);
