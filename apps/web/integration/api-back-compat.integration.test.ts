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
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { patchV3Survey } from "@/app/api/v3/surveys/patch-entry";

describe("what v1 and v2 keep serving for a survey with Embedded Data", () => {
  test("hiddenFields keeps main's { enabled, fieldIds } shape", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan", "utm_source"] } });

    const served = await readAsLegacyApi(survey.id);

    // Order is part of the contract: it is the export column order and the recall picker order.
    expect(served.hiddenFields).toEqual({ enabled: true, fieldIds: ["plan", "utm_source"] });
  });

  test("variables keep main's array-of-objects shape", async () => {
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
    });

    const served = await readAsLegacyApi(survey.id);

    expect(served.variables).toEqual([{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }]);
  });

  test("a survey with no Embedded Data still reports hiddenFields rather than omitting it", async () => {
    const survey = await seedSurvey();

    const served = await readAsLegacyApi(survey.id);

    // An absent key breaks a consumer doing `survey.hiddenFields.fieldIds`, which is why this is
    // asserted rather than left to the schema.
    expect(served.hiddenFields).toBeDefined();
    expect(served.hiddenFields.fieldIds ?? []).toEqual([]);
  });

  test("the raw row relation never leaks into the payload", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan"] } });

    const served = await readAsLegacyApi(survey.id);

    expect(served).not.toHaveProperty("embeddedDataLinks");
  });

  test("what v1 serves and what the rows hold agree after a seed", async () => {
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    await expectNoDrift(survey.id);
  });

  test("a v3 patch moves the rows, and v1 serves what it moved", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan"] } });

    await patchV3Survey(
      survey,
      { hiddenFields: { enabled: true, fieldIds: ["plan", "utm_source"] } },
      { requestId: "req_backcompat_patch_adds" }
    );

    const served = await readAsLegacyApi(survey.id);
    expect(served.hiddenFields.fieldIds).toEqual(["plan", "utm_source"]);
    await expectNoDrift(survey.id);
  });

  test("a v3 patch that removes a field drops it from the v1 payload too", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan", "utm_source"] } });

    await patchV3Survey(
      survey,
      { hiddenFields: { enabled: true, fieldIds: ["plan"] } },
      { requestId: "req_backcompat_patch_removes" }
    );

    const served = await readAsLegacyApi(survey.id);
    expect(served.hiddenFields.fieldIds).toEqual(["plan"]);
    await expectNoDrift(survey.id);
  });

  test("deriving the legacy shape back off the rows reproduces what v1 serves", async () => {
    // The round trip ENG-2404 depends on: the columns are gone, so the served legacy shape and the
    // input adapter have to describe the same fields at the same addresses.
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    const served = await readAsLegacyApi(survey.id);
    const derived = embeddedFieldsFromLegacyInput({
      variables: served.variables,
      hiddenFields: served.hiddenFields,
    });

    expect(derived.map(({ link }) => link.storageKey)).toEqual([VARIABLE_ID, "plan"]);
  });
});

