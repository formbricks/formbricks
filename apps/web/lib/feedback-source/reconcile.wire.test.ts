import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FeedbackRecordCreateParams } from "@/modules/hub/types";

/**
 * `reconcileFeedbackRecords` driven through the real Hub service and SDK, with only the global transport
 * stubbed — so what is asserted is the PATCH body that actually leaves the process.
 *
 * Hub reads that body as a JSON merge patch (RFC 7396, Hub 0.17.0+): a missing key keeps the stored value and
 * `null` clears it. The difference between the two exists only on the wire — an object with `value_id:
 * undefined` and one without the key look the same to `toHaveBeenCalledWith` — so it is pinned here, in the
 * serialized request (ENG-3890).
 */
vi.mock("server-only", () => ({}));

vi.mock("@/lib/env", () => ({
  env: { HUB_API_KEY: "test-key", HUB_API_URL: "https://hub.test" },
}));

vi.mock("@/lib/cache", () => ({
  cache: { withCache: vi.fn(async (fn: () => Promise<unknown>) => await fn()) },
}));

vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const TENANT_ID = "clxxxxxxxxxxxxxxxx004";
const EXISTING_ID = "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";

const globalForHub = globalThis as unknown as { formbricksHubContextBoundedClient: unknown };

const record = (overrides: Partial<FeedbackRecordCreateParams> = {}): FeedbackRecordCreateParams => ({
  tenant_id: TENANT_ID,
  submission_id: "response-1",
  source_type: "formbricks",
  field_id: "q1",
  field_type: "categorical",
  value_text: "Something else entirely",
  ...overrides,
});

const problem = (status: number, title: string) =>
  Response.json({ type: "about:blank", title, status, detail: title }, { status });

/**
 * Answers like a Hub that already holds the record: the create conflicts, the tenant-scoped lookup finds it,
 * and the PATCH succeeds. Returns the PATCH bodies exactly as they were sent.
 */
const stubHubHoldingTheRecord = () => {
  const patchBodies: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (request: Request) => {
      if (request.method === "POST") return problem(409, "Conflict");
      if (request.method === "GET") {
        return Response.json({ data: [{ id: EXISTING_ID, updated_at: "2026-01-01T00:00:00Z" }], limit: 1 });
      }
      if (request.method === "PATCH") {
        patchBodies.push(await request.text());
        return Response.json({ id: EXISTING_ID });
      }
      return problem(405, "Method Not Allowed");
    })
  );
  return patchBodies;
};

const reconcileOne = async (input: FeedbackRecordCreateParams) => {
  const { reconcileFeedbackRecords } = await import("./reconcile");
  return reconcileFeedbackRecords([input], TENANT_ID);
};

beforeEach(() => {
  vi.resetModules();
  globalForHub.formbricksHubContextBoundedClient = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("reconcileFeedbackRecords — the PATCH on the wire", () => {
  test("clears value_id with an explicit null when the re-imported answer lost its choice", async () => {
    const patchBodies = stubHubHoldingTheRecord();

    const result = await reconcileOne(record());

    expect(result).toEqual({ created: 0, reconciled: 1, superseded: 0, failures: [] });
    expect(patchBodies).toHaveLength(1);
    const body = JSON.parse(patchBodies[0]) as Record<string, unknown>;
    expect(body).toHaveProperty("value_id", null);
    expect(body).toHaveProperty("value_text", "Something else entirely");
  });

  test("sends the new choice's id when the answer moved to another choice", async () => {
    const patchBodies = stubHubHoldingTheRecord();

    await reconcileOne(record({ value_text: "Blue", value_id: "choice-blue", user_id: "user-1" }));

    const body = JSON.parse(patchBodies[0]) as Record<string, unknown>;
    expect(body).toHaveProperty("value_id", "choice-blue");
    expect(body).toHaveProperty("user_id", "user-1");
  });

  // The pipeline and the import read the userId from different sources, so a record without one must not
  // erase the user Hub already holds.
  test("leaves user_id out when the record has none, so Hub keeps the stored user", async () => {
    const patchBodies = stubHubHoldingTheRecord();

    await reconcileOne(record({ value_id: "choice-blue" }));

    expect(JSON.parse(patchBodies[0])).not.toHaveProperty("user_id");
  });

  // The keys this change did not touch keep their old wire meaning: left out, they leave Hub's value alone.
  test("leaves out the fields the record does not carry, rather than nulling them", async () => {
    const patchBodies = stubHubHoldingTheRecord();

    await reconcileOne(record({ value_text: null, value_id: "choice-blue" }));

    const body = JSON.parse(patchBodies[0]) as Record<string, unknown>;
    for (const key of ["value_text", "value_number", "value_boolean", "value_date", "metadata", "language"]) {
      expect(body).not.toHaveProperty(key);
    }
  });
});
