import {
  ORG_ID,
  ROUTES,
  USER_ID,
  VISIBLE_WHERE,
  mocks,
  problem,
  save,
  send,
  storedSurvey,
} from "./__mocks__/route-setup";
import {
  SAVED_SURVEY_ID as SURVEY_ID,
  SAVED_SURVEY_WORKSPACE_ID as WORKSPACE_ID,
  buildSavedSurvey,
} from "@/modules/survey/editor/lib/__mocks__/saved-survey.mock";
import { describe, expect, test } from "vitest";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  TooManyRequestsError,
  UniqueConstraintError,
  ValidationError,
} from "@formbricks/types/errors";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { SurveySegmentChangedError } from "@/lib/survey/service";
import {
  RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE,
  SegmentRuleRefusedError,
} from "@/modules/ee/contacts/segments/lib/segment-errors";
import { SurveyLinkedCreativesError } from "@/modules/ee/creatives/lib/linked-creatives";
import {
  SURVEY_SAVE_MAX_ARRAY_ITEMS,
  SURVEY_SAVE_MAX_BODY_BYTES,
  SURVEY_SAVE_MAX_INT_COLUMN,
  SURVEY_SAVE_MAX_OBJECT_KEYS,
  SURVEY_SAVE_MAX_STRING_LENGTH,
} from "./lib/limits";
import { PUT } from "./route";

