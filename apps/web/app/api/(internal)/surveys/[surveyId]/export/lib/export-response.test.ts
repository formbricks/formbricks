import { analysisPlan, mocks, withId } from "./__mocks__/export-response-setup";
import { describe, expect, test } from "vitest";
import { countExportResponses } from "./export-response";

describe("countExportResponses", () => {
  test("the Standard export counts every matching response and leaves none out", async () => {
    mocks.count.mockResolvedValue(9);
    const counts = await countExportResponses({
      survey: withId as never,
      plan: { kind: "standard", format: "csv" },
    });
    expect(counts).toMatchObject({ included: 9, lowQualityLeftOut: 0, total: 9, excel: null });
    expect(mocks.count).toHaveBeenCalledWith({ where: { surveyId: withId.id, finished: true } });
    expect(mocks.count).toHaveBeenCalledWith({ where: { surveyId: withId.id } });
  });

  test("the Standard export lists its columns for the picker, one entry per question", async () => {
    mocks.count.mockResolvedValue(1);
    const { columnGroups } = await countExportResponses({
      survey: withId as never,
      plan: { kind: "standard", format: "csv" },
    });
    expect(columnGroups.slice(0, 3)).toEqual([
      { id: "no", label: "no." },
      { id: "responseId", label: "responseId" },
      { id: "timestamp", label: "timestamp" },
    ]);
    expect(columnGroups.some((group) => group.id.startsWith("q:"))).toBe(true);
  });

  test("an Analysis export lists its own columns", async () => {
    mocks.count.mockResolvedValue(1);
    const { columnGroups } = await countExportResponses({
      survey: withId as never,
      plan: analysisPlan("codes", "csv"),
    });
    expect(columnGroups[0]).toEqual({ id: "r:response_id", label: "responseId" });
  });

  test("the contact attributes of the workspace are columns of the list", async () => {
    mocks.count.mockResolvedValue(1);
    mocks.attributeKeys.mockResolvedValue([{ key: "plan" }, { key: "firstName" }]);
    const { columnGroups } = await countExportResponses({
      survey: { ...withId, workspaceId: "ws1" } as never,
      plan: analysisPlan("codes", "csv"),
    });
    expect(columnGroups.filter((group) => group.label.startsWith("person."))).toEqual([
      { id: "e:person_plan", label: "person.plan" },
      { id: "e:person_first_name", label: "person.firstName" },
    ]);
    expect(mocks.attributeKeys).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { directory: { workspaces: { some: { id: "ws1" } } }, attributes: { some: {} } },
      })
    );
  });

  test("an Analysis export counts without Low quality and reports how many it leaves out", async () => {
    mocks.count.mockImplementation(({ where }: { where: { AND?: [unknown, { outcome: unknown }] } }) => {
      if (!where.AND) return Promise.resolve(20);
      return Promise.resolve(where.AND[1].outcome === null ? 8 : 3);
    });
    const plan = {
      kind: "analysis",
      format: "csv",
      display: "codes",
      output: "csv",
      include: { datamap: false, unmappedValues: false, spssSyntax: false },
    } as const;
    expect(await countExportResponses({ survey: withId as never, plan })).toMatchObject({
      included: 8,
      lowQualityLeftOut: 3,
      total: 20,
    });
  });

  test("includeLowQuality counts them in and leaves none out; the Low quality in scope is counted either way", async () => {
    mocks.count.mockImplementation(({ where }: { where: unknown }) => {
      const text = JSON.stringify(where);
      if (text.includes('"outcome":"lowQuality"')) return Promise.resolve(3);
      return Promise.resolve(text.includes('"outcome":null') ? 8 : 11);
    });
    const plan = analysisPlan("codes", "csv");
    expect(await countExportResponses({ survey: withId as never, plan })).toMatchObject({
      included: 8,
      lowQualityLeftOut: 3,
      lowQualityInScope: 3,
    });
    expect(
      await countExportResponses({ survey: withId as never, plan, includeLowQuality: true })
    ).toMatchObject({ included: 11, lowQualityLeftOut: 0, lowQualityInScope: 3 });
  });

  test("the Standard export can leave Low quality out too, and says how many", async () => {
    mocks.count.mockImplementation(({ where }: { where: unknown }) =>
      Promise.resolve(JSON.stringify(where).includes('"outcome":"lowQuality"') ? 2 : 10)
    );
    const plan = { kind: "standard", format: "csv" } as const;
    expect(await countExportResponses({ survey: withId as never, plan })).toMatchObject({
      lowQualityLeftOut: 0,
      lowQualityInScope: 2,
    });
    expect(
      await countExportResponses({ survey: withId as never, plan, includeLowQuality: false })
    ).toMatchObject({ lowQualityLeftOut: 2, lowQualityInScope: 2 });
  });

  test("a filter that selects Low quality leaves nothing out", async () => {
    mocks.count.mockResolvedValue(4);
    const plan = {
      kind: "analysis",
      format: "csv",
      display: "codes",
      output: "csv",
      include: { datamap: false, unmappedValues: false, spssSyntax: false },
    } as const;
    expect(
      await countExportResponses({ survey: withId as never, plan, filter: { outcome: "lowQuality" } })
    ).toMatchObject({
      included: 4,
      lowQualityLeftOut: 0,
      lowQualityInScope: 0,
    });
  });

  test("a filter that selects Low quality wins over the Standard export's unticked box", async () => {
    mocks.count.mockResolvedValue(4);
    expect(
      await countExportResponses({
        survey: withId as never,
        plan: { kind: "standard", format: "csv" },
        filter: { outcome: "lowQuality" },
        includeLowQuality: false,
      })
    ).toMatchObject({ included: 4, lowQualityLeftOut: 0, lowQualityInScope: 0 });
  });

  describe("the Excel size an Analysis export would have", () => {
    const sampleCount = (display: "codes" | "both", cap: number | undefined) => {
      mocks.cap.value = cap;
      mocks.count.mockResolvedValue(8);
      return countExportResponses({
        survey: withId as never,
        plan: analysisPlan(display, "csv"),
      });
    };

    test("is the data sheets' cells, whichever format is chosen, against the cap", async () => {
      // one data sheet: columns x (8 responses + header), so the cells are a multiple of 9
      const cells = (await sampleCount("codes", undefined)).excel?.cells ?? 0;
      expect(cells).toBeGreaterThan(0);
      expect(cells % 9).toBe(0);
      expect((await sampleCount("codes", cells)).excel).toEqual({ cells, maxCells: cells, tooLarge: false });
      expect((await sampleCount("codes", cells - 1)).excel?.tooLarge).toBe(true);
    });

    test("Text and code is two sheets", async () => {
      const one = (await sampleCount("codes", undefined)).excel?.cells ?? 0;
      expect((await sampleCount("both", undefined)).excel?.cells).toBe(2 * one);
    });

    test("with no cap nothing is too large and the cap reads null", async () => {
      expect((await sampleCount("codes", undefined)).excel).toMatchObject({
        maxCells: null,
        tooLarge: false,
      });
    });
  });
});
