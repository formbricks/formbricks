import "server-only";
import { performance } from "node:perf_hooks";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import { type TAuthzedPermissionCheck, getAuthzedClient } from "@/lib/authzed/client";
import { AUTHZED_MAX_BULK_CHECK_ITEMS } from "@/lib/authzed/constants";
import { assertAuthzedProjectionFreshness } from "@/lib/authzed/outbox-freshness";
import {
  getAuthorizationSurface,
  getMcpCredentialForActor,
  getMcpGrantForActor,
  recordAuthorizationCheckIssued,
  recordMcpReachConfirmed,
  recordMcpReachDenied,
} from "./context";
import type { TAuthorizationActor } from "./contract";
import { toMcpGrantSubject } from "./mcp-reach";
import { recordAuthorizationDecision } from "./metrics";
import { getSpicedbObjectType } from "./object-type";
import { normalizeAuthorizationOperationalError } from "./operational-error";
import { getApiKeyOrganizationId, isAuthorizationUserActive } from "./resolvers";
import { isKnowledgeGraphDefinitionMissingFromSchema, isPermissionMissingFromSchema } from "./schema-drift";

const collectReadableGraphIds = (
  graphIds: readonly string[],
  decisions: readonly boolean[],
  credentialRequired: boolean
): string[] => {
  const width = credentialRequired ? 2 : 1;
  return graphIds.filter((_graphId, index) => {
    const reached = !credentialRequired || decisions[index * width + 1] === true;
    if (credentialRequired) {
      if (reached) recordMcpReachConfirmed();
      else recordMcpReachDenied();
    }
    return decisions[index * width] === true && reached;
  });
};

const checkKnowledgeGraphPages = async (
  actor: TAuthorizationActor,
  graphs: readonly { id: string }[],
  credential: NonNullable<ReturnType<typeof getMcpCredentialForActor>> | null
): Promise<Set<string>> => {
  const mcp = credential !== null;
  const allowed = new Set<string>();
  await assertAuthzedProjectionFreshness();
  const width = mcp ? 2 : 1;
  const batchSize = Math.floor(AUTHZED_MAX_BULK_CHECK_ITEMS / width);
  for (let start = 0; start < graphs.length; start += batchSize) {
    const page = graphs.slice(start, start + batchSize);
    const checks: TAuthzedPermissionCheck[] = page.flatMap((graph) => {
      const resource = { objectType: "knowledge_graph", objectId: graph.id };
      return [
        {
          permission: "read",
          resource,
          subject: { objectId: actor.id, objectType: getSpicedbObjectType(actor.type) },
        },
        ...(credential
          ? [{ permission: "mcp_read", resource, subject: toMcpGrantSubject(credential.id) }]
          : []),
      ];
    });
    const decisions = await getAuthzedClient().checkPermissionBatch(checks);
    for (const id of collectReadableGraphIds(
      page.map((graph) => graph.id),
      decisions,
      mcp
    ))
      allowed.add(id);
  }
  return allowed;
};

/**
 * The graphs this actor may read. On MCP the user's connection must be present; an All access grant (no
 * selected organizations) reaches every graph the user can read, so reach is checked only for grants
 * that select organizations, as the single-graph check does.
 */
const checkReadableGraphs = async (
  actor: TAuthorizationActor,
  graphs: readonly { id: string }[],
  actorValid: boolean
): Promise<Set<string>> => {
  const mcp = getAuthorizationSurface() === "mcp" && actor.type === "user";
  const credential = mcp ? getMcpCredentialForActor(actor) : null;
  if (!actorValid || (mcp && !credential)) {
    if (mcp) recordMcpReachDenied();
    return new Set();
  }
  const reachCredential = credential && getMcpGrantForActor(actor) !== null ? credential : null;
  return checkKnowledgeGraphPages(actor, graphs, reachCredential);
};

/** Bounded list candidates keep the current source scope and intersect the user with any MCP reach. */
export const filterReadableKnowledgeGraphIds = async (
  actor: TAuthorizationActor,
  organizationId: string,
  graphIds: readonly string[]
): Promise<ReadonlySet<string>> => {
  const ids = [...new Set(graphIds)];
  if (ids.length === 0) return new Set();
  recordAuthorizationCheckIssued();
  const startedAt = performance.now();
  const metric = {
    action: "knowledgeGraph.read",
    actorType: actor.type,
    resourceType: "knowledgeGraph",
    surface: getAuthorizationSurface(),
  } as const;
  try {
    const [graphs, actorValid] = await Promise.all([
      prisma.knowledgeGraph.findMany({
        where: { organizationId, archivedAt: null, id: { in: ids } },
        select: { id: true },
      }),
      actor.type === "user"
        ? isAuthorizationUserActive(actor.id)
        : getApiKeyOrganizationId(actor.id).then((id) => id === organizationId),
    ]);
    const allowed = await checkReadableGraphs(actor, graphs, actorValid);
    recordAuthorizationDecision({
      ...metric,
      durationMs: performance.now() - startedAt,
      outcome: allowed.size > 0 ? "allow" : "deny",
    });
    return allowed;
  } catch (error) {
    if (
      isKnowledgeGraphDefinitionMissingFromSchema(error, "knowledge_graph") ||
      isPermissionMissingFromSchema(error, "read") ||
      isPermissionMissingFromSchema(error, "mcp_read")
    ) {
      if (getAuthorizationSurface() === "mcp") recordMcpReachDenied();
      logger.warn(
        { component: "authzed", resourceType: "knowledgeGraph" },
        "AuthZed schema lacks graph list authority; apply the release schema"
      );
      recordAuthorizationDecision({ ...metric, durationMs: performance.now() - startedAt, outcome: "deny" });
      return new Set();
    }
    const normalized = normalizeAuthorizationOperationalError(error, "authorization_list");
    recordAuthorizationDecision({
      ...metric,
      durationMs: performance.now() - startedAt,
      outcome: "operational_error",
      errorCode: normalized.code,
    });
    throw normalized;
  }
};
