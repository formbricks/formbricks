import { describe, expect, test, vi } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { V3_SURVEY_NAME_MAX_CHARS } from "./name-limit";
import { SIZE_EXEMPT_PATCH_KEYS, sendsSurveyContent } from "./patch-limits";
import { prepareV3SurveyPatchInput } from "./prepare";
import { PATCH_ROOT_KEYS } from "./schemas";
import type { TV3SurveyDocument } from "./schemas";

/**
 * PATCH's server fills (ENG-7264): the copies a question new to the survey asks for, and the row
 * show-ifs `rowsShownIf` expands to. Kept out of `prepare.test.ts`, whose suites cover the rest of the
 * preparation: this file owns the fill fixtures and the stored-survey baseline they patch.
 */

vi.mock("server-only", () => ({}));

// Passes through to the real guard unless a test overrides it once: a document past 4 MiB is too slow
// to build here, and the guard's own boundary is tested in `stored-size.test.ts`.
const sizeGuard = vi.hoisted(() => ({ override: undefined as unknown }));
vi.mock("./stored-size", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./stored-size")>();
  return {
    ...actual,
    getV3SurveyDocumentSizeIssue: vi.fn((document: unknown, stored?: unknown) =>
      sizeGuard.override === undefined
        ? actual.getV3SurveyDocumentSizeIssue(document, stored)
        : sizeGuard.override
    ),
  };
});

const workspaceId = "clxx1234567890123456789012";

const baseSurvey = {
  id: "clsv1234567890123456789012",
  workspaceId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
  name: "Brands",
  type: "link",
  status: "draft",
  metadata: {},
  languages: [
    {
      language: {
        id: "cllangenus000000000000000",
        code: "en-US",
        alias: null,
        workspaceId,
        createdAt: new Date("2026-04-21T10:00:00.000Z"),
        updatedAt: new Date("2026-04-21T10:00:00.000Z"),
      },
      default: true,
      enabled: true,
    },
  ],
  questions: [],
  welcomeCard: { enabled: false },
  blocks: [],
  endings: [],
  hiddenFields: { enabled: false },
  variables: [],
} as unknown as TSurvey;

const label = (text: string) => ({ default: text });
const asSent = (block: object) => {
  const sent: Record<string, unknown> = JSON.parse(JSON.stringify(block).replaceAll('"default"', '"en-US"'));
  return sent;
};

