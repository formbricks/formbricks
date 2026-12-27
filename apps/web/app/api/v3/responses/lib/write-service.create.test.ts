import {
  createInput,
  knownRequestError,
  mockEnqueueReplacedSignatures,
  mockEvaluateQuotas,
  mockLoadQuotaContext,
  mockTransaction,
  runTx,
  survey,
  txStub,
} from "./__mocks__/write-service-setup";
import { describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { type TV3WriteReadbackRow, createScopedResponse, updateScopedResponse } from "./write-service";

describe("createScopedResponse — what actually reaches Prisma", () => {
  test("a link survey's response is stored under its Survey link", async () => {
    const tx = runTx(txStub({ distribution: { findFirst: vi.fn().mockResolvedValue({ id: "cldist1" }) } }));

    await createScopedResponse(createInput());

    expect(tx.response.create.mock.calls[0][0].data.distribution).toEqual({ connect: { id: "cldist1" } });
  });

  test("tags are written as join rows in the same transaction", async () => {
    const tx = runTx(txStub({ tag: { findMany: vi.fn().mockResolvedValue([{ id: "cltg1" }]) } }));

    const outcome = await createScopedResponse(createInput({ tagIds: ["cltg1"] }));

    expect(outcome).toEqual({ ok: true, responseId: "clrs1" });
    expect(tx.response.create.mock.calls[0][0].data.tags).toEqual({
      create: [{ tag: { connect: { id: "cltg1", workspaceId: survey.workspaceId } } }],
    });
  });

  /**
   * Every reference is connected by scope, not by id alone (ENG-2861). The pre-flight checks already
   * refuse a foreign reference with a 422, so these assertions are about the second layer: the write
   * itself re-states the tenant predicate, so a reference that stops matching between check and write
   * cannot attach, and the guarantee survives someone moving or dropping the checks. Verified against
   * a real database separately — a foreign scope raises P2025 and leaves no row.
   *
   * `display` is scoped by survey and by `response: null`, not by workspace: Display carries no
   * `workspaceId`, and workspace-only scoping loses the cross-survey check ENG-825 was about and the
   * reuse check behind ENG-827 / ENG-1923.
   */
  // A contact of any workspace on the survey workspace's contact directory, never one of another directory.
  test("the contact lookup and connect carry the workspace's directory, not just the id", async () => {
    const findFirst = vi.fn().mockResolvedValue({ id: "clct1", attributes: [] });
    const tx = runTx(txStub({ contact: { findFirst } }));

    await createScopedResponse(createInput({ contactId: "clct1" }));

    const directoryScope = { directory: { workspaces: { some: { id: survey.workspaceId } } } };
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "clct1", ...directoryScope } })
    );
    expect(tx.response.create.mock.calls[0][0].data.contact).toEqual({
      connect: { id: "clct1", ...directoryScope },
    });
  });

  test("the display connect carries the survey and refuses one already claimed", async () => {
    const tx = runTx(
      txStub({ display: { findFirst: vi.fn().mockResolvedValue({ id: "cldp1", responseId: null }) } })
    );

    await createScopedResponse(createInput({ displayId: "cldp1" }));

    expect(tx.response.create.mock.calls[0][0].data.display).toEqual({
      connect: { id: "cldp1", surveyId: survey.id, response: null },
    });
  });

  test("no tags means no tags key at all, rather than an empty create", async () => {
    const tx = runTx(txStub());

    await createScopedResponse(createInput());

    expect(tx.response.create.mock.calls[0][0].data.tags).toBeUndefined();
  });

  /** The reference checks run inside the transaction, against the snapshot the write will use. */
  test("a contact outside the workspace stops the write before it happens", async () => {
    const tx = runTx(txStub({ contact: { findFirst: vi.fn().mockResolvedValue(null) } }));

    const outcome = await createScopedResponse(createInput({ contactId: "clct000000000000000000009" }));

    expect(outcome).toEqual({
      ok: false,
      issues: [expect.objectContaining({ name: "contactId", code: "invalid_reference" })],
    });
    expect(tx.response.create).not.toHaveBeenCalled();
  });

  test("a display already backing another response is refused", async () => {
    const tx = runTx(
      txStub({
        display: { findFirst: vi.fn().mockResolvedValue({ id: "cldp1", response: { id: "other" } }) },
      })
    );

    const outcome = await createScopedResponse(createInput({ displayId: "cldp1" }));

    expect(outcome.ok).toBe(false);
    expect(tx.response.create).not.toHaveBeenCalled();
  });

  test("a single-use id already used on this survey is refused", async () => {
    const tx = txStub();
    tx.response.findFirst.mockResolvedValueOnce({ id: "clrs-existing" });
    runTx(tx);

    const outcome = await createScopedResponse(createInput({ singleUseId: "su-1" }));

    expect(outcome).toEqual({
      ok: false,
      issues: [expect.objectContaining({ name: "singleUseId", code: "duplicate_identifier" })],
    });
  });

  test("every unresolvable tag id is reported, not just the first", async () => {
    runTx(txStub({ tag: { findMany: vi.fn().mockResolvedValue([{ id: "cltg1" }]) } }));

    const outcome = await createScopedResponse(createInput({ tagIds: ["cltg1", "cltg2", "cltg3"] }));

    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.issues.map((i) => i.identifier)).toEqual(["cltg2", "cltg3"]);
  });

  /** Quotas resolve `reserved` operands off the persisted row, so they run after it exists. */
  test("quota definitions are read before the transaction opens and handed to the evaluator (ENG-3285)", async () => {
    const quotaContext = { quotas: [], survey: { id: survey.id } };
    mockLoadQuotaContext.mockResolvedValueOnce(quotaContext);
    runTx(txStub());

    await createScopedResponse(createInput());

    expect(mockLoadQuotaContext).toHaveBeenCalledWith(survey.id);
    expect(mockLoadQuotaContext.mock.invocationCallOrder[0]).toBeLessThan(
      mockTransaction.mock.invocationCallOrder[0]
    );
    expect(mockEvaluateQuotas).toHaveBeenCalledWith(expect.objectContaining({ quotaContext }));
  });

  test("quota evaluation gets the row as persisted, not the request body", async () => {
    const tx = txStub();
    tx.response.create.mockResolvedValueOnce({
      id: "clrs1",
      finished: true,
      data: { q1: "x" },
      variables: {},
    });
    runTx(tx);

    await createScopedResponse(createInput({ finished: false }));

    expect(mockEvaluateQuotas).toHaveBeenCalledWith(
      expect.objectContaining({ responseFinished: true, responseId: "clrs1" })
    );
  });

  /**
   * The select's shape was guarded; passing it on was not. Dropping the `response:` argument from
   * both call sites left the suite green, because `response` is optional on the evaluator — and with
   * it absent every `reserved` operand resolves unset, which is the exact failure the wide select
   * exists to prevent. Assert the row arrives, not just that it was selected.
   */
  test("the persisted row is handed to the evaluator, not just selected", async () => {
    const tx = txStub();
    tx.response.create.mockResolvedValueOnce({
      id: "clrs1",
      surveyId: "clsv1",
      finished: true,
      data: { q1: "x" },
      variables: {},
      meta: { country: "PT" },
      ttc: { _total: 1200 },
    });
    runTx(tx);

    await createScopedResponse(createInput({ finished: false }));

    const [call] = mockEvaluateQuotas.mock.calls.at(-1) ?? [];
    expect(call?.response).toEqual(
      expect.objectContaining({ id: "clrs1", meta: { country: "PT" }, ttc: { _total: 1200 } })
    );
  });

  /**
   * The columns are the behaviour here, not an implementation detail: `reserved` operands resolve
   * through accessors that read `meta.*`, `ttc` and the timestamps off this row, and each one is
   * wrapped in a `try`/`catch` answering `undefined`. Selected down to four columns the write does
   * not fail — every reserved operand just reads as unset, so a quota on `country` or `browser`
   * silently counts nothing on the v3 path while it still counts on v1 and v2.
   */
  test("the written row is selected with the columns reserved quota operands read", async () => {
    const tx = txStub();
    runTx(tx);

    await createScopedResponse(createInput({}));

    const select = tx.response.create.mock.calls[0][0].select;
    for (const column of ["meta", "ttc", "createdAt", "updatedAt", "language", "surveyId"]) {
      expect(select).toHaveProperty(column, true);
    }
  });
});

