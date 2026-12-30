import { mockWorkspaceData, mockWorkspaceRow, workspaceId } from "./__mocks__/data-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { transformPrismaSurvey } from "@/modules/survey/lib/utils";
import { resolveRespondentCustomCss } from "@/modules/survey/link/lib/respondent-custom-css";
import { appSurveySelect } from "./app-survey-select";
import { getWorkspaceStateData } from "./data";

/**
 * ENG-1838. Already-deployed SDK bundles on customer sites read `survey.variables` and
 * `survey.hiddenFields.fieldIds` straight off this payload, and we do not control when a customer
 * upgrades their embed. ENG-2404 dropped the columns those keys came from, so they are now derived
 * from the EmbeddedData rows by `transformPrismaSurvey` — which is why these cases run the real
 * transform rather than the identity mock `data.test.ts` uses.
 *
 * If the derivation ever stops, this fails: without it the payload would quietly stop carrying the
 * two keys and every old bundle in the wild would break silently.
 */
describe("legacy Embedded Data shape on the wire (ENG-1838)", () => {
  const ingested = (storageKey: string) => ({
    storageKey,
    embeddedData: {
      key: null,
      name: storageKey,
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: false,
    },
  });

  const surveyWithRows = {
    ...mockWorkspaceData.surveys[0],
    embeddedDataLinks: [
      {
        storageKey: "clx000000000000000000001",
        embeddedData: {
          key: null,
          name: "score",
          source: "computed",
          dataType: "number",
          defaultValue: 7,
          locked: false,
        },
      },
      ingested("utm_source"),
      ingested("plan"),
    ],
  };

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("@/modules/survey/lib/utils")>(
      "@/modules/survey/lib/utils"
    );
    vi.mocked(transformPrismaSurvey).mockImplementation(actual.transformPrismaSurvey);
  });

  test("the workspace-state payload still carries variables and hiddenFields, derived from the rows", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      surveys: [surveyWithRows],
    });

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey.variables).toEqual([
      { id: "clx000000000000000000001", name: "score", type: "number", value: 7 },
    ]);
    // In row order, which is the order the old bundle iterates `fieldIds` in.
    expect(survey.hiddenFields).toEqual({ enabled: true, fieldIds: ["utm_source", "plan"] });
  });

  test("a survey with no rows still carries both keys, empty", async () => {
    // An old bundle reads `hiddenFields.fieldIds` without a guard, so an absent key is a crash, not
    // "no hidden fields".
    mockWorkspaceRow(mockWorkspaceData);

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey.variables).toEqual([]);
    expect(survey.hiddenFields).toEqual({ enabled: false, fieldIds: [] });
  });
});

/**
 * ADR 0128: an Old SDK shows an interval survey only once, and its response doesn't change. The days are
 * neither read nor added by the transform that every survey read shares.
 */
test("a survey carries no displayIntervalDays key, whatever its display option", async () => {
  const actual = await vi.importActual<typeof import("@/modules/survey/lib/utils")>(
    "@/modules/survey/lib/utils"
  );
  vi.mocked(transformPrismaSurvey).mockImplementation(actual.transformPrismaSurvey);
  mockWorkspaceRow({
    ...mockWorkspaceData,
    surveys: [{ ...mockWorkspaceData.surveys[0], displayOption: "displayMultiple" }],
  });

  const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

  expect(appSurveySelect).not.toHaveProperty("displayIntervalDays");
  expect(survey).not.toHaveProperty("displayIntervalDays");
});

/**
 * ENG-3313: the custom overlay rides inside each survey object, because every SDK forwards the raw
 * survey JSON to `renderSurvey`. `workspaceSettings` is left as it was, so this is the only place the
 * new values reach the renderer.
 */
