import { TEST_VISIBILITY, survey } from "./__mocks__/prepare-setup";
import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { prepareV3SurveyPatchInput } from "./prepare";
import { type TV3SurveyDocument } from "./schemas";
import { serializeV3SurveyResource } from "./serializers";
import { getV3SurveyIntroducedMediaInvalidParams } from "./validation";

describe("prepareV3SurveyPatchInput with stored media that fails the media check", () => {
  // ENG-3975: an extension-less image URL saved before the check existed.
  const blockWithImage = (imageUrl: string) => ({
    id: "clbk1234567890123456789012",
    name: "Main Block",
    elements: [
      {
        id: "satisfaction",
        type: "openText",
        headline: { "en-US": "What should we improve?" },
        required: true,
        imageUrl,
      },
    ],
  });
  const storedBadMediaSurvey = {
    ...survey,
    languages: survey.languages.filter((language) => language.default),
    blocks: [blockWithImage("https://example.com/picture")],
  } as unknown as TSurvey;

  test("accepts a rename that leaves the media untouched", () => {
    expect(prepareV3SurveyPatchInput(storedBadMediaSurvey, { name: "Renamed" }).ok).toBe(true);
  });

  test("refuses a patch that swaps in another invalid media URL", () => {
    const result = prepareV3SurveyPatchInput(storedBadMediaSurvey, {
      blocks: [blockWithImage("https://example.com/other-picture")],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
  });
});

describe("getV3SurveyIntroducedMediaInvalidParams", () => {
  // The write path's own media check (`executeV3SurveyPatch`) compares against the stored survey's
  // internal blocks, not the v3 document — only the URLs have to line up.
  const blocks = (imageUrl: string) =>
    [
      {
        id: "clbk1234567890123456789012",
        name: "Main Block",
        elements: [{ id: "q", type: "openText", headline: {}, required: true, imageUrl }],
      },
    ] as unknown as TV3SurveyDocument["blocks"];

  test("reports nothing when every media URL is where it was", () => {
    expect(
      getV3SurveyIntroducedMediaInvalidParams(
        blocks("https://example.com/a"),
        blocks("https://example.com/a")
      )
    ).toEqual([]);
  });

  test("judges the media in full once a URL changed", () => {
    expect(
      getV3SurveyIntroducedMediaInvalidParams(
        blocks("https://example.com/b"),
        blocks("https://example.com/a")
      )
    ).toEqual([expect.objectContaining({ name: "blocks" })]);
  });
});

describe("prepareV3SurveyPatchInput failure attribution for cross-key breakage", () => {
  // The symmetric case to the language patch below, and the one the path-prefix heuristic got wrong.
  // Reference validation walks the whole merged document, so a request that submits only `blocks` —
  // which is *every* call to the two block endpoints, since they synthesize `{ blocks }` — can break
  // a recall living under `endings` and have it reported there. Attributing that to the stored survey
  // told the caller its request "was not evaluated" and to "repair them in the editor", about a survey
  // that was valid until that very call. ENG-3070's own failure mode, pointed the other way.
  const surveyRecalledFromEnding = {
    ...survey,
    endings: [
      {
        id: "clend1234567890123456789",
        type: "endScreen",
        headline: { "en-US": "Thanks #recall:satisfaction/fallback:there#" },
      },
    ],
  } as unknown as TSurvey;

  test("blames the request when a blocks-only patch orphans a recall under endings", () => {
    const result = prepareV3SurveyPatchInput(surveyRecalledFromEnding, {
      blocks: [
        {
          id: "clbk1234567890123456789099",
          name: "Replacement Block",
          elements: [
            {
              id: "clel1234567890123456789099",
              type: "openText",
              headline: { "en-US": "A different question" },
              required: false,
            },
          ],
        },
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    // The problem is reported under `endings`, a key the request never sent — and it is still the
    // request's fault, because the stored survey validates clean.
    expect(result.validation.invalidParams.some((param) => param.name.startsWith("endings."))).toBe(true);
    expect(result.origin).toBe("request");
  });

  test("accepts a patch when the same problem pre-dates the request", () => {
    // Same shape, but the recall is already dangling before anything is patched. A patch that neither
    // repairs nor worsens it is accepted (ENG-3975).
    const alreadyBroken = {
      ...survey,
      endings: [
        {
          id: "clend1234567890123456789",
          type: "endScreen",
          headline: { "en-US": "Thanks #recall:neverexisted/fallback:there#" },
        },
      ],
    } as unknown as TSurvey;

    const result = prepareV3SurveyPatchInput(alreadyBroken, { name: "Renamed" });

    expect(result.ok).toBe(true);
  });
});

describe("prepareV3SurveyPatchInput failure attribution for language patches", () => {
  // A `languages` patch reaches every translatable map in the document, so adding a locale reports
  // `missing_translation` under `blocks` — a key the caller never sent. Attributing that to the
  // stored survey would tell the caller to repair a survey that was fine until this request.
  test("blames the request when a language-only patch adds an untranslated locale", () => {
    const result = prepareV3SurveyPatchInput(survey, {
      languages: [{ code: "en-US", default: true }, { code: "de-DE" }, { code: "fr-FR" }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.validation.invalidParams.some((param) => param.name.startsWith("blocks."))).toBe(true);
    expect(result.origin).toBe("request");
  });
});

/**
 * The delta in `getIntroducedIssues` compares `invalidParamSignature` — `<path>\0<code>\0<recallId>` —
 * against the stored survey's own findings. The `introduced` precedence filter it is paired with keys
 * on `violation.key`, which is `recall|<scopeKey>|<recallId>`: a *scope*, not a path. Two different
 * lenses, so a violation the request genuinely introduced can carry the same signature as a stored one
 * while having a different scope — put a different element at the index the old one occupied, recalling
 * the same target, and the paths coincide.
 *
 * Validating the stored document under `enforce` put those stored precedence findings into the
 * pre-existing set, and the new violation matched one, so the caller was told its own edit was a
 * pre-existing problem with the survey — ENG-3070's misattribution through a side door.
 */
describe("patch attribution when a new violation lands on an old one's path", () => {
  const block = (blockId: string, elementId: string, headline: Record<string, string>) => ({
    id: blockId,
    name: "Block",
    elements: [{ id: elementId, type: "openText", headline, required: false }],
  });

  const RECALL = { "en-US": "See #recall:targetq/fallback:x#", "de-DE": "Siehe #recall:targetq/fallback:x#" };
  const PLAIN = { "en-US": "Target", "de-DE": "Ziel" };

  // `alphaq` recalls an element in a later block: a precedence violation the stored survey already has.
  const storedSurvey = {
    ...survey,
    blocks: [
      block("clbkmis0000000000000001", "alphaq", RECALL),
      block("clbkmis0000000000000002", "targetq", PLAIN),
    ],
  } as unknown as TSurvey;

  test("blames the request for a violation it introduced at that path, not the stored survey", () => {
    // Same position, same recall target, different element — so the signature collides with the stored
    // finding while the scope does not.
    const result = prepareV3SurveyPatchInput(storedSurvey, {
      blocks: [
        block("clbkmis0000000000000001", "betaq", RECALL),
        block("clbkmis0000000000000002", "targetq", PLAIN),
      ],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.origin).toBe("request");
  });
});

describe("visibility fields on PATCH (ENG-3282)", () => {
  const reported = serializeV3SurveyResource(survey, TEST_VISIBILITY);

  test("drops an exact echo of this caller's GET values", () => {
    const body = {
      name: "Renamed",
      visibility: reported.visibility,
      owner: reported.owner,
      access: reported.access,
    };

    expect(prepareV3SurveyPatchInput(survey, body, { reportedVisibility: reported }).ok).toBe(true);
  });

  test("refuses a changed visibility as an unsupported field — it changes only through POST …/visibility", () => {
    const preparation = prepareV3SurveyPatchInput(
      survey,
      { name: "Renamed", visibility: "restricted" },
      { reportedVisibility: reported }
    );

    expect(preparation.ok).toBe(false);
    if (preparation.ok) return;
    expect(preparation.validation.invalidParams).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "unsupported_field" })])
    );
  });
});
