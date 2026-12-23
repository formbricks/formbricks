import {
  createMockCurrentResponse,
  createMockResponseInput,
  mockResponseId,
} from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { enqueueReplacedSignatureFileCleanup } from "@/modules/storage/lib/replaced-signature-files";
import { lockResponseForUpdate, responseSelection, updateResponse } from "./service";
import { calculateTtcTotal } from "./utils";

describe("responseSelection", () => {
  // The webhook body and the management sample route spread what this select returns, so a column left
  // out of it is a key missing from the payload rather than a `null` (ENG-6780).
  test("selects the outcome", () => {
    expect(responseSelection.outcome).toBe(true);
  });
});

describe("lockResponseForUpdate", () => {
  // The lock mode, the workspace scope and the blocking behavior are proven against Postgres in
  // response-concurrency.integration.test.ts; this covers the binding and the result mapping.
  const lockingTx = (rows: { finished: boolean }[]) => ({ $queryRaw: vi.fn().mockResolvedValue(rows) });

  test("binds the response and its workspace, and returns the finished flag", async () => {
    const tx = lockingTx([{ finished: true }]);

    await expect(
      lockResponseForUpdate(tx as never, { responseId: "response-1", workspaceId: "workspace-1" })
    ).resolves.toEqual({ finished: true });

    const [, ...values] = tx.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    expect(values).toEqual(["response-1", "workspace-1"]);
  });

  test("returns null when the workspace has no such response", async () => {
    await expect(
      lockResponseForUpdate(lockingTx([]) as never, { responseId: "missing", workspaceId: "workspace-1" })
    ).resolves.toBeNull();
  });
});

describe("updateResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("replaced Signature images (ENG-6810)", () => {
    const oldImage = "/storage/ws/private/surveys/survey-123/elements/sig/signature--fid--old.png";

    test("queues the cleanup after the write, against the stored data and the merged data", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage, other: "kept" } });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { sig: "" } }));

      expect(enqueueReplacedSignatureFileCleanup).toHaveBeenCalledExactlyOnceWith(
        prisma,
        { surveyId: "survey-123", previousData: currentResponse.data, nextData: { sig: "", other: "kept" } },
        { bestEffort: true }
      );
      expect(vi.mocked(prisma.response.update).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(enqueueReplacedSignatureFileCleanup).mock.invocationCallOrder[0]
      );
    });

    test("queues on the caller's transaction, where a failure must propagate", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage } });
      const tx = {
        response: {
          findUnique: vi.fn().mockResolvedValue(currentResponse),
          update: vi.fn().mockResolvedValue(currentResponse),
        },
      };

      await updateResponse(mockResponseId, createMockResponseInput({ data: { sig: "" } }), tx as never);

      expect(enqueueReplacedSignatureFileCleanup).toHaveBeenCalledWith(tx, expect.anything(), {
        bestEffort: false,
      });
    });

    test("queues nothing when the update fails", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage } });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(new Error("write failed"));

      await expect(
        updateResponse(mockResponseId, createMockResponseInput({ data: { sig: "" } }))
      ).rejects.toThrow("write failed");

      expect(enqueueReplacedSignatureFileCleanup).not.toHaveBeenCalled();
    });

    test("queues nothing for an update that carries no data", async () => {
      const currentResponse = createMockCurrentResponse({ data: { sig: oldImage } });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, { finished: true });

      expect(enqueueReplacedSignatureFileCleanup).not.toHaveBeenCalled();
    });
  });

  describe("language canonicalization (ENG-1067)", () => {
    test("canonicalizes a legacy language code on update", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ language: "hi" }));

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ language: "hi-IN" }) })
      );
    });

    test("preserves the 'default' sentinel and unresolvable codes", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ language: "default" }));
      expect(prisma.response.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ language: "default" }) })
      );

      await updateResponse(mockResponseId, createMockResponseInput({ language: "123" }));
      expect(prisma.response.update).toHaveBeenLastCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ language: "123" }) })
      );
    });
  });

  /**
   * ENG-1845. The flags are the server's verdict on the incoming data, so they are a separate
   * parameter rather than a key on the client-supplied input — a client could otherwise claim there
   * was nothing to report. On a partial write they union by key: this payload's keys take their new
   * verdict, everything else keeps what it had.
   */
  describe("Embedded Data ingest flags", () => {
    const updateArgs = () => vi.mocked(prisma.response.update).mock.calls[0][0] as { data: unknown };

    test("leaves the stored flags untouched when the caller did not run the contract", async () => {
      const currentResponse = createMockCurrentResponse({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { seats: 12 } }));

      // The authenticated management routes update a response without running the contract, and must
      // not wipe what a client ingest recorded.
      expect(updateArgs().data).not.toHaveProperty("ingestFlags");
    });

    test("persists the flags the contract computed", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { seats: "many" } }), undefined, [
        { key: "seats", reason: "coercion_failed" },
      ]);

      expect(updateArgs().data).toMatchObject({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
    });

    test("clears a stored flag once the same key arrives with a value that coerces", async () => {
      const currentResponse = createMockCurrentResponse({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, createMockResponseInput({ data: { seats: 12 } }), undefined, []);

      // `[]`, not `null`: null stays reserved for "no ingest boundary has written this".
      expect(updateArgs().data).toMatchObject({ ingestFlags: [] });
    });

    test("keeps a stored flag for a key this payload did not write", async () => {
      const currentResponse = createMockCurrentResponse({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(
        mockResponseId,
        createMockResponseInput({ data: { plan: "gold" } }),
        undefined,
        []
      );

      expect(updateArgs().data).toMatchObject({
        ingestFlags: [{ key: "seats", reason: "coercion_failed" }],
      });
    });
  });

  describe("TTC merging behavior", () => {
    test("should merge new TTC with existing TTC from previous blocks", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000, element2: 2000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element3: 3000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000, element2: 2000, element3: 3000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000, element2: 2000, element3: 3000 },
          }),
        })
      );
    });

    test("should preserve existing TTC when no new TTC is provided", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000, element2: 2000 },
      });

      const responseInput = createMockResponseInput({
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000, element2: 2000 },
          }),
        })
      );
    });

    test("should calculate total TTC when response is finished", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000, element2: 2000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element3: 3000 },
        finished: true,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        finished: true,
        ttc: { element1: 1000, element2: 2000, element3: 3000, _total: 6000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(calculateTtcTotal).toHaveBeenCalledWith({
        element1: 1000,
        element2: 2000,
        element3: 3000,
      });
    });

    test("should not calculate total TTC when response is not finished", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element2: 2000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000, element2: 2000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(calculateTtcTotal).not.toHaveBeenCalled();
    });

    test("should handle empty existing TTC", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: {},
      });

      const responseInput = createMockResponseInput({
        ttc: { element1: 1000 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1000 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1000 },
          }),
        })
      );
    });

    test("should overwrite existing element TTC with new value for same element", async () => {
      const currentResponse = createMockCurrentResponse({
        ttc: { element1: 1000 },
      });

      const responseInput = createMockResponseInput({
        ttc: { element1: 1500 },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        ttc: { element1: 1500 },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            ttc: { element1: 1500 },
          }),
        })
      );
    });
  });
});