describe("prepareV3SurveyPatchInput fills copies only for questions new to the survey (ENG-7264)", () => {
  const known = {
    id: "known",
    type: "multipleChoiceMulti",
    headline: label("Which brands do you know?"),
    required: true,
    choices: [
      { id: "acme", label: label("Acme") },
      { id: "globex", label: label("Globex") },
    ],
  };
  // Someone deleted the copies by hand and kept only `other` and `none`: later writes leave that alone.
  const trimmed = {
    id: "trimmed",
    type: "multipleChoiceSingle",
    headline: label("Which one do you like best?"),
    required: true,
    optionsCopiedFrom: "known",
    choices: [
      { id: "other", label: label("Something else") },
      { id: "none", label: label("None of these") },
    ],
  };
  const blockA = { id: "clbkaaaa000000000000000000", name: "Brands", elements: [known] };
  const blockB = { id: "clbkbbbb000000000000000000", name: "Favourite", elements: [trimmed] };
  const blockC = {
    id: "clbkcccc000000000000000000",
    name: "Comments",
    elements: [{ id: "comments", type: "openText", headline: label("Anything else?"), required: false }],
  };
  const storedSurvey = { ...baseSurvey, blocks: [blockA, blockB, blockC] } as unknown as TSurvey;

  const elementIn = (document: TV3SurveyDocument, id: string) =>
    document.blocks.flatMap((block) => block.elements).find((element) => element.id === id);
  const choiceIds = (element: unknown) =>
    (element as { choices?: { id: string }[] } | undefined)?.choices?.map((choice) => choice.id);

  test("refuses a patch whose survey would pass the stored size limit, measured against the stored one", async () => {
    const { getV3SurveyDocumentSizeIssue } = await import("./stored-size");
    const issue = { name: "blocks", code: "limit_exceeded" as const, reason: "too big" };
    sizeGuard.override = issue;
    try {
      // Drops block C: the patched document has two blocks, the stored one three.
      const grown = prepareV3SurveyPatchInput(storedSurvey, { blocks: [asSent(blockA), asSent(blockB)] });
      expect(!grown.ok && grown.validation.invalidParams).toEqual([issue]);
      const [patched, stored] = vi.mocked(getV3SurveyDocumentSizeIssue).mock.lastCall ?? [];
      expect((patched as TV3SurveyDocument).blocks).toHaveLength(2);
      expect((stored as TV3SurveyDocument).blocks).toHaveLength(3);
    } finally {
      sizeGuard.override = undefined;
    }
  });

  test("every patch field but the bounded scalars is measured, so a new field fails closed", () => {
    // `brandKitId` and `unlockedOptionTexts` are taken out of the patch before this check (neither is part
    // of the stored document); classified as measured here, they would be if they ever reached it.
    for (const key of PATCH_ROOT_KEYS) {
      expect({ key, measured: sendsSurveyContent({ [key]: null }) }).toEqual({
        key,
        measured: !SIZE_EXEMPT_PATCH_KEYS.has(key),
      });
    }
    for (const key of SIZE_EXEMPT_PATCH_KEYS) expect(PATCH_ROOT_KEYS.has(key)).toBe(true);
    expect(sendsSurveyContent({ aFieldAddedLater: [] })).toBe(true);
    expect(sendsSurveyContent({ name: "x", endings: [] })).toBe(true);
  });

  test("a name or status patch skips the size limit, so a survey already past it stays patchable", async () => {
    const { getV3SurveyDocumentSizeIssue } = await import("./stored-size");
    vi.mocked(getV3SurveyDocumentSizeIssue).mockClear();
    sizeGuard.override = { name: "blocks", code: "limit_exceeded", reason: "too big" };
    try {
      expect(prepareV3SurveyPatchInput(storedSurvey, { name: "A longer name than before" }).ok).toBe(true);
      expect(getV3SurveyDocumentSizeIssue).not.toHaveBeenCalled();
    } finally {
      sizeGuard.override = undefined;
    }
  });

  test("a survey stored with a name past the PATCH cap can still be renamed", () => {
    const longNamed = { ...storedSurvey, name: "n".repeat(V3_SURVEY_NAME_MAX_CHARS + 1) };
    expect(prepareV3SurveyPatchInput(longNamed, { name: "Short" }).ok).toBe(true);
  });

  test("an unrelated edit leaves a stored question with deleted copies unchanged", () => {
    const renamed = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [asSent(blockA), { ...asSent(blockB), name: "Renamed" }, asSent(blockC)],
    });

    expect(renamed.ok).toBe(true);
    expect(renamed.ok && choiceIds(elementIn(renamed.document, "trimmed"))).toEqual(["other", "none"]);
  });

  test("a reorder leaves a stored question with deleted copies unchanged", () => {
    const reordered = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [asSent(blockC), asSent(blockA), asSent(blockB)],
    });

    expect(reordered.ok).toBe(true);
    expect(reordered.ok && choiceIds(elementIn(reordered.document, "trimmed"))).toEqual(["other", "none"]);
  });

  test("a question the patch adds gets its copies", () => {
    const added = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [
        asSent(blockA),
        {
          ...asSent(blockB),
          elements: [
            ...blockB.elements.map(asSent),
            {
              id: "ranked",
              type: "ranking",
              headline: { "en-US": "Rank them" },
              required: true,
              optionsCopiedFrom: "known",
            },
          ],
        },
        asSent(blockC),
      ],
    });

    expect(added.ok).toBe(true);
    expect(added.ok && choiceIds(elementIn(added.document, "ranked"))).toEqual(["acme", "globex"]);
    expect(added.ok && choiceIds(elementIn(added.document, "trimmed"))).toEqual(["other", "none"]);
  });

  test("refuses questions it adds once their copies pass the server-fill budget", () => {
    const wide = {
      ...asSent(blockA),
      elements: [
        {
          id: "wide",
          type: "multipleChoiceMulti",
          headline: { "en-US": "Wide" },
          required: false,
          choices: Array.from({ length: 100 }, (_, index) => ({
            id: `w${String(index)}`,
            label: { "en-US": `Option ${String(index)}` },
          })),
        },
        ...blockA.elements.map(asSent),
      ],
    };
    const targets = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        id: `clbkt${String(index).padStart(21, "0")}`,
        name: `Target ${String(index)}`,
        elements: [
          {
            id: `target${String(index)}`,
            type: "multipleChoiceSingle",
            headline: { "en-US": "Target" },
            required: false,
            optionsCopiedFrom: "wide",
          },
        ],
      }));
    const patch = (count: number) =>
      prepareV3SurveyPatchInput(storedSurvey, {
        blocks: [wide, asSent(blockB), asSent(blockC), ...targets(count)],
      });

    // The 2 MiB byte budget runs out after a few dozen targets of 100 copies: the write is refused at
    // the first target past it, and the same write without that target is accepted.
    const over = patch(120);
    expect(over.ok).toBe(false);
    const refused = !over.ok ? over.validation.invalidParams : [];
    expect(refused).toEqual([expect.objectContaining({ code: "limit_exceeded" })]);
    const match = /^blocks\.(\d+)\.elements\.0\.optionsCopiedFrom$/.exec(refused[0]?.name ?? "");
    expect(match).not.toBeNull();
    // Blocks 0-2 are the stored ones; target k sits at block k + 3.
    const firstOver = Number(match?.[1]) - 3;
    expect(firstOver).toBeGreaterThan(0);
    expect(patch(firstOver).ok).toBe(true);
    expect(patch(firstOver + 1).ok).toBe(false);
  });

  test("a new question copying from a later one is reported at its optionsCopiedFrom", () => {
    const misordered = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [
        {
          ...asSent(blockA),
          elements: [
            {
              id: "early",
              type: "ranking",
              headline: { "en-US": "Rank them" },
              required: true,
              optionsCopiedFrom: "trimmed",
            },
            ...blockA.elements.map(asSent),
          ],
        },
        asSent(blockB),
        asSent(blockC),
      ],
    });

    expect(misordered.ok).toBe(false);
    expect(!misordered.ok && misordered.validation.invalidParams).toEqual([
      expect.objectContaining({
        name: "blocks.0.elements.0.optionsCopiedFrom",
        code: "misordered_reference",
      }),
    ]);
  });
});

