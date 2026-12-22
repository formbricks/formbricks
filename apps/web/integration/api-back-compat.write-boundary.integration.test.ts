import {
  BLOCKS,
  VARIABLE_ID,
  expectNoDrift,
  patchOutcome,
  readAsLegacyApi,
  seedSurvey,
} from "./__mocks__/api-back-compat-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { patchV3Survey } from "@/app/api/v3/surveys/patch-entry";
import { V3SurveyArchivedError } from "@/app/api/v3/surveys/patch-write-outcomes";
import { createSurvey, updateSurvey, updateSurveyDraft } from "@/lib/survey/service";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";

// What the v1 management route resolves for its API key. These creates carry no segment, so the
// targeting check never reads it.
const API_KEY_ACTOR: TSurveyActorContext = { enforced: true, kind: "apiKey" };

/**
 * The same grandfathering, proven at the v1 / v2 write boundary rather than v3's.
 *
 * `PUT /api/v1/management/surveys/{id}` and the v2 equivalent both land in `updateSurvey`, whose
 * guard (`lib/survey/service.ts`, the `assertNoReservedNewDeclaredFieldNames` call) is a second call
 * site of the same function v3 uses. Shared code is not shared coverage: the two sites build
 * `existing` differently — v3 from the current survey and the patch *document*, this one from the
 * current survey and the *whole* replacement survey — and a PUT replaces rather than merges, so a
 * key the caller omits is a removal here and a no-op there. That difference is exactly what decides
 * whether a legacy integration's every-field PUT keeps working, so it gets its own tests.
 */
const putOutcome = async (
  survey: TSurvey,
  patch: Partial<TSurvey>
): Promise<"accepted" | { refused: string }> => {
  // `embeddedFields` is dropped for the same reason the route drops it: `ZSurveyUpdateInput` never
  // outputs the key, so what a v1 PUT hands `updateSurvey` is the legacy columns and nothing else. Leaving
  // it on would put every test below on the V2 carrier and stop testing this boundary at all.
  const { embeddedFields: _embeddedFields, ...legacyPut } = { ...survey, ...patch };
  try {
    await updateSurvey(legacyPut);
    return "accepted";
  } catch (error) {
    // The guard throws InvalidInputError, which `handleApiError` maps to a 400 for both APIs.
    return { refused: (error as Error).name };
  }
};

describe("grandfathering at the v1 / v2 write boundary (updateSurvey)", () => {
  test("a full PUT that resends a grandfathered reserved name is accepted", async () => {
    // The case every legacy integration hits: read the survey, change something unrelated, PUT it
    // all back. `url` is reserved, and re-sending it must not fail.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(await putOutcome(survey, { name: "Renamed via PUT" })).toBe("accepted");

    const served = await readAsLegacyApi(survey.id);
    expect(served.hiddenFields.fieldIds).toEqual(["url"]);
    await expectNoDrift(survey.id);
  });

  test("a PUT that adds a conforming field beside a grandfathered one is accepted", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: ["url", "new_field"] } })
    ).toBe("accepted");
    await expectNoDrift(survey.id);
  });

  test("a PUT that adds a NEW reserved name is refused", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: ["url", "country"] } })
    ).toEqual({ refused: "InvalidInputError" });
  });

  test("a PUT that adds a NEW camelCase field is refused", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: ["url", "firstName"] } })
    ).toEqual({ refused: "InvalidInputError" });
  });

  test("a PUT that omits a grandfathered field removes it, and it cannot be PUT back", async () => {
    // The PUT-specific shape of "removal spends the reprieve": omission is removal on this path,
    // so an integration that rebuilds the field list can lose a reserved name it cannot restore.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: [] } })).toBe("accepted");

    const afterRemoval = await readAsLegacyApi(survey.id);
    expect(afterRemoval.hiddenFields.fieldIds).toEqual([]);

    expect(await putOutcome(afterRemoval, { hiddenFields: { enabled: true, fieldIds: ["url"] } })).toEqual({
      refused: "InvalidInputError",
    });
  });

  test("a PUT keeps the rows in step, so v1 never serves a stale field list", async () => {
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: ["plan", "tier"] } })).toBe(
      "accepted"
    );

    const served = await readAsLegacyApi(survey.id);
    expect(served.hiddenFields.fieldIds).toEqual(["plan", "tier"]);
    expect(served.variables).toHaveLength(1);
    await expectNoDrift(survey.id);
  });

  // ENG-2933: the one write this boundary accepted and no other surface did. The reconcile cannot see
  // it — a variable is stored under its cuid, a hidden field under its name — so the name guard is
  // where it is refused, grandfathered exactly like a reserved name.
  test("a PUT that gives a variable an existing hidden field's name is refused", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan"] } });

    expect(
      await putOutcome(survey, { variables: [{ id: VARIABLE_ID, name: "plan", type: "text", value: "" }] })
    ).toEqual({ refused: "InvalidInputError" });

    // Refused before the transaction opened: nothing was written.
    expect((await readAsLegacyApi(survey.id)).variables).toEqual([]);
  });

  test("a PUT that gives a hidden field an existing variable's name is refused", async () => {
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
    });

    expect(await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: ["score"] } })).toEqual({
      refused: "InvalidInputError",
    });
  });

  test("a full PUT that resends a clash the survey already holds is accepted", async () => {
    // The 46 production surveys: written straight into the columns before any surface checked. Their
    // read-modify-write PUT resends both sides and must keep working.
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "first_name", type: "text", value: "" }],
      hiddenFields: { enabled: true, fieldIds: ["first_name"] },
    });

    expect(await putOutcome(survey, { name: "Renamed via PUT" })).toBe("accepted");

    const served = await readAsLegacyApi(survey.id);
    expect(served.variables.map((variable) => variable.name)).toEqual(["first_name"]);
    expect(served.hiddenFields.fieldIds).toEqual(["first_name"]);
    await expectNoDrift(survey.id);
  });

  test("a grandfathered clash does not license a new one", async () => {
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "first_name", type: "text", value: "" }],
      hiddenFields: { enabled: true, fieldIds: ["first_name", "plan"] },
    });

    expect(
      await putOutcome(survey, {
        variables: [
          ...survey.variables,
          { id: "clvar123456789012345678903", name: "plan", type: "text", value: "" },
        ],
      })
    ).toEqual({ refused: "InvalidInputError" });
  });
});

