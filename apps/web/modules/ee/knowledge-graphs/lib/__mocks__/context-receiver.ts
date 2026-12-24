import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json } from "node:stream/consumers";
import { ZStoredKnowledgeGraphDocument } from "../document";

// Keep the original field order for the acknowledgement hash.
const isStoredDocument = (value: unknown): value is ReturnType<typeof ZStoredKnowledgeGraphDocument.parse> =>
  ZStoredKnowledgeGraphDocument.safeParse(value).success;

export const readPayload = async (request: IncomingMessage) => {
  const payload = await json(request);
  if (
    !payload ||
    typeof payload !== "object" ||
    !("document" in payload) ||
    !isStoredDocument(payload.document)
  ) {
    throw new Error("Invalid context document");
  }
  return { ...payload, document: payload.document };
};

export const acknowledgement = (payload: Awaited<ReturnType<typeof readPayload>>) => ({
  ...payload,
  content_hash: createHash("sha256").update(JSON.stringify(payload.document)).digest("hex"),
  updated_at: "2026-12-07T00:00:00Z",
});
export const reply = (response: ServerResponse, payload: Awaited<ReturnType<typeof readPayload>>) => {
  response.writeHead(200, { "Content-Type": "application/json" });
  response.end(JSON.stringify(acknowledgement(payload)));
};
