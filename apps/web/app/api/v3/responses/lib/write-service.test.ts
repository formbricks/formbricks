import {
  createInput,
  knownRequestError,
  mockLoggerError,
  mockSendToPipeline,
  mockTransaction,
  readbackRow,
  runTx,
  survey,
  txStub,
} from "./__mocks__/write-service-setup";
import { describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { ZResponse } from "@formbricks/types/responses";
import {
  createScopedResponse,
  dispatchV3ResponsePipeline,
  toV3PipelineResponse,
  updateScopedResponse,
} from "./write-service";

/**
 * A P2002 in the shape THIS repo actually produces.
 *
 * Prisma 7 + `@prisma/adapter-pg` leaves `meta.target` absent and puts the columns at
 * `meta.driverAdapterError.cause.constraint.fields`, still quoted exactly as Postgres emitted them
 * — the adapter scrapes them out of the error DETAIL and never unquotes. A handler written against
 * `meta.target` matches nothing here, which is a 500 on every real race.
 */
const adapterUniqueError = (...fields: string[]) =>
  knownRequestError("Unique constraint failed", "P2002", {
    driverAdapterError: { cause: { constraint: { fields } } },
  });

/** The library/legacy engine shape, which the shared helper still accepts. */
const legacyUniqueError = (...fields: string[]) =>
  knownRequestError("Unique constraint failed", "P2002", { target: fields });

describe("unique-constraint races", () => {
  /**
   * `POST` and `PATCH` document no 409, so a race lost to a concurrent write has to land on the same
   * 422 the pre-check would have produced — otherwise losing the race is distinguishable from losing
   * the check, and the endpoint answers a status its own contract does not list.
   */
  test("a singleUseId collision becomes the same 422 issue the pre-check raises", async () => {
    mockTransaction.mockRejectedValueOnce(adapterUniqueError('"surveyId"', '"singleUseId"'));

    const outcome = await createScopedResponse({
      workspaceId: survey.workspaceId,
      survey,
      finished: true,
      data: {},
      variables: {},
      ttc: {},
      meta: undefined,
      tagIds: [],
      endingId: null,
      language: null,
      contactId: undefined,
      displayId: undefined,
      singleUseId: "su-1",
    });

    expect(outcome).toEqual({
      ok: false,
      issues: [expect.objectContaining({ name: "singleUseId", code: "duplicate_identifier" })],
    });
  });

  /**
   * The index name is internal, and the Postgres DETAIL behind it carries the offending VALUES —
   * `Key ("surveyId", "singleUseId")=(…, …) already exists`, i.e. the single-use token itself.
   * Neither may reach the body, which is why only the structured column list is read.
   */
  test("neither the constraint name nor the offending value reaches the issue", async () => {
    mockTransaction.mockRejectedValueOnce(
      knownRequestError("Unique constraint failed on the constraint: `Response_singleUseId_key`", "P2002", {
        driverAdapterError: {
          cause: {
            constraint: { fields: ['"surveyId"', '"singleUseId"'] },
            originalMessage: 'Key ("surveyId", "singleUseId")=(clsv1, secret-token-abc) already exists',
          },
        },
      })
    );

    const outcome = await updateScopedResponse({
      responseId: "clrs000000000000000000001",
      workspaceId: survey.workspaceId,
      survey,
      patch: { finished: true },
    });

    expect(JSON.stringify(outcome)).not.toContain("Response_singleUseId_key");
    expect(JSON.stringify(outcome)).not.toContain("Unique constraint");
    expect(JSON.stringify(outcome)).not.toContain("secret-token-abc");
  });

  /**
   * The same violation in the library-engine shape. Both are accepted because the shared helper
   * reads both, and a test that only covered this one is exactly how the adapter shape got missed.
   */
  test("the legacy meta.target shape maps to the same issue", async () => {
    mockTransaction.mockRejectedValueOnce(legacyUniqueError("surveyId", "singleUseId"));

    const outcome = await createScopedResponse(createInput({ singleUseId: "su-1" }));

    expect(outcome).toEqual({
      ok: false,
      issues: [expect.objectContaining({ name: "singleUseId", code: "duplicate_identifier" })],
    });
  });

  test("a displayId collision names displayId, not singleUseId", async () => {
    mockTransaction.mockRejectedValueOnce(adapterUniqueError('"displayId"'));

    const outcome = await createScopedResponse(createInput({ displayId: "cldp1" }));

    expect(outcome).toEqual({
      ok: false,
      issues: [expect.objectContaining({ name: "displayId", code: "duplicate_identifier" })],
    });
  });

  /**
   * The scoped `where` carries `survey: { workspaceId }`, so P2025 means the row is gone or was never
   * this caller's — the same fact a pre-flight rejection establishes, and it has to answer the same
   * 403. `mapV3ThrownError` does not map raw Prisma errors, so without this translation the caller
   * got a 500 instead of the 403 the scoped update's own comment promises.
   */
  test("P2025 from the scoped update becomes the not-found the 403 is rendered from", async () => {
    mockTransaction.mockRejectedValueOnce(knownRequestError("gone", "P2025"));

    await expect(
      updateScopedResponse({
        responseId: "clrs000000000000000000001",
        workspaceId: survey.workspaceId,
        survey,
        patch: { finished: true },
      })
    ).rejects.toThrow(ResourceNotFoundError);
  });

  test("the same translation applies to a create that loses its survey", async () => {
    mockTransaction.mockRejectedValueOnce(knownRequestError("gone", "P2025"));

    await expect(createScopedResponse(createInput())).rejects.toThrow(ResourceNotFoundError);
  });

  /** Anything that is neither a recognised race nor a scoped miss is still a real failure. */
  test("an unrelated Prisma error is rethrown rather than reported as a caller mistake", async () => {
    mockTransaction.mockRejectedValueOnce(knownRequestError("fk violated", "P2003"));

    await expect(
      updateScopedResponse({
        responseId: "clrs000000000000000000001",
        workspaceId: survey.workspaceId,
        survey,
        patch: { finished: true },
      })
    ).rejects.toThrow("fk violated");
  });

  /** Duplicates in a patch are redundant, not an error — the join table's PK says otherwise. */
  test("a repeated tag id is deduplicated before the join rows are written", async () => {
    const tx = runTx(txStub({ tag: { findMany: vi.fn().mockResolvedValue([{ id: "cltg1" }]) } }));

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { tagIds: ["cltg1", "cltg1", "cltg1"] },
    });

    expect(tx.response.update.mock.calls[0][0].data.tags).toEqual({
      deleteMany: {},
      create: [{ tag: { connect: { id: "cltg1", workspaceId: survey.workspaceId } } }],
    });
  });
});