// ENG-3142: element ids and hidden field names key the same `response.data`, and the answer always
// wins it — so a hidden field under an element's id can never hold a value. The editor and v3 refuse
// it; these pin v1, grandfathered like the variable clash above.
describe("a hidden field under an element's id, at the v1 / v2 write boundary", () => {
  const ELEMENT_ID = BLOCKS[0].elements[0].id;

  test("a PUT that gives a hidden field an element's id is refused", async () => {
    const survey = await seedSurvey();

    expect(await putOutcome(survey, { hiddenFields: { enabled: true, fieldIds: [ELEMENT_ID] } })).toEqual({
      refused: "InvalidInputError",
    });

    // Refused before the transaction opened: nothing was written.
    expect((await readAsLegacyApi(survey.id)).hiddenFields.fieldIds ?? []).toEqual([]);
  });

  test("a PUT that renames an element onto an existing hidden field is refused", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan"] } });
    const renamed = [{ ...BLOCKS[0], elements: [{ ...BLOCKS[0].elements[0], id: "plan" }] }];

    expect(await putOutcome(survey, { blocks: renamed as never })).toEqual({ refused: "InvalidInputError" });
    expect((await readAsLegacyApi(survey.id)).blocks[0].elements[0].id).toBe(ELEMENT_ID);
  });

  test("a draft save that sends empty blocks is still checked against the stored ones", async () => {
    // `updateSurveyInternal` writes `blocks` only when the list is non-empty, so `blocks: []` keeps
    // the stored elements. A PUT cannot send it (`ZSurvey` refuses a survey with no elements), but
    // the draft save skips `ZSurvey` and runs the same guard.
    const survey = await seedSurvey();
    const { embeddedFields: _embeddedFields, ...draft } = {
      ...survey,
      blocks: [],
      hiddenFields: { enabled: true, fieldIds: [ELEMENT_ID] },
    };

    await expect(updateSurveyDraft(draft)).rejects.toMatchObject({ name: "InvalidInputError" });
    expect((await readAsLegacyApi(survey.id)).hiddenFields.fieldIds ?? []).toEqual([]);
  });

  test("a full PUT that resends a clash the survey already holds is accepted", async () => {
    // Seeded past the guard, the way v1 created these before this check existed.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: [ELEMENT_ID] } });

    expect(await putOutcome(survey, { name: "Renamed via PUT" })).toBe("accepted");

    expect((await readAsLegacyApi(survey.id)).hiddenFields.fieldIds).toEqual([ELEMENT_ID]);
    await expectNoDrift(survey.id);
  });

  test("a POST that declares a hidden field under an element's id is refused", async () => {
    const organization = await prisma.organization.create({ data: { name: "Create Org" } });
    const workspace = await prisma.workspace.create({
      data: { name: "Create Workspace", organizationId: organization.id },
    });

    await expect(
      createSurvey(
        workspace.id,
        {
          name: "Created Survey",
          blocks: BLOCKS as never,
          hiddenFields: { enabled: true, fieldIds: [ELEMENT_ID] },
        },
        { creationFacts: { ownerId: null, visibility: "workspace" }, targetingActor: API_KEY_ACTOR }
      )
    ).rejects.toMatchObject({ name: "InvalidInputError" });
    expect(await prisma.survey.count({ where: { workspaceId: workspace.id } })).toBe(0);
  });
});