describe("custom overlay appearance on the wire (ENG-3313)", () => {
  test("a preset overlay carries no overlayAppearance key", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      overlay: "dark",
      overlayColor: null,
      overlayOpacity: null,
    });

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey).not.toHaveProperty("overlayAppearance");
  });

  test.each([
    ["no overlay with a leftover colour", { overlay: "none", overlayColor: "#ff0000", overlayOpacity: 40 }],
    ["a stored colour that does not parse", { overlay: "dark", overlayColor: "red", overlayOpacity: null }],
  ])("%s carries no overlayAppearance key", async (_, overlayFields) => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      ...overlayFields,
    });

    const [survey] = (await getWorkspaceStateData(workspaceId)).surveys;

    expect(survey).not.toHaveProperty("overlayAppearance");
  });

  test("a survey that does not override the overlay gets the workspace's custom values", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      overlay: "dark",
      overlayColor: "#ff0000",
      overlayOpacity: 40,
      surveys: [{ ...mockWorkspaceData.surveys[0], workspaceOverwrites: { placement: "center" } }],
    });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.surveys[0].overlayAppearance).toEqual({ color: "#ff0000", opacity: 40 });
    // The SDK still resolves the enum from here, so it must not change shape.
    expect(result.workspace.workspaceSettings).not.toHaveProperty("overlayColor");
    expect(result.workspace.workspaceSettings).not.toHaveProperty("overlayOpacity");

    const [call] = vi.mocked(prisma.workspace.findUnique).mock.calls;
    const { select } = call[0] as { select: Record<string, unknown> };
    expect(select.overlayColor).toBe(true);
    expect(select.overlayOpacity).toBe(true);
  });

  test("a survey that overrides the overlay uses its own values, never the workspace's", async () => {
    mockWorkspaceRow({
      ...mockWorkspaceData,
      overlay: "dark",
      overlayColor: "#ff0000",
      overlayOpacity: 40,
      surveys: [
        {
          ...mockWorkspaceData.surveys[0],
          id: "custom-survey",
          workspaceOverwrites: { overlay: "light", overlayColor: null, overlayOpacity: 25 },
        },
        {
          ...mockWorkspaceData.surveys[0],
          id: "preset-survey",
          workspaceOverwrites: { overlay: "light" },
        },
      ],
    });

    const result = await getWorkspaceStateData(workspaceId);
    const byId = Object.fromEntries(result.surveys.map((survey) => [survey.id, survey]));

    expect(byId["custom-survey"].overlayAppearance).toEqual({ color: null, opacity: 25 });
    // Overriding the overlay with a preset drops the workspace's custom colour along with it.
    expect(byId["preset-survey"]).not.toHaveProperty("overlayAppearance");
  });
});

/**
 * ENG-3552: respondents get compiled custom CSS only — the workspace's once, in `workspaceSettings`,
 * each survey's in that survey — and nothing when there is none to deliver. The stored values carry the
 * editable source, so they must never reach the payload, whatever delivery decides.
 */
describe("custom CSS on the wire (ENG-3552)", () => {
  const storedWorkspaceCss = {
    light: { source: "/* workspace source */ .a { color: red }", compiled: "@layer fb-workspace {}" },
    dark: null,
    processorVersion: 1,
  };
  const storedSurveyCss = {
    light: null,
    dark: { source: "/* survey source */ .b { color: blue }", compiled: "@layer fb-survey-dark {}" },
    processorVersion: 1,
  };
  const workspaceWithCss = {
    ...mockWorkspaceData,
    organizationId: "org-1",
    customCss: storedWorkspaceCss,
    surveys: [
      { ...mockWorkspaceData.surveys[0], id: "styled", customCss: storedSurveyCss },
      { ...mockWorkspaceData.surveys[0], id: "plain", customCss: null },
    ],
  };

  test("sends the workspace CSS once in workspaceSettings and each survey's in that survey", async () => {
    mockWorkspaceRow(workspaceWithCss);
    vi.mocked(resolveRespondentCustomCss).mockResolvedValueOnce({
      workspace: { light: "@layer fb-workspace {}" },
      surveys: new Map([["styled", { dark: "@layer fb-survey-dark {}" }]]),
      kits: new Map(),
    });

    const result = await getWorkspaceStateData(workspaceId);
    const byId = Object.fromEntries(result.surveys.map((survey) => [survey.id, survey]));

    // Resolved from the stored values, with what decides whether each survey's own CSS applies.
    expect(resolveRespondentCustomCss).toHaveBeenCalledWith({
      workspaceCustomCss: storedWorkspaceCss,
      allowStyleOverwrite: false,
      surveys: [
        {
          id: "styled",
          customCss: storedSurveyCss,
          styling: mockWorkspaceData.surveys[0].styling,
          allowStyleOverwrite: false,
        },
        {
          id: "plain",
          customCss: null,
          styling: mockWorkspaceData.surveys[0].styling,
          allowStyleOverwrite: false,
        },
      ],
      kits: [],
    });
    expect(result.workspace.workspaceSettings.customCss).toEqual({ light: "@layer fb-workspace {}" });
    expect(byId.styled.customCss).toEqual({ dark: "@layer fb-survey-dark {}" });
    expect(byId.plain).not.toHaveProperty("customCss");
    expect(JSON.stringify(result)).not.toMatch(/source|processorVersion/);
    expect(prisma.workspace.findUnique).toHaveBeenCalledWith({
      where: { id: workspaceId },
      select: expect.objectContaining({
        organizationId: true,
        defaultBrandKit: { select: { styling: true, customCss: true } },
        surveys: expect.objectContaining({ select: expect.objectContaining({ customCss: true }) }),
      }),
    });
  });

  test("omits every customCss key when nothing is delivered (no CSS, withheld, or overrides off)", async () => {
    mockWorkspaceRow(workspaceWithCss);
    vi.mocked(resolveRespondentCustomCss).mockResolvedValueOnce({ surveys: new Map(), kits: new Map() });

    const result = await getWorkspaceStateData(workspaceId);

    expect(result.workspace.workspaceSettings).not.toHaveProperty("customCss");
    for (const survey of result.surveys) expect(survey).not.toHaveProperty("customCss");
    expect(JSON.stringify(result)).not.toMatch(/source|processorVersion/);
  });
});