describe("which names a write may newly declare (ENG-1839)", () => {
  test("a survey that already declares a reserved name keeps patching", async () => {
    // `url` names an auto-captured system field. A survey that predates the rule keeps it, and
    // re-sending it unchanged must never fail — this is the case an integrator hits on every write.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["url"] } },
        "req_backcompat_gf_unchanged"
      )
    ).toBe("accepted");
  });

  test("a grandfathered name survives a patch that adds a conforming field beside it", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["url", "new_field"] } },
        "req_backcompat_gf_plus_ok"
      )
    ).toBe("accepted");
  });

  test("a NEW camelCase field is refused, even beside a grandfathered one", async () => {
    // The half most likely to surprise a caller: `firstName` is an ordinary name, and the MCP
    // `patch_survey` tool comes through this same path, so an agent naming a field this way gets a
    // 400 where it would have worked before V1.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["url", "firstName"] } },
        "req_backcompat_new_camel"
      )
    ).toEqual({ refused: ["forbidden_identifier"] });
  });

  test("a NEW reserved name is refused", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["url", "country"] } },
        "req_backcompat_new_reserved"
      )
    ).toEqual({ refused: ["forbidden_identifier"] });
  });

  test("grandfathering is case-insensitive", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["URL"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["url"] } },
        "req_backcompat_gf_case"
      )
    ).toBe("accepted");
  });

  test("removing a grandfathered name spends the reprieve — it cannot be re-added", async () => {
    // The second gotcha, and the one an integration that rebuilds `hiddenFields` across two calls
    // will hit: the removal succeeds, and the re-add is then a new declaration.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: [] } },
        "req_backcompat_gf_remove"
      )
    ).toBe("accepted");

    const afterRemoval = await readAsLegacyApi(survey.id);

    expect(
      await patchOutcome(
        afterRemoval,
        { hiddenFields: { enabled: true, fieldIds: ["url"] } },
        "req_backcompat_gf_readd"
      )
    ).toEqual({ refused: ["forbidden_identifier"] });
  });

  test("renaming a grandfathered field to a conforming name works", async () => {
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["url"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["page_url"] } },
        "req_backcompat_gf_rename_ok"
      )
    ).toBe("accepted");
  });

  test("renaming a grandfathered field to another non-conforming name is refused", async () => {
    // So a legacy camelCase name may be kept forever, but the moment it is renamed the new
    // convention becomes mandatory.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["userRegion"] } });

    expect(
      await patchOutcome(
        survey,
        { hiddenFields: { enabled: true, fieldIds: ["userRegionV2"] } },
        "req_backcompat_gf_rename_bad"
      )
    ).toEqual({ refused: ["forbidden_identifier"] });
  });

  test("a variable may NOT take the name of an existing hidden field", async () => {
    // Refused as `duplicate_identifier`, and NOT by the ENG-1839 guard: a variable is addressed by
    // its cuid and a hidden field by its name, so the two storage keys never collide and the
    // reconcile would accept both. v3's reference validation is what refuses it, because recall and
    // logic address both by name and two entries under one name are ambiguous.
    const survey = await seedSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan"] } });

    expect(
      await patchOutcome(
        survey,
        { variables: [{ id: VARIABLE_ID, name: "plan", type: "text", value: "free" }] },
        "req_backcompat_variable_shadows_hidden_field"
      )
    ).toEqual({ refused: ["duplicate_identifier"] });
  });

  test("a survey that already holds the clash stays patchable by a request that does not touch it", async () => {
    // The counterpart to the row above: there, the patch *introduces* the clash and is the caller's
    // fault; here the survey already holds one — a variable and a hidden field both named `plan`.
    //
    // The editor refuses to CREATE such a survey — the Embedded Data card checks it through
    // `validateEmbeddedFieldName`, which passes both namespaces' declared names and so reports the
    // generic `Duplicate` (ENG-1851; the two legacy cards had a message each). But surveys holding
    // the clash already exist — as of the September 2026 production copy, 46 of them, 28 `inProgress`,
    // with names like `first_name`, `brand`, `score`.
    //
    // ENG-3070 made v3 refuse every patch of one as `stored_survey_invalid`, including the rename below,
    // which resends neither key. ENG-3975 accepts it: the issue pre-dates the request, and the merge
    // writes both keys back exactly as stored, so the survey is no worse after the rename than before.
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "plan", type: "text", value: "free" }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(await patchOutcome(survey, { name: "Renamed" }, "req_backcompat_clash_untouched")).toBe(
      "accepted"
    );
  });

  test("a draft that holds the clash still cannot be published", async () => {
    // The editor checks a draft in full before it goes live and saves drafts leniently, so leniency for
    // untouched issues must not let a patch publish one.
    const survey = await seedSurvey({
      variables: [{ id: VARIABLE_ID, name: "plan", type: "text", value: "free" }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    expect(await patchOutcome(survey, { status: "inProgress" }, "req_backcompat_clash_publish")).toEqual({
      storedSurveyRefused: ["duplicate_identifier"],
    });
    expect((await readAsLegacyApi(survey.id)).status).toBe("draft");
  });

  test("a survey with stored media that fails the media check can still be renamed", async () => {
    // The write path runs its own media check on top of prepare's; both have to judge only what the
    // patch changed, or the rename is refused one layer later.
    const seeded = await seedSurvey();
    await prisma.survey.update({
      where: { id: seeded.id },
      data: {
        blocks: BLOCKS.map((block) => ({
          ...block,
          elements: block.elements.map((element) => ({
            ...element,
            imageUrl: "https://example.com/picture",
          })),
        })),
      },
    });
    const survey = await readAsLegacyApi(seeded.id);

    expect(await patchOutcome(survey, { name: "Renamed" }, "req_backcompat_media_untouched")).toBe(
      "accepted"
    );
  });
});