/**
 * ENG-3228 made `embeddedFields` accepted input on the survey write path. One row per legacy write
 * route, proving that a payload which does not carry it writes exactly what it always wrote — the
 * legacy keys decide the rows, and v1 serves them back in the same shape.
 *
 * The fourth route, the duplicate, needs two workspaces and two libraries to say anything
 * interesting, so its rows live in embedded-data-reconcile.survey-copy.integration.test.ts beside the
 * shared-link cases they exist to contrast with.
 */
describe("no embeddedFields, no change — one row per legacy write route", () => {
  const LEGACY_PAYLOAD = {
    variables: [{ id: VARIABLE_ID, name: "score", type: "number" as const, value: 7 }],
    hiddenFields: { enabled: true, fieldIds: ["plan"] },
  };

  test("POST /api/v1/management/surveys — createSurvey", async () => {
    const organization = await prisma.organization.create({ data: { name: "Create Org" } });
    const workspace = await prisma.workspace.create({
      data: { name: "Create Workspace", organizationId: organization.id },
    });

    const created = await createSurvey(
      workspace.id,
      {
        name: "Created Survey",
        blocks: BLOCKS as never,
        ...LEGACY_PAYLOAD,
      },
      { creationFacts: { ownerId: null, visibility: "workspace" }, targetingActor: API_KEY_ACTOR }
    );

    expect(await readAsLegacyApi(created.id)).toMatchObject(LEGACY_PAYLOAD);
    await expectNoDrift(created.id);
  });

  test("PUT /api/v1/management/surveys/{id} — updateSurvey", async () => {
    const survey = await seedSurvey();

    expect(await putOutcome(survey, LEGACY_PAYLOAD)).toBe("accepted");

    expect(await readAsLegacyApi(survey.id)).toMatchObject(LEGACY_PAYLOAD);
    await expectNoDrift(survey.id);
  });

  test("PATCH /api/v3/.../surveys/{id} — patchV3Survey, the route MCP comes through", async () => {
    const survey = await seedSurvey();

    expect(await patchOutcome(survey, LEGACY_PAYLOAD, "req_backcompat_v3_no_embedded_fields")).toBe(
      "accepted"
    );

    expect(await readAsLegacyApi(survey.id)).toMatchObject(LEGACY_PAYLOAD);
    await expectNoDrift(survey.id);
  });
});

describe("the compare-and-set holds against real Postgres (ENG-3069)", () => {
  // The mocked tests pin the UPDATE's `where`; only a real row shows that a mismatch is a P2025 the
  // re-read then resolves — and that nothing landed. `expectedUpdatedAt` here is the survey as the
  // caller read it, so the pre-flight passes and the UPDATE itself is what refuses.
  test("a write on a survey that moved on since the read is refused as stale, at the write", async () => {
    const stale = await seedSurvey();
    await prisma.survey.update({
      where: { id: stale.id },
      data: { name: "Moved on", updatedAt: new Date(stale.updatedAt.getTime() + 1000) },
    });

    await expect(
      patchV3Survey(
        stale,
        { name: "Late" },
        {
          requestId: "req_cas_stale",
          precondition: {
            expectedUpdatedAt: stale.updatedAt,
          },
        }
      )
    ).rejects.toMatchObject({ name: "V3SurveyStaleError", detectedAt: "write" });

    const row = await prisma.survey.findUniqueOrThrow({ where: { id: stale.id }, select: { name: true } });
    expect(row.name).toBe("Moved on");
  });

  test("a survey archived between the authorized read and the write is refused as archived", async () => {
    const stale = await seedSurvey();
    await prisma.survey.update({ where: { id: stale.id }, data: { archivedAt: new Date() } });

    await expect(
      patchV3Survey(stale, { name: "Late" }, { requestId: "req_cas_archived" })
    ).rejects.toBeInstanceOf(V3SurveyArchivedError);

    const row = await prisma.survey.findUniqueOrThrow({
      where: { id: stale.id },
      select: { name: true, status: true },
    });
    expect(row).toEqual({ name: "Back-compat Survey", status: "draft" });
  });
});