describe.each(ROUTES)("%s refusals", (_name, route, url) => {
  const sendSurvey = (body: unknown, options?: Parameters<typeof send>[3]) => send(route, url, body, options);
  const survey = () => buildSavedSurvey({ status: url.endsWith("/draft") ? "draft" : "inProgress" });
  const write = url.endsWith("/draft") ? mocks.updateSurveyDraft : mocks.updateSurvey;

  describe("custom head scripts", () => {
    const script = "<script>analytics()</script>";
    // A Read & write member: `survey.write` passes, `workspace.manage` does not.
    const actAsReadWriteMember = () =>
      mocks.can.mockImplementation(async (_actor: unknown, action: string) => action !== "workspace.manage");

    test("refuses a Read & write member who sets survey head scripts", async () => {
      actAsReadWriteMember();

      const response = await sendSurvey({ ...survey(), customHeadScripts: script });

      expect(response.status).toBe(403);
      expect(write).not.toHaveBeenCalled();
    });

    test("refuses a Read & write member who switches the scripts to replace the workspace's", async () => {
      actAsReadWriteMember();

      expect((await sendSurvey({ ...survey(), customHeadScriptsMode: "replace" })).status).toBe(403);
      expect(write).not.toHaveBeenCalled();
    });

    test("lets a Read & write member save a survey whose scripts a manager already set", async () => {
      mocks.getSurvey.mockResolvedValue(
        storedSurvey({ customHeadScripts: script, customHeadScriptsMode: "add" })
      );
      actAsReadWriteMember();

      const response = await sendSurvey({
        ...survey(),
        customHeadScripts: script,
        customHeadScriptsMode: "add",
        name: "Renamed",
      });

      expect(response.status).toBe(200);
      expect(write).toHaveBeenCalled();
    });

    test("lets a member with Manage access set survey head scripts", async () => {
      const response = await sendSurvey({ ...survey(), customHeadScripts: script });

      expect(response.status).toBe(200);
      expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.manage", {
        type: "workspace",
        id: WORKSPACE_ID,
      });
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({ customHeadScripts: script }),
        expect.anything()
      );
    });
  });

  // ENG-8354: a link survey's link settings live on its Survey link, edited in the Link editor. The trigger
  // mirrors the survey's columns onto the Survey link, so a save carrying the editor's stale copy would undo them.
  describe("a link survey's link settings", () => {
    const stored = {
      pin: "4321",
      isVerifyEmailEnabled: true,
      recaptcha: { enabled: true, threshold: 0.7 },
      metadata: { title: { default: "Shared title" } },
      slug: "pretty",
      singleUse: { enabled: true, isEncrypted: true },
    } satisfies Partial<TSurvey>;
    const stale = {
      pin: null,
      isVerifyEmailEnabled: false,
      recaptcha: null,
      metadata: {},
      slug: null,
      singleUse: { enabled: false, isEncrypted: false },
    } satisfies Partial<TSurvey>;

    test("keeps the stored values, whatever the save sends", async () => {
      mocks.getSurvey.mockResolvedValue(storedSurvey({ type: "link", ...stored }));

      const response = await sendSurvey({ ...survey(), type: "link", ...stale, name: "Renamed" });

      expect(response.status).toBe(200);
      expect(write).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Renamed", ...stored }),
        expect.anything()
      );
    });

    test("an app survey still saves its own reCAPTCHA", async () => {
      mocks.getSurvey.mockResolvedValue(storedSurvey({ type: "app", recaptcha: null }));
      const recaptcha = { enabled: true, threshold: 0.5 };

      await sendSurvey({ ...survey(), type: "app", segment: null, recaptcha });

      expect(write).toHaveBeenCalledWith(expect.objectContaining({ recaptcha }), expect.anything());
    });
  });

  describe("the write's refusals keep the message the editor's toast showed", () => {
    test.each([
      [
        "a published survey's locked field (422)",
        new InvalidInputError("published_survey_locked: the question type of q1 cannot change"),
        422,
      ],
      [
        "a schedule whose dates don't fit (400)",
        new ValidationError("Close date must be after publish date"),
        400,
      ],
      ["a taken unique value (409)", new UniqueConstraintError("Survey slug already exists"), 409],
      ["a segment changed since the save read it (409)", new SurveySegmentChangedError(), 409],
      [
        "a change creatives block (409)",
        new SurveyLinkedCreativesError(
          "status_change" as never,
          [{ id: "clcreative", name: "Banner" }] as never
        ),
        409,
      ],
      [
        "an operation the service refuses (403)",
        new OperationNotAllowedError("Only draft surveys can be updated without validation"),
        403,
      ],
      ["a spent custom CSS budget (429)", new TooManyRequestsError("Custom CSS budget spent", 60), 429],
    ])("%s", async (_case, error, status) => {
      write.mockRejectedValue(error);

      const response = await sendSurvey(survey());

      expect(response.status).toBe(status);
      expect((await problem(response)).detail).toBe(error.message);
      expect(mocks.queueAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ status: "failure" }));
    });

    test("a fault is a 500 that says nothing of it", async () => {
      write.mockRejectedValue(new DatabaseError("connection reset by peer"));

      const response = await sendSurvey(survey());

      expect(response.status).toBe(500);
      expect(JSON.stringify(await problem(response))).not.toContain("connection reset");
    });
  });

  describe("caps", () => {
    /** The survey as JSON, padded with an unknown key to exactly `bytes`, in strings within their cap. */
    const bodyOfSize = (bytes: number): string => {
      // Bytes, not characters: the fixture's name carries multi-byte characters.
      const base = Buffer.byteLength(JSON.stringify({ ...survey(), padding: [] }));
      const extra = bytes - base;
      const chunkCount = Math.ceil((extra + 1) / (SURVEY_SAVE_MAX_STRING_LENGTH + 3));
      const content = extra - (3 * chunkCount - 1);
      const chunks = Array.from({ length: chunkCount }, (_, index) =>
        "x".repeat(Math.floor(content / chunkCount) + (index === 0 ? content % chunkCount : 0))
      );
      const body = JSON.stringify({ ...survey(), padding: chunks });
      expect(Buffer.byteLength(body)).toBe(bytes);
      return body;
    };

    test(`takes a body of ${SURVEY_SAVE_MAX_BODY_BYTES} bytes and answers a larger one with a 413`, async () => {
      expect((await sendSurvey(bodyOfSize(SURVEY_SAVE_MAX_BODY_BYTES))).status).toBe(200);

      const overLimit = await sendSurvey(bodyOfSize(SURVEY_SAVE_MAX_BODY_BYTES + 1));

      expect(overLimit.status).toBe(413);
      expect(write).toHaveBeenCalledTimes(1);
    });

    test(`takes a question with ${SURVEY_SAVE_MAX_ARRAY_ITEMS} choices, past the request-wide 1,000, and not one more`, async () => {
      const withChoices = (count: number) => {
        const base = survey();
        return {
          ...base,
          blocks: [
            {
              ...base.blocks[0],
              elements: [
                {
                  id: "pick",
                  type: "multipleChoiceSingle",
                  headline: { default: "Pick one" },
                  required: true,
                  shuffleOption: "none",
                  choices: Array.from({ length: count }, (_, index) => ({
                    id: `c${index}`,
                    label: { default: `Choice ${index}` },
                  })),
                },
              ],
            },
          ],
        };
      };

      expect((await sendSurvey(withChoices(SURVEY_SAVE_MAX_ARRAY_ITEMS))).status).toBe(200);

      const tooMany = await sendSurvey(withChoices(SURVEY_SAVE_MAX_ARRAY_ITEMS + 1));
      expect(tooMany.status).toBe(400);
      expect((await problem(tooMany)).invalid_params).toEqual([
        {
          name: "blocks.0.elements.0.choices",
          reason: `Too big: expected array to have <=${SURVEY_SAVE_MAX_ARRAY_ITEMS} items`,
        },
      ]);
      expect(write).toHaveBeenCalledTimes(1);
    });

    test(`takes a string of ${SURVEY_SAVE_MAX_STRING_LENGTH} characters and names one longer`, async () => {
      expect(
        (await sendSurvey({ ...survey(), name: "n".repeat(SURVEY_SAVE_MAX_STRING_LENGTH) })).status
      ).toBe(200);

      const tooLong = await sendSurvey({ ...survey(), name: "n".repeat(SURVEY_SAVE_MAX_STRING_LENGTH + 1) });
      expect(tooLong.status).toBe(400);
      expect((await problem(tooLong)).invalid_params).toEqual([
        {
          name: "name",
          reason: `Too big: expected string to have <=${SURVEY_SAVE_MAX_STRING_LENGTH} characters`,
        },
      ]);
    });

    test(`takes an object of ${SURVEY_SAVE_MAX_OBJECT_KEYS} keys and names one wider`, async () => {
      const withMetadataKeys = (count: number) => ({
        ...survey(),
        metadata: {
          title: Object.fromEntries([
            ["default", "Title"],
            ...Array.from({ length: count - 1 }, (_, index) => [`l${index}`, "Title"]),
          ]),
        },
      });

      expect((await sendSurvey(withMetadataKeys(SURVEY_SAVE_MAX_OBJECT_KEYS))).status).toBe(200);

      const tooWide = await sendSurvey(withMetadataKeys(SURVEY_SAVE_MAX_OBJECT_KEYS + 1));
      expect(tooWide.status).toBe(400);
      expect((await problem(tooWide)).invalid_params).toEqual([
        {
          name: "metadata.title",
          reason: `Too big: expected object to have <=${SURVEY_SAVE_MAX_OBJECT_KEYS} entries`,
        },
      ]);
    });

    test("refuses a number JSON reads as infinite", async () => {
      const body = JSON.stringify(survey()).replace(/"delay":\d+/, '"delay":1e999');
      expect(body).toContain('"delay":1e999');

      const response = await sendSurvey(body);

      expect(response.status).toBe(400);
      expect(write).not.toHaveBeenCalled();
    });

    test(`holds an integer column to ${SURVEY_SAVE_MAX_INT_COLUMN}`, async () => {
      expect((await sendSurvey({ ...survey(), recontactDays: SURVEY_SAVE_MAX_INT_COLUMN })).status).toBe(200);

      const tooBig = await sendSurvey({ ...survey(), recontactDays: SURVEY_SAVE_MAX_INT_COLUMN + 1 });
      expect(tooBig.status).toBe(400);
      expect((await problem(tooBig)).invalid_params).toEqual([
        { name: "recontactDays", reason: `Too big: expected number to be <=${SURVEY_SAVE_MAX_INT_COLUMN}` },
      ]);
    });
  });
});

