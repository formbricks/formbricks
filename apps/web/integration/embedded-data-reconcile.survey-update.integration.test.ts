import { BLOCKS, readFields, readOrder } from "./__mocks__/embedded-data-reconcile-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { InvalidInputError } from "@formbricks/types/errors";
import { type TSurvey, ZSurveyUpdateInput } from "@formbricks/types/surveys/types";
import { getLegacyWriteEmbeddedFields, reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { selectSurvey, updateSurvey, updateSurveyInternal } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";

/**
 * ENG-3228: the survey write path, end to end.
 *
 * The rule this covers is the one a unit test cannot: a payload that declares its fields as rows owns
 * the rows outright — and with them the legacy `variables` / `hiddenFields` every read derives from
 * those rows (ENG-2404) — while a payload that does not is merged exactly as it always was.
 */
describe("updateSurvey accepts embeddedFields (real Postgres)", () => {
  const VARIABLE_ID = "clvar123456789012345678902";

  const seedEditableSurvey = async (legacy?: {
    variables?: unknown[];
    hiddenFields?: { enabled: boolean; fieldIds?: string[] };
  }) => {
    const organization = await prisma.organization.create({ data: { name: "Write Path Org" } });
    const workspace = await prisma.workspace.create({
      data: { name: "Write Path Workspace", organizationId: organization.id },
    });
    const created = await prisma.survey.create({
      data: {
        name: "Write Path Survey",
        type: "link",
        status: "draft",
        workspaceId: workspace.id,
        blocks: BLOCKS as never,
      },
      select: { id: true },
    });
    await prisma.$transaction((tx) =>
      reconcileEmbeddedData(tx, {
        surveyId: created.id,
        workspaceId: workspace.id,
        patch: { variables: legacy?.variables as never, hiddenFields: legacy?.hiddenFields },
      })
    );

    return { workspaceId: workspace.id, survey: await loadSurvey(created.id) };
  };

  const loadSurvey = async (surveyId: string): Promise<TSurvey> =>
    prisma.survey
      .findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
      .then((survey) => transformPrismaSurvey<TSurvey>(survey));

  /** The legacy shape every read serves, derived from the rows since ENG-2404 dropped its columns. */
  const readLegacyShape = async (surveyId: string) =>
    loadSurvey(surveyId).then(({ variables, hiddenFields }) => ({ variables, hiddenFields }));

  test("writes the rows, and the legacy shape read back is derived from them", async () => {
    const { survey } = await seedEditableSurvey();

    const saved = await updateSurvey({
      ...survey,
      embeddedFields: [
        {
          field: {
            key: null,
            name: "score",
            source: "computed",
            dataType: "number",
            defaultValue: 7,
            locked: false,
          },
          link: { storageKey: VARIABLE_ID },
        },
        {
          field: {
            key: null,
            name: "seats",
            source: "ingested",
            dataType: "number",
            defaultValue: 2,
            locked: true,
          },
          link: { storageKey: "seats" },
        },
      ],
      // Deliberately contradicting the rows: the reconcile ignores them and the legacy shape is
      // derived from the rows, so nothing a V2 payload happens to carry here can reach the database.
      variables: [{ id: "clvar123456789012345678909", name: "stale", type: "text", value: "" }],
      hiddenFields: { enabled: false, fieldIds: ["stale_hidden_field"] },
    });

    expect(await readFields(survey.id)).toEqual([
      expect.objectContaining({ storageKey: VARIABLE_ID, name: "score", dataType: "number" }),
      expect.objectContaining({ storageKey: "seats", name: "seats", dataType: "number" }),
    ]);
    expect(await prisma.embeddedData.findFirstOrThrow({ where: { name: "seats" } })).toMatchObject({
      locked: true,
      defaultValue: 2,
    });
    expect(await readLegacyShape(survey.id)).toEqual({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
      // `enabled` turns on because the survey now has an ingested field.
      hiddenFields: { enabled: true, fieldIds: ["seats"] },
    });
    // The return is read back AFTER the reconcile, so the editor's next save can address these rows.
    expect(saved.embeddedFields?.map(({ field }) => [field.name, field.locked, typeof field.id])).toEqual([
      ["score", false, "string"],
      ["seats", true, "string"],
    ]);
  });

  test("a legacy-only payload writes exactly what it always did", async () => {
    const { survey } = await seedEditableSurvey({ hiddenFields: { enabled: true, fieldIds: ["plan"] } });

    const { embeddedFields: _embeddedFields, ...legacyPut } = survey;
    await updateSurvey({ ...legacyPut, hiddenFields: { enabled: true, fieldIds: ["plan", "tier"] } });

    expect(await readLegacyShape(survey.id)).toEqual({
      variables: [],
      hiddenFields: { enabled: true, fieldIds: ["plan", "tier"] },
    });
    expect((await readFields(survey.id)).map((field) => field.storageKey)).toEqual(["plan", "tier"]);
  });

  test("an update carrying neither legacy key nor embeddedFields leaves the rows untouched", async () => {
    // ENG-2412, pinned end to end now that the rows are the only copy (ENG-2404): an absent key is an
    // omission, never "delete these". `updateSurveyInternal` is the entry point that can carry such a
    // payload — `ZSurvey` makes `updateSurvey`'s callers send both keys.
    const { survey } = await seedEditableSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });
    const before = await readFields(survey.id);

    const {
      embeddedFields: _embeddedFields,
      variables: _variables,
      hiddenFields: _hiddenFields,
      ...nameOnly
    } = survey;
    // A legacy payload without these keys, which `TSurvey` requires.
    await updateSurveyInternal({ ...nameOnly, name: "Renamed" } as TSurvey, true);

    expect(await readFields(survey.id)).toEqual(before);
  });

  test("an update carrying `variables: []` clears the computed rows and keeps the ingested ones", async () => {
    const { survey } = await seedEditableSurvey({
      variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });

    const { embeddedFields: _embeddedFields, ...legacyPut } = survey;
    await updateSurvey({ ...legacyPut, variables: [] });

    expect(await readFields(survey.id)).toEqual([
      expect.objectContaining({ storageKey: "plan", source: "ingested" }),
    ]);
    expect(await readLegacyShape(survey.id)).toEqual({
      variables: [],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });
  });

  test("a variables-only PUT keeps a shared computed link the editor made", async () => {
    // The read-modify-write an integration does: it resends the derived variables and knows nothing
    // about the library. Localizing the field here would fork a private copy of a shared definition.
    const { workspaceId, survey } = await seedEditableSurvey();
    const shared = await prisma.embeddedData.create({
      data: { workspaceId, key: "score", name: "Score", source: "computed", dataType: "number" },
    });
    await updateSurvey({
      ...survey,
      embeddedFields: [
        {
          field: {
            id: shared.id,
            key: "score",
            name: "Score",
            source: "computed",
            dataType: "number",
            defaultValue: null,
            locked: false,
          },
          link: { storageKey: VARIABLE_ID },
        },
      ],
    });

    const linked = await loadSurvey(survey.id);
    const { embeddedFields: _embeddedFields, ...legacyPut } = linked;
    await updateSurvey({ ...legacyPut, name: "Renamed via PUT" });

    expect(
      await prisma.surveyEmbeddedData.findFirstOrThrow({ where: { surveyId: survey.id } })
    ).toMatchObject({ embeddedDataId: shared.id, storageKey: VARIABLE_ID });
    expect(await prisma.embeddedData.count({ where: { surveyId: survey.id } })).toBe(0);
    // The derived legacy shape names the field by its library key, which is the only spelling of a
    // shared field that `ZSurveyVariable` accepts.
    expect((await readLegacyShape(survey.id)).variables).toEqual([
      { id: VARIABLE_ID, name: "score", type: "number", value: 0 },
    ]);
  });

  describe("a v1 PUT of a survey whose logic sets a computed date (ENG-6935)", () => {
    const DATE_KEY = "clvar123456789012345678903";
    const setDate = (variableId: string) => [
      {
        ...BLOCKS[0],
        logic: [
          {
            id: "clrule12345678901234567890",
            conditions: { id: "clgroup1234567890123456789", connector: "and", conditions: [] },
            actions: [
              {
                id: "clact123456789012345678901",
                objective: "calculate",
                variableId,
                operator: "assign",
                value: { type: "expression", value: { type: "call", fn: "now", args: [] } },
              },
            ],
          },
        ],
      },
    ];

    /** The v1 PUT's round-trip: the loaded survey merged with the body, through the v1 boundary. */
    const putV1 = (loaded: TSurvey, body: Partial<TSurvey>) => {
      const merged = { ...loaded, ...body };
      return updateSurvey({
        ...ZSurveyUpdateInput.parse({
          ...merged,
          embeddedFields: getLegacyWriteEmbeddedFields(loaded.embeddedFields ?? [], merged),
        }),
        id: loaded.id,
      });
    };

    const seedWithDate = async () => {
      const { survey } = await seedEditableSurvey({
        variables: [{ id: VARIABLE_ID, name: "score", type: "number", value: 0 }],
      });
      await updateSurvey({
        ...survey,
        blocks: setDate(DATE_KEY) as never,
        embeddedFields: [
          ...(survey.embeddedFields ?? []),
          {
            field: {
              key: null,
              name: "signed_up_at",
              source: "computed",
              dataType: "date",
              defaultValue: null,
              locked: false,
            },
            link: { storageKey: DATE_KEY },
          },
        ],
      });
      return loadSurvey(survey.id);
    };

    test("validates against the stored rows and leaves them as they are", async () => {
      const loaded = await seedWithDate();
      const before = await readFields(loaded.id);
      expect(loaded.variables.map((variable) => variable.id)).toEqual([VARIABLE_ID]);

      await putV1(loaded, { name: "Renamed via PUT" });

      expect((await loadSurvey(loaded.id)).name).toBe("Renamed via PUT");
      expect(await readFields(loaded.id)).toEqual(before);
      expect(await readOrder(loaded.id)).toEqual([
        [VARIABLE_ID, 0],
        [DATE_KEY, 1],
      ]);
    });

    test("still refuses a reference to a computed field the survey doesn't have", async () => {
      const loaded = await seedWithDate();

      expect(() => putV1(loaded, { blocks: setDate("clvar123456789012345678909") as never })).toThrow(
        /Variable ID clvar123456789012345678909 does not exist/
      );
    });
  });

  test("a computed storage key the derived variables could not hold is a 400", async () => {
    // The legacy shape is derived from the rows on every read and parsed by `ZSurvey` on every save,
    // so a storage key the client minted badly would persist a survey whose next save fails.
    // Refused at the client boundary, not in the reconcile — the survey copy legitimately feeds that
    // storage keys the backfill moved across from columns no schema ever vetted.
    //
    // Two guards derive that shape and refuse it: `surveyRefinement` (ENG-2628) reaches
    // this payload first through `validateInputs([updatedSurvey, ZSurvey])`, and
    // `assertDerivedLegacyColumnsAreStorable` still covers the internal callers that skip it. Both
    // answer 400, which is what this test is named for, so it asserts the status and the absent
    // write rather than which of the two got there.
    const { survey } = await seedEditableSurvey();

    await expect(
      updateSurvey({
        ...survey,
        embeddedFields: [
          {
            field: {
              key: null,
              name: "score",
              source: "computed",
              dataType: "number",
              defaultValue: 0,
              locked: false,
            },
            // Charset-legal, so `ZSurvey` lets it through; not a cuid, so `ZSurveyVariable.id` would
            // refuse the variable derived from it.
            link: { storageKey: "Not_A_Cuid" },
          },
        ],
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    expect(await prisma.surveyEmbeddedData.count({ where: { surveyId: survey.id } })).toBe(0);
  });

  test("a stale shared link is a 400 rather than a half-written survey", async () => {
    const { survey } = await seedEditableSurvey();

    await expect(
      updateSurvey({
        ...survey,
        name: "Renamed",
        embeddedFields: [
          {
            field: {
              id: "clx000000000000000000009",
              key: "plan_tier",
              name: "Plan tier",
              source: "ingested",
              dataType: "string",
              defaultValue: null,
              locked: false,
            },
            link: { storageKey: "plan_tier" },
          },
        ],
      })
    ).rejects.toBeInstanceOf(InvalidInputError);

    // The whole transaction rolled back: not the fields, and not the rename beside them.
    expect(await prisma.surveyEmbeddedData.count({ where: { surveyId: survey.id } })).toBe(0);
    expect((await loadSurvey(survey.id)).name).toBe("Write Path Survey");
  });
});
