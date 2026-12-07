import { createHash } from "node:crypto";
import { z } from "zod";
import type { Client } from "@formbricks/hub";
import { HubContextResponseLimitError } from "@/modules/hub/context-response-limit";
import { CONTEXT_DELIVERY_LIMITS, type TContextDeliveryClaim } from "./context-delivery-repository";
import {
  type TKnowledgeGraphDocument,
  ZKnowledgeGraphDocument,
  ZStoredKnowledgeGraphDocument,
} from "./document";

export class ContextDeliveryFailure extends Error {
  constructor(
    readonly category: string,
    readonly retryAfter: Date | null = null
  ) {
    super(category);
    this.name = "ContextDeliveryFailure";
  }
}

// Match the configured Hub SDK's accepted grammar; native tests exercise both interpretations.
const HTTP_RETRY_DATE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const readRetryAfterDate = (response: Response | undefined): Date | null => {
  const header = response?.headers.get("retry-after")?.trim();
  if (!header) return null;
  const delaySeconds = /^\d+$/.test(header);
  if (!delaySeconds && !HTTP_RETRY_DATE.test(header)) return null;
  const timestamp = delaySeconds ? Date.now() + Number(header) * 1000 : Date.parse(header);
  const retryAfter = new Date(timestamp);
  // Prisma's timestamp decoder requires a four-digit year, even where JS and PostgreSQL accept more.
  return Number.isNaN(retryAfter.getTime()) ||
    retryAfter.getUTCFullYear() < 1 ||
    retryAfter.getUTCFullYear() > 9999 ||
    (!delaySeconds && retryAfter.toUTCString() !== header)
    ? null
    : retryAfter;
};

// Explicit order matches Hub's versioned canonical contract, independently of JSONB key ordering.
const canonicalDocument = (document: TKnowledgeGraphDocument) =>
  JSON.stringify({
    schemaVersion: document.schemaVersion,
    sections: document.sections.map((section) => ({
      id: section.id,
      name: section.name,
      description: section.description,
      items: section.items.map((item) => ({ id: item.id, name: item.name, description: item.description })),
    })),
  });
const ZContextAcknowledgement = z
  .object({
    tenant_id: z.string().min(1).max(255),
    configuration_revision: z.number().int().min(1).max(2147483647),
    graph_id: z.string().min(1).max(255),
    graph_revision: z.number().int().min(1).max(2147483647),
    // ACK content must remain unchanged. Its exact equality with the validated dispatch
    // below also enforces the source's semantic and size limits without normalizing it.
    document: ZStoredKnowledgeGraphDocument,
    content_hash: z.string().regex(/^[a-f0-9]{64}$/),
    updated_at: z.iso.datetime({ offset: true }),
  })
  .strict();

const readAcknowledgement = async (response: Response): Promise<unknown> => {
  const reader = response.body?.getReader();
  if (!reader) throw new ContextDeliveryFailure("invalid_acknowledgement");
  try {
    if (Number(response.headers.get("content-length") ?? 0) > CONTEXT_DELIVERY_LIMITS.responseBytes)
      throw new ContextDeliveryFailure("invalid_acknowledgement");
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > CONTEXT_DELIVERY_LIMITS.responseBytes)
        throw new ContextDeliveryFailure("invalid_acknowledgement");
      parts.push(next.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new ContextDeliveryFailure("invalid_acknowledgement");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};

/** Reuses the configured SDK's authentication, retries and deadlines; only this new contract is local. */
export const deliverTaxonomyContext = async (client: Client | null, claim: TContextDeliveryClaim) => {
  if (!client) throw new ContextDeliveryFailure("hub_not_configured");
  const parsed = ZKnowledgeGraphDocument.safeParse(claim.document);
  if (!parsed.success) throw new ContextDeliveryFailure("invalid_source_context");
  const document = JSON.parse(canonicalDocument(parsed.data)) as TKnowledgeGraphDocument;
  const hash = createHash("sha256").update(canonicalDocument(document)).digest("hex");
  const { response, error } = await client.put({
    url: "/v1/taxonomy/context",
    security: [{ scheme: "bearer", type: "http" }],
    headers: { "Content-Type": "application/json", "X-Request-ID": claim.correlationId },
    body: {
      tenant_id: claim.datasetId,
      configuration_revision: claim.version,
      graph_id: claim.graphId,
      graph_revision: claim.graphRevision,
      document,
    },
    parseAs: "stream",
    signal: AbortSignal.timeout(CONTEXT_DELIVERY_LIMITS.httpTimeoutMs),
  });
  if (!response?.ok) {
    if (error instanceof HubContextResponseLimitError)
      throw new ContextDeliveryFailure("invalid_acknowledgement");
    const status = response?.status;
    const retryAfter = readRetryAfterDate(response);
    if (status === 401 || status === 403) throw new ContextDeliveryFailure("hub_unauthorized", retryAfter);
    if (status === 409) throw new ContextDeliveryFailure("context_conflict", retryAfter);
    throw new ContextDeliveryFailure(status ? "hub_unavailable" : "transport_failure", retryAfter);
  }
  const result = ZContextAcknowledgement.safeParse(await readAcknowledgement(response));
  if (
    !result.success ||
    result.data.tenant_id !== claim.datasetId ||
    result.data.configuration_revision !== claim.version ||
    result.data.graph_id !== claim.graphId ||
    result.data.graph_revision !== claim.graphRevision ||
    result.data.content_hash !== hash ||
    canonicalDocument(result.data.document) !== canonicalDocument(document)
  )
    throw new ContextDeliveryFailure("invalid_acknowledgement");
  return hash;
};
