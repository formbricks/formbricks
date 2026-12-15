import { describe, expect, test } from "vitest";
import type { TaxonomyFieldOption } from "@/modules/hub/types";
import { computeGate, pendingEmbeddingsForFields } from "./gate";

const field = (recordCount: number, embeddingCount: number): TaxonomyFieldOption => ({
  tenant_id: "d",
  source_type: "survey",
  source_id: "s",
  field_id: "q1",
  record_count: recordCount,
  embedding_count: embeddingCount,
});

const ready = { hasDirectories: true, isLoading: false, isError: false, unavailable: false };

describe("computeGate", () => {
  test("admits generation at 200 eligible originals even with no embeddings", () => {
    const result = computeGate({ ...ready, fields: [field(200, 0)] });
    expect(result.gateVariant).toBeNull();
    expect(result.totalOpenTextRecords).toBe(200);
    expect(result.showEarlyTreeNote).toBe(true);
  });

  test("keeps 199 originals below the gate even when embedding counts are larger", () => {
    const result = computeGate({ ...ready, fields: [field(199, 999)] });
    expect(result.gateVariant).toBe("insufficient");
    expect(result.showEarlyTreeNote).toBe(false);
  });

  test("retains a live tree after eligibility falls below the generation threshold", () => {
    const result = computeGate({ ...ready, hasActiveTree: true, fields: [field(10, 0)] });
    expect(result.gateVariant).toBeNull();
    expect(result.showEarlyTreeNote).toBe(true);
  });

  test("shows the early-tree note below 750 originals and removes it at 750", () => {
    expect(computeGate({ ...ready, fields: [field(749, 0)] }).showEarlyTreeNote).toBe(true);
    expect(computeGate({ ...ready, fields: [field(750, 0)] }).showEarlyTreeNote).toBe(false);
  });

  test("does not evaluate while loading, errored, unavailable or without a dataset", () => {
    const fields = [field(10, 0)];
    for (const state of [
      { isLoading: true },
      { isError: true },
      { unavailable: true },
      { hasDirectories: false },
    ]) {
      const result = computeGate({ ...ready, ...state, fields });
      expect(result.gateVariant).toBeNull();
      expect(result.showEarlyTreeNote).toBe(false);
    }
  });

  test("sums disjoint source-field originals before applying the 200 threshold", () => {
    const result = computeGate({ ...ready, fields: [field(100, 0), field(100, 0)] });
    expect(result.totalOpenTextRecords).toBe(200);
    expect(result.gateVariant).toBeNull();
  });
});

describe("pendingEmbeddingsForFields", () => {
  test("never returns a negative pending count", () => {
    expect(pendingEmbeddingsForFields([field(100, 120)])).toBe(0);
  });
});
