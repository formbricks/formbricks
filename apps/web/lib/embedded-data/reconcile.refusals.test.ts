import {
  SURVEY_ID,
  desiredPlan,
  desiredScore,
  localField,
  sharedDesired,
  sharedLink,
} from "./__mocks__/reconcile-setup";
import { describe, expect, test, vi } from "vitest";
import { type TDesiredEmbeddedField } from "@formbricks/types/embedded-data-mapping";
import { assertNewReleaseWorkEnabled } from "@/lib/upgrade/compatibility";
import { assertLinkableEmbeddedFields, reconcileEmbeddedData } from "./reconcile";

/**
 * The two checks that run before anything is written, against a stub transaction.
 *
 * They are the reconcile's only reads, and both exist to turn a payload the database would reject
 * — or worse, accept — into a 400 naming the field. The integration suite proves they hold against
 * real rows; this proves each refusal fires, and that the reads that back them are workspace-scoped.
 */
describe("reconcileEmbeddedData refusals", () => {
  const WORKSPACE_ID = "ws_1";

  /** Just enough of a transaction client for the guards; nothing here should reach a write. */
  const stubTx = (sharedRows: { id: string; key: string | null; source: string }[]) => ({
    $executeRaw: vi.fn(),
    survey: { update: vi.fn().mockResolvedValue({}) },
    surveyEmbeddedData: {
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
    embeddedData: {
      findMany: vi.fn().mockResolvedValue(sharedRows),
      create: vi.fn().mockResolvedValue({ id: "ed_new" }),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
    },
  });

  /** The desired shape as the payload spells it: a definition paired with the link addressing it. */
  const asLinked = (desired: TDesiredEmbeddedField) => ({
    field: {
      id: desired.embeddedDataId,
      key: desired.key,
      name: desired.name,
      source: desired.source,
      dataType: desired.dataType,
      defaultValue: desired.defaultValue,
      locked: desired.locked,
    },
    link: { storageKey: desired.storageKey },
  });

  const reconcile = (tx: ReturnType<typeof stubTx>, desired: TDesiredEmbeddedField[]): Promise<void> =>
    reconcileEmbeddedData(tx as unknown as Parameters<typeof reconcileEmbeddedData>[0], {
      surveyId: SURVEY_ID,
      workspaceId: WORKSPACE_ID,
      patch: { embeddedFields: desired.map(asLinked) },
    });

  test("refuses a reserved field, which is a code catalog and never a row", async () => {
    const tx = stubTx([]);
    await expect(reconcile(tx, [{ ...desiredPlan, source: "reserved" }])).rejects.toThrow(
      "Reserved fields are a code catalog and cannot be stored: plan"
    );
    expect(tx.embeddedData.create).not.toHaveBeenCalled();
  });

  test("refuses a shared entry that does not name the row it links", async () => {
    // Treating it as local instead would silently fork a private copy of a library field.
    const tx = stubTx([]);
    await expect(reconcile(tx, [{ ...desiredPlan, key: "plan" }])).rejects.toThrow(
      "Shared embedded data field is missing its id: plan"
    );
    expect(tx.embeddedData.create).not.toHaveBeenCalled();
  });

  test("refuses a link to a row this workspace does not have", async () => {
    const tx = stubTx([]);
    await expect(reconcile(tx, [sharedDesired(desiredPlan, "ed_gone", "plan")])).rejects.toThrow(
      "Unknown shared embedded data field: plan"
    );
    // Scoped, so a row in another workspace reads as absent rather than as linkable.
    expect(tx.embeddedData.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: ["ed_gone"] }, workspaceId: WORKSPACE_ID } })
    );
  });

  test("refuses a link to a local row, which belongs to one survey", async () => {
    const tx = stubTx([{ id: "ed_local", key: null, source: "ingested" }]);
    await expect(reconcile(tx, [sharedDesired(desiredPlan, "ed_local", "plan")])).rejects.toThrow(
      "Unknown shared embedded data field: plan"
    );
  });

  test("refuses a link to a library field of the other source", async () => {
    // The value would be resolved out of the wrong half of the response.
    const tx = stubTx([{ id: "ed_shared", key: "plan", source: "computed" }]);
    await expect(reconcile(tx, [sharedDesired(desiredPlan, "ed_shared", "plan")])).rejects.toThrow(
      "Shared embedded data field plan is computed, not ingested"
    );
  });

  test("links a valid shared entry without writing a definition", async () => {
    const tx = stubTx([{ id: "ed_shared", key: "plan", source: "ingested" }]);
    await reconcile(tx, [sharedDesired(desiredPlan, "ed_shared", "plan")]);

    expect(tx.embeddedData.create).not.toHaveBeenCalled();
    expect(tx.surveyEmbeddedData.create).toHaveBeenCalledWith({
      data: {
        surveyId: SURVEY_ID,
        workspaceId: WORKSPACE_ID,
        embeddedDataId: "ed_shared",
        storageKey: "plan",
        order: 0,
      },
    });
  });

  test("writes a local definition's new type, default and lock under the same address", async () => {
    const tx = stubTx([]);
    tx.surveyEmbeddedData.findMany.mockResolvedValue([
      {
        id: "link_ed_plan",
        storageKey: "plan",
        order: 0,
        embeddedData: {
          id: "ed_plan",
          surveyId: SURVEY_ID,
          key: null,
          name: "plan",
          source: "ingested",
          dataType: "string",
          defaultValue: null,
          locked: false,
        },
      },
    ]);

    await reconcile(tx, [
      { ...desiredPlan, dataType: "number", defaultValue: 7, locked: true, name: "plan" },
    ]);

    // An edit in place: the address never moves, so every response already stored under it keeps
    // resolving. `locked` rides along, which is the whole point of the typed payload.
    expect(tx.embeddedData.updateMany).toHaveBeenCalledWith({
      where: { id: "ed_plan", surveyId: SURVEY_ID },
      data: { name: "plan", dataType: "number", defaultValue: 7, locked: true },
    });
    expect(tx.surveyEmbeddedData.create).not.toHaveBeenCalled();
    expect(tx.surveyEmbeddedData.deleteMany).not.toHaveBeenCalled();
  });

  test("projects an intentionally empty field set into both legacy columns in the same transaction", async () => {
    const tx = stubTx([]);
    const current = localField(desiredPlan, "ed_plan");
    tx.surveyEmbeddedData.findMany.mockResolvedValue([
      { id: current.linkId, ...current, embeddedData: current.field },
    ]);
    await reconcile(tx, []);
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: SURVEY_ID, workspaceId: WORKSPACE_ID },
      data: { variables: [], hiddenFields: { enabled: false, fieldIds: [] } },
    });
  });

  test("preserves legacy-only columns on a zero-row save without resurrecting fields", async () => {
    const tx = stubTx([]);
    await reconcile(tx, []);
    expect(tx.survey.update).not.toHaveBeenCalled();
    expect(tx.embeddedData.create).not.toHaveBeenCalled();
  });

  test.each(["legacy", "v2"])(
    "allows unchanged shared links in a %s save before activation",
    async (carrier) => {
      vi.mocked(assertNewReleaseWorkEnabled).mockRejectedValue(new Error("not activated"));
      const current = sharedLink(desiredPlan, "shared", "plan");
      const tx = stubTx([{ ...current.field, source: "ingested" }]);
      tx.surveyEmbeddedData.findMany.mockResolvedValue([
        { id: current.linkId, ...current, embeddedData: current.field },
      ]);
      if (carrier === "v2") await reconcile(tx, [sharedDesired(desiredPlan, "shared", "plan")]);
      else
        await reconcileEmbeddedData(tx as never, {
          surveyId: SURVEY_ID,
          workspaceId: WORKSPACE_ID,
          patch: {},
        });
      expect(assertNewReleaseWorkEnabled).not.toHaveBeenCalled();
      expect(tx.surveyEmbeddedData.create).not.toHaveBeenCalled();
    }
  );

  test("refuses a newly attached shared field before activation", async () => {
    vi.mocked(assertNewReleaseWorkEnabled).mockRejectedValue(new Error("not activated"));
    const tx = stubTx([]);
    await expect(reconcile(tx, [sharedDesired(desiredPlan, "new", "plan")])).rejects.toThrow("not activated");
    expect(tx.survey.update).not.toHaveBeenCalled();
  });

  test("projects computed and ingested fields for overlapping 6.0 readers", async () => {
    const tx = stubTx([]);
    await reconcile(tx, [desiredScore, desiredPlan]);
    expect(tx.$executeRaw).toHaveBeenCalledOnce();
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.embeddedData.create.mock.invocationCallOrder[0]
    );
    expect(tx.survey.update).toHaveBeenCalledWith({
      where: { id: SURVEY_ID, workspaceId: WORKSPACE_ID },
      data: {
        variables: [{ id: "var_score", name: "score", type: "number", value: 0 }],
        hiddenFields: { enabled: true, fieldIds: ["plan"] },
      },
    });
  });

  test("refuses two fields at one address before it writes either", async () => {
    const tx = stubTx([]);
    await expect(reconcile(tx, [desiredPlan, { ...desiredPlan, name: "plan" }])).rejects.toThrow(
      "Duplicate embedded data field: plan"
    );
    expect(tx.embeddedData.create).not.toHaveBeenCalled();
  });
});