describe("prepareV3SurveyPatchInput expands a matrix rowsShownIf (ENG-7264)", () => {
  const usage = {
    id: "usage",
    type: "matrix",
    headline: label("Which do you use?"),
    required: false,
    rows: [{ id: "acme", label: label("Acme") }],
    columns: [{ id: "use", label: label("Use") }],
  };
  const rating = {
    id: "rating",
    type: "matrix",
    headline: label("Rate those you use"),
    required: false,
    rows: [{ id: "acme", label: label("Acme") }],
    columns: [{ id: "good", label: label("Good") }],
  };
  const blockA = { id: "clbkaaaa000000000000000000", name: "Usage", elements: [usage] };
  const blockB = { id: "clbkbbbb000000000000000000", name: "Rating", elements: [rating] };
  const storedSurvey = { ...baseSurvey, blocks: [blockA, blockB] } as unknown as TSurvey;

  test("a stored matrix that starts sending the shorthand gets its row show-ifs", () => {
    const prepared = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [
        asSent(blockA),
        {
          ...asSent(blockB),
          elements: [{ ...asSent(rating), rowsShownIf: { element: "usage", columnId: "use" } }],
        },
      ],
    });

    expect(prepared.ok).toBe(true);
    if (!prepared.ok) return;
    const expanded = prepared.document.blocks[1].elements[0] as unknown as {
      rowsShownIf?: unknown;
      rows: { showIf?: { conditions: { leftOperand: { meta?: { rowId?: string } } }[] } }[];
    };
    expect(expanded).not.toHaveProperty("rowsShownIf");
    expect(expanded.rows[0].showIf?.conditions[0].leftOperand.meta?.rowId).toBe("acme");
  });

  test("a matrix that is refused for its shorthand reports the path inside blocks", () => {
    const broken = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [
        asSent(blockA),
        {
          ...asSent(blockB),
          elements: [{ ...asSent(rating), rowsShownIf: { element: "usage", columnId: "nowhere" } }],
        },
      ],
    });

    expect(broken.ok).toBe(false);
    expect(!broken.ok && broken.validation.invalidParams).toEqual([
      expect.objectContaining({
        name: "blocks.1.elements.0.rowsShownIf.columnId",
        code: "invalid_reference",
      }),
    ]);
  });
});