describe("dispatchV3ResponsePipeline", () => {
  /**
   * The row is already committed. A 500 here tells a caller its write failed when it did not, and the
   * retry that follows creates a second response — a missed webhook is recoverable, a duplicated
   * submission is not. `sendToPipeline` rethrows, so this has to be caught somewhere.
   */
  test("a queueing failure does not fail the request", async () => {
    mockSendToPipeline.mockRejectedValue(new Error("redis down"));

    await expect(
      dispatchV3ResponsePipeline({
        event: "responseCreated",
        workspaceId: "clws000000000000000000001",
        surveyId: survey.id,
        response: readbackRow(),
        alsoFinished: false,
      })
    ).resolves.toBeUndefined();

    expect(mockLoggerError).toHaveBeenCalled();
  });

  test("a failed first event does not stop the finish event", async () => {
    mockSendToPipeline.mockRejectedValueOnce(new Error("redis down")).mockResolvedValueOnce(undefined);

    await dispatchV3ResponsePipeline({
      event: "responseCreated",
      workspaceId: "clws000000000000000000001",
      surveyId: survey.id,
      response: readbackRow(),
      alsoFinished: true,
    });

    expect(mockSendToPipeline).toHaveBeenCalledTimes(2);
    expect(mockSendToPipeline.mock.calls[1][0].event).toBe("responseFinished");
  });

  test("a partial response emits one event", async () => {
    mockSendToPipeline.mockResolvedValue(undefined);

    await dispatchV3ResponsePipeline({
      event: "responseUpdated",
      workspaceId: "clws000000000000000000001",
      surveyId: survey.id,
      response: readbackRow(),
      alsoFinished: false,
    });

    expect(mockSendToPipeline).toHaveBeenCalledTimes(1);
  });
});

describe("toV3PipelineResponse", () => {
  /**
   * The guard for the defect a live create exposed. `enqueueResponsePipeline` parses its payload
   * against `ZResponse` in-request, and the stored row's `tags` are join rows while `contact` carries
   * an attribute row. Handing the raw row over throws inside `sendToPipeline` — and because dispatch
   * is deliberately non-fatal, the create still answered 201 while no webhook, integration,
   * follow-up or Hub ingestion ran, with nothing in the reply to say so.
   */
  test("the payload parses against the schema the queue validates with", () => {
    const parsed = ZResponse.safeParse(toV3PipelineResponse(readbackRow()));

    expect(parsed.error?.issues).toBeUndefined();
    expect(parsed.success).toBe(true);
  });

  /** A legacy answer `PATCH` keeps must not make the whole payload unqueueable. */
  test("a legacy-shaped answer is left out of the payload, and the rest still parses", () => {
    const payload = toV3PipelineResponse(
      readbackRow({ data: { q1: "hi", plan: "enterprise", q2: null, q3: [1, 2] } })
    );

    // Filtered by value shape only: a hidden-field value (`plan`) still reaches the pipeline.
    expect(payload.data).toEqual({ q1: "hi", plan: "enterprise" });
    expect(ZResponse.safeParse(payload).success).toBe(true);
  });

  test.each([null, "lowQuality"] as const)("the outcome %s is carried, never dropped", (outcome) => {
    const payload = toV3PipelineResponse(readbackRow({ outcome }));

    expect(payload.outcome).toBe(outcome);
    expect(ZResponse.parse(payload).outcome).toBe(outcome);
  });

  test("join rows are flattened to the tag itself", () => {
    expect(toV3PipelineResponse(readbackRow()).tags).toEqual([
      expect.objectContaining({ id: "cltg000000000000000000001", name: "tag-a" }),
    ]);
  });

  test("the contact carries its userId from the snapshot taken at create time", () => {
    expect(toV3PipelineResponse(readbackRow()).contact).toEqual({
      id: "clct000000000000000000001",
      userId: "user-42",
    });
  });

  test("an anonymous response still parses", () => {
    const row = readbackRow({ contact: null, contactAttributes: null, tags: [] });

    expect(ZResponse.safeParse(toV3PipelineResponse(row)).success).toBe(true);
  });
});