/**
 * The library's definition wins over the payload's claim about it.
 *
 * `buildReconcilePlan` never writes a row this survey does not own, so a wrong `dataType` on a
 * shared entry cannot reach the library. It can reach the **legacy columns**, which
 * `toLegacyEmbeddedFields` derives from these same entries and `updateSurveyInternal` does write —
 * so without this a survey could store `variables` describing a shared field differently from the
 * row beside it, which is the drift the derivation exists to prevent.
 */
describe("assertLinkableEmbeddedFields canonicalizes shared entries", () => {
  const WORKSPACE_ID = "ws_1";
  const row = {
    id: "ed_shared",
    key: "plan_tier",
    source: "ingested" as const,
    name: "Plan tier",
    dataType: "number" as const,
    defaultValue: 7,
    locked: true,
  };

  const stubTx = (rows: (typeof row)[]) =>
    ({ embeddedData: { findMany: vi.fn().mockResolvedValue(rows) } }) as unknown as Parameters<
      typeof assertLinkableEmbeddedFields
    >[0];

  test("replaces the payload's definition with the row's", async () => {
    // Every field of the claim is wrong on purpose, and none of it survives.
    const lying: TDesiredEmbeddedField = {
      ...desiredPlan,
      storageKey: "plan",
      key: "not_the_rows_key",
      name: "Not the row's name",
      dataType: "string",
      defaultValue: "made up",
      locked: false,
      embeddedDataId: "ed_shared",
    };

    const [canonical] = await assertLinkableEmbeddedFields(stubTx([row]), {
      workspaceId: WORKSPACE_ID,
      desired: [lying],
    });

    expect(canonical).toStrictEqual({
      // The address stays the survey's: it is where THIS survey reads the value.
      storageKey: "plan",
      source: "ingested",
      embeddedDataId: "ed_shared",
      key: "plan_tier",
      name: "Plan tier",
      dataType: "number",
      defaultValue: 7,
      locked: true,
    });
  });

  test("leaves a local entry exactly as declared", async () => {
    // A local field has no library row to be canonical; its definition is the payload's to set.
    const local: TDesiredEmbeddedField = { ...desiredPlan, name: "My own field" };

    expect(
      await assertLinkableEmbeddedFields(stubTx([]), { workspaceId: WORKSPACE_ID, desired: [local] })
    ).toStrictEqual([local]);
  });
});