describe("updateScopedResponse — replaced Signature images (ENG-6810)", () => {
  const oldImage = "/storage/ws/private/surveys/svy/elements/sig/signature--fid--old.png";

  test("queues the cleanup in the transaction, after the write, from the stored to the written data", async () => {
    const tx = runTx(
      txStub({
        response: {
          findFirst: vi.fn().mockResolvedValue({ data: { sig: oldImage } }),
          update: vi
            .fn()
            .mockResolvedValue({ id: "clrs1", finished: false, data: { sig: "" }, variables: {} }),
        },
      })
    );

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { data: { sig: "" } },
    });

    // Read scoped by workspace, never by id alone.
    expect(tx.response.findFirst).toHaveBeenCalledWith({
      where: { id: "clrs1", survey: { workspaceId: survey.workspaceId } },
      select: { data: true, calBookings: true, meta: true },
    });
    expect(mockEnqueueReplacedSignatures).toHaveBeenCalledExactlyOnceWith(
      tx,
      { surveyId: survey.id, previousData: { sig: oldImage }, nextData: { sig: "" } },
      { bestEffort: false }
    );
    expect(tx.response.update.mock.invocationCallOrder[0]).toBeLessThan(
      mockEnqueueReplacedSignatures.mock.invocationCallOrder[0]
    );
  });

  describe("Cal booking details", () => {
    const stored = { sig: { status: "booked", uid: "bk_1" }, other: { status: "booked", uid: "bk_2" } };
    const patchWith = async (data: Record<string, string>) => {
      const update = vi
        .fn<(args: { data: Record<string, unknown> }) => Promise<Partial<TV3WriteReadbackRow>>>()
        .mockResolvedValue({ id: "clrs1", finished: false, data, variables: {} });
      runTx(
        txStub({
          response: {
            findFirst: vi
              .fn()
              .mockResolvedValue({ data: { sig: "booked", other: "booked" }, calBookings: stored }),
            update,
          },
        })
      );
      await updateScopedResponse({
        responseId: "clrs1",
        workspaceId: survey.workspaceId,
        survey,
        patch: { data },
      });
      return update.mock.calls[0][0].data;
    };

    test("a patch that changes a Cal answer away from booked drops its booking", async () => {
      const written = await patchWith({ sig: "", other: "booked" });

      expect(written.calBookings).toEqual({ other: stored.other });
    });

    test("a patch that leaves every booking in place does not write the column", async () => {
      const written = await patchWith({ sig: "booked", other: "booked" });

      expect(written).not.toHaveProperty("calBookings");
    });
  });

  test("queues nothing when the update fails", async () => {
    runTx(
      txStub({
        response: {
          findFirst: vi.fn().mockResolvedValue({ data: { sig: oldImage } }),
          update: vi.fn().mockRejectedValue(knownRequestError("gone", "P2025")),
        },
      })
    );

    await expect(
      updateScopedResponse({
        responseId: "clrs1",
        workspaceId: survey.workspaceId,
        survey,
        patch: { data: { sig: "" } },
      })
    ).rejects.toThrow(ResourceNotFoundError);

    expect(mockEnqueueReplacedSignatures).not.toHaveBeenCalled();
  });

  test("neither reads the stored data nor queues anything for a patch with no data", async () => {
    const tx = runTx(txStub());

    await updateScopedResponse({
      responseId: "clrs1",
      workspaceId: survey.workspaceId,
      survey,
      patch: { finished: true },
    });

    expect(tx.response.findFirst).not.toHaveBeenCalled();
    expect(mockEnqueueReplacedSignatures).not.toHaveBeenCalled();
  });
});