describe("Restricted surveys in the survey's targeting (ENG-7539)", () => {
  const RESTRICTED_ID = "clsurvey99999999999999999";
  const surveyRule = (surveyIds: string[], hidden: Record<string, number> = {}) => [
    {
      id: "clfilter0000000000000009",
      connector: null,
      resource: {
        id: "clresource00000000000009",
        root: { type: "surveyInteraction" as const },
        qualifier: { operator: "haveCompleted" as const },
        value: {
          surveyScope: "specific" as const,
          surveyIds,
          within: { amount: 30, unit: "days" as const },
          ...hidden,
        },
      },
    },
  ];
  const appSurvey = (filters: unknown[], status: TSurvey["status"] = "inProgress") => {
    const survey = buildSavedSurvey({ status, type: "app" });
    return { ...survey, segment: { ...survey.segment!, filters } } as TSurvey;
  };

  test.each(ROUTES)(
    "%s refuses a new Restricted survey in the survey's own private segment as a 400",
    async (_label, route, url) => {
      mocks.getSurvey.mockResolvedValue(storedSurvey({ type: "app" }));
      mocks.assertNoAddedRestrictedSurveyReferences.mockRejectedValue(
        new SegmentRuleRefusedError(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE)
      );

      const status = route === PUT ? "inProgress" : "draft";
      const response = await send(route, url, appSurvey(surveyRule([RESTRICTED_ID]), status));

      expect(response.status).toBe(400);
      const body = await problem(response);
      expect(body.detail).toBe(RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE);
      expect(body.invalid_params).toEqual([
        { name: "segment.filters", reason: RESTRICTED_SURVEY_IN_SEGMENT_MESSAGE },
      ]);
      expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(
        surveyRule([RESTRICTED_ID]),
        [],
        { ownSurveyIds: [SURVEY_ID], workspaceIds: [WORKSPACE_ID] }
      );
      expect(mocks.updateSurvey).not.toHaveBeenCalled();
      expect(mocks.updateSurveyDraft).not.toHaveBeenCalled();
    }
  );

  test("checks the sent tree against the private segment's stored one", async () => {
    const stored = surveyRule([SURVEY_ID]);
    mocks.getSurvey.mockResolvedValue(appSurvey(stored));

    const sent = surveyRule([SURVEY_ID, RESTRICTED_ID]);
    expect((await save(appSurvey(sent))).status).toBe(200);

    expect(mocks.assertNoAddedRestrictedSurveyReferences).toHaveBeenCalledWith(sent, stored, {
      ownSurveyIds: [SURVEY_ID],
      workspaceIds: [WORKSPACE_ID],
    });
  });

  test("a save on a shared segment doesn't check it for Restricted surveys", async () => {
    const shared = appSurvey(surveyRule([RESTRICTED_ID]));
    const sharedSurvey = { ...shared, segment: { ...shared.segment!, isPrivate: false } } as TSurvey;
    mocks.getSurvey.mockResolvedValue(sharedSurvey);

    expect((await save(sharedSurvey)).status).toBe(200);

    expect(mocks.assertNoAddedRestrictedSurveyReferences).not.toHaveBeenCalled();
  });

  test("a link survey's save doesn't check its segment for Restricted surveys", async () => {
    expect((await save(buildSavedSurvey({ status: "inProgress", type: "link" }))).status).toBe(200);

    expect(mocks.assertNoAddedRestrictedSurveyReferences).not.toHaveBeenCalled();
  });

  test("takes back a locked rule that holds no survey the editor sees", async () => {
    mocks.getSurvey.mockResolvedValue(storedSurvey({ type: "app" }));

    const response = await save(appSurvey(surveyRule([], { hiddenSurveyCount: 2 })));

    expect(response.status).toBe(200);
  });

  test.each(ROUTES)(
    "%s answers the saved survey with its segment redacted for the saver",
    async (_l, route, url) => {
      const redacted = surveyRule([], { hiddenSurveyCount: 1 });
      mocks.redactSurveySegmentForViewer.mockImplementation(async (survey: TSurvey) => ({
        ...survey,
        segment: { ...survey.segment!, filters: redacted },
      }));

      const status = route === PUT ? "inProgress" : "draft";
      const response = await send(route, url, buildSavedSurvey({ status }));

      expect(response.status).toBe(200);
      expect((await response.json()).data.segment.filters).toEqual(redacted);
      expect(mocks.getUserVisibleSurveyWhere).toHaveBeenCalledWith(USER_ID, ORG_ID);
      expect(mocks.redactSurveySegmentForViewer).toHaveBeenCalledWith(
        expect.objectContaining({ id: SURVEY_ID }),
        {
          workspaceId: WORKSPACE_ID,
          visibleSurveyWhere: VISIBLE_WHERE,
        }
      );
    }
  );
});
