import {
  type TLanguageUpsertArgs,
  type TLanguageUpsertReturn,
  type TSurveyUpdateReturn,
  createBody,
  currentSurvey,
  readBackUpdatedSurvey,
  workspaceId,
} from "./__mocks__/patch-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getActionClasses } from "@/lib/actionClass/service";
import { scheduleFeedbackSourceReconciliation } from "@/lib/feedback-source/mapping-reconciliation";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import {
  getWorkspaceContactDirectory,
  getWorkspaceContactDirectoryId,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getExternalUrlsPermission } from "@/modules/survey/lib/permission";
import {
  isSurveySchedulingDue,
  normalizeSurveyScheduling,
  reconcileDueSurveySchedules,
} from "@/modules/survey/scheduling/lib/survey-scheduling";
import { executeV3SurveyPatch } from "./patch";
import { patchV3Survey } from "./patch-entry";
import { areV3SurveyTargetingFiltersEqual, resolveV3ContactsEntitlement } from "./targeting";

describe("patchV3Survey", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    // The survey's segment sits in the workspace's own directory unless a test says otherwise.
    vi.mocked(getWorkspaceContactDirectoryId).mockResolvedValue("dir_1");
    vi.mocked(prisma.segment.findUnique).mockResolvedValue({ directoryId: "dir_1" } as never);
    vi.mocked(prisma.language.upsert).mockImplementation(
      (args: TLanguageUpsertArgs): TLanguageUpsertReturn => {
        const workspaceIdCode = args.where.workspaceId_code;
        if (!workspaceIdCode) {
          throw new Error("Expected workspaceId_code upsert selector");
        }

        return Promise.resolve({
          id:
            workspaceIdCode.code === "en-US"
              ? "cllangenus000000000000000"
              : `cllang${workspaceIdCode.code.toLowerCase().replaceAll("-", "")}`,
          code: workspaceIdCode.code,
          alias: null,
          workspaceId: workspaceIdCode.workspaceId,
          createdAt: new Date("2026-04-21T10:00:00.000Z"),
          updatedAt: new Date("2026-04-21T10:00:00.000Z"),
        }) as TLanguageUpsertReturn;
      }
    );
    vi.mocked(prisma.survey.update).mockImplementation(
      (): TSurveyUpdateReturn => Promise.resolve({ id: currentSurvey.id }) as unknown as TSurveyUpdateReturn
    );
    vi.mocked(prisma.survey.findUniqueOrThrow).mockImplementation((() =>
      Promise.resolve(
        readBackUpdatedSurvey(vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data)
      )) as unknown as typeof prisma.survey.findUniqueOrThrow);
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
    // ENG-1837: the patch reconciles the EmbeddedData rows in the same transaction as the survey
    // write, so the models that reconcile touches have to answer. Left as the real reconcile rather
    // than a module mock, so these tests keep proving it runs through the transaction's client.
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.surveyEmbeddedData.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.surveyEmbeddedData.create).mockResolvedValue({} as never);
    vi.mocked(prisma.embeddedData.create).mockResolvedValue({ id: "ed_1" } as never);
    vi.mocked(prisma.embeddedData.deleteMany).mockResolvedValue({ count: 0 });
    vi.mocked(prisma.embeddedData.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(normalizeSurveyScheduling).mockImplementation(({ closeOn, publishOn }) => ({
      closeOn,
      publishOn,
    }));
    vi.mocked(isSurveySchedulingDue).mockReturnValue(false);
    vi.mocked(reconcileDueSurveySchedules).mockResolvedValue({
      closedCount: 0,
      publishedCount: 0,
      surveyUpdated: false,
    });
    vi.mocked(getOrganizationByWorkspaceId).mockResolvedValue({
      id: "org_1",
      name: "Organization",
      createdAt: new Date(),
      updatedAt: new Date(),
      billing: {
        limits: { monthly: { responses: 1000 }, workspaces: 1 },
        stripeCustomerId: null,
        usageCycleAnchor: null,
      },
      isAISmartToolsEnabled: false,
      whitelabel: undefined,
    });
    vi.mocked(getExternalUrlsPermission).mockResolvedValue(true);
    vi.mocked(getIsQuotasEnabled).mockResolvedValue(true);
    vi.mocked(getActionClasses).mockResolvedValue([]);
    vi.mocked(resolveV3ContactsEntitlement).mockResolvedValue({
      resolvedOrganizationId: "org_1",
      isContactsEnabled: true,
    });
    vi.mocked(areV3SurveyTargetingFiltersEqual).mockReturnValue(true);
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({ id: "dir_1", matchingKey: "email" });
  });

  describe("Embedded Data reconcile", () => {
    test("writes a row and a link for a variable the patch adds", async () => {
      await patchV3Survey(
        currentSurvey,
        { variables: [{ id: "clvar123456789012345678901", name: "score", type: "number", value: 7 }] },
        { requestId: "req_qa", organizationId: "org_1" }
      );

      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            surveyId: currentSurvey.id,
            // Never the client payload's workspace — the stored survey's (ENG-1749).
            workspaceId: currentSurvey.workspaceId,
            name: "score",
            source: "computed",
            dataType: "number",
          }),
        })
      );
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            surveyId: currentSurvey.id,
            // A variable is addressed by its cuid, which is what recall tokens and responses use.
            storageKey: "clvar123456789012345678901",
          }),
        })
      );
    });

    test("writes a row and a link for a hidden field the patch adds", async () => {
      await patchV3Survey(
        currentSurvey,
        { hiddenFields: { enabled: true, fieldIds: ["utm_source"] } },
        { requestId: "req_qa", organizationId: "org_1" }
      );

      expect(prisma.embeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ name: "utm_source", source: "ingested", dataType: "string" }),
        })
      );
      expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ storageKey: "utm_source" }) })
      );
    });

    test("a patch that omits the fields keeps the survey's existing rows", async () => {
      // ENG-2412 moved the reconcile onto the patch document rather than the persisted row. That is
      // safe here because `prepareV3SurveyPatchInput` merges the patch over the current survey first,
      // so a body carrying only `name` still arrives with the survey's declared fields intact — this
      // asserts the two halves agree, since a raw read of the request body would unlink everything.
      vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValueOnce([
        {
          id: "link_1",
          storageKey: "utm_source",
          order: 0,
          embeddedData: {
            id: "ed_existing",
            surveyId: currentSurvey.id,
            // Local, so no library key and no lock — the two columns ENG-3228 added to this select.
            key: null,
            name: "utm_source",
            source: "ingested",
            dataType: "string",
            defaultValue: null,
            locked: false,
          },
        },
      ] as never);

      await patchV3Survey(
        { ...currentSurvey, hiddenFields: { enabled: true, fieldIds: ["utm_source"] } },
        { name: "Renamed" },
        { requestId: "req_qa", organizationId: "org_1" }
      );

      expect(prisma.surveyEmbeddedData.deleteMany).not.toHaveBeenCalled();
      expect(prisma.embeddedData.create).not.toHaveBeenCalled();
    });
  });

  // ENG-2064: this route writes blocks directly instead of going through updateSurveyInternal, so
  // without its own call a survey edited over the v3 API would leave its feedback-source mappings
  // stale — and the API is exactly the surface an automation changes questions from.
  test("reconciles feedback-source mappings against the persisted blocks", async () => {
    await patchV3Survey(
      currentSurvey,
      { name: "renamed via v3" },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    // Pinned to the stored blocks rather than `expect.any(Array)`: this patch carries no `blocks` at
    // all, so reconciling against the request payload would pass `undefined` — which `expect.any(Array)`
    // would have caught, but so would any other array, including an empty one. The value is what
    // matters here, because reconciling an empty block list deletes every mapping the survey has.
    // The workspaceId is what scopes the deferred re-read of the survey to its tenant.
    expect(scheduleFeedbackSourceReconciliation).toHaveBeenCalledWith(
      currentSurvey.id,
      currentSurvey.workspaceId,
      // ENG-6782: the stored blocks now arrive coded, which is what the write carried.
      vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data.blocks
    );
    expect(currentSurvey.blocks.length).toBeGreaterThan(0);
  });

  // ENG-6845: inside a caller's transaction nothing is committed when the patch returns, so the
  // feedback-source reconciliation would diff mappings against blocks that may yet roll back.
  test("under a caller's transaction, writes through it and reconciles feedback sources only after it commits", async () => {
    const afterCommitEffects: Array<() => Promise<unknown>> = [];

    await executeV3SurveyPatch({
      currentSurvey,
      document: {
        name: "Renamed in the caller's transaction",
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        startLogic: [],
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
      },
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_outer_tx",
      transaction: {
        tx: prisma as unknown as Prisma.TransactionClient,
        afterCommit: (effect) => afterCommitEffects.push(effect),
      },
    });

    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.survey.update).toHaveBeenCalledTimes(1);
    expect(scheduleFeedbackSourceReconciliation).not.toHaveBeenCalled();

    expect(afterCommitEffects).toHaveLength(1);
    await afterCommitEffects[0]();
    expect(scheduleFeedbackSourceReconciliation).toHaveBeenCalledWith(
      currentSurvey.id,
      currentSurvey.workspaceId,
      expect.arrayContaining([expect.objectContaining({ id: currentSurvey.blocks[0].id })])
    );
  });

  test("patches metadata and hidden fields through v3 persistence", async () => {
    await patchV3Survey(
      currentSurvey,
      {
        metadata: {
          title: { "en-US": "MCP QA title" },
        },
        hiddenFields: { enabled: true, fieldIds: ["utm_source"] },
      },
      { requestId: "req_qa", organizationId: "org_1" }
    );

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: {
            title: { default: "MCP QA title" },
          },
        }),
      })
    );
    // The hidden field has no column any more; it lands as a row.
    expect(prisma.surveyEmbeddedData.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ storageKey: "utm_source" }) })
    );
  });

  test("maps the prepared v3 patch onto the existing internal survey", async () => {
    await patchV3Survey(
      currentSurvey,
      {
        name: "Updated Feedback",
        metadata: {
          title: { "en-US": "Updated Feedback", "de-DE": "Aktualisiertes Feedback" },
        },
        languages: [{ code: "de-DE", enabled: true }],
        blocks: [
          {
            ...createBody.blocks[0],
            elements: [
              {
                ...createBody.blocks[0].elements[0],
                headline: {
                  "en-US": "What should we improve?",
                  "de-DE": "Was sollen wir verbessern?",
                },
              },
            ],
          },
        ],
      },
      { requestId: "req_1", organizationId: "org_1" }
    );

    expect(prisma.language.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId_code: { workspaceId, code: "de-DE" } },
        create: { workspaceId, code: "de-DE", alias: null },
      })
    );
    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: currentSurvey.id, archivedAt: null, purgingAt: null },
        data: expect.objectContaining({
          name: "Updated Feedback",
          metadata: {
            title: { default: "Updated Feedback", "de-DE": "Aktualisiertes Feedback" },
          },
          blocks: [
            expect.objectContaining({
              elements: [
                expect.objectContaining({
                  headline: { default: "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
                }),
              ],
            }),
          ],
          languages: expect.objectContaining({
            create: [
              expect.objectContaining({
                default: false,
                enabled: true,
                languageId: "cllangdede",
              }),
            ],
            updateMany: expect.arrayContaining([
              expect.objectContaining({
                data: { default: true, enabled: true },
              }),
            ]),
          }),
        }),
      })
    );
    expect(getExternalUrlsPermission).not.toHaveBeenCalled();
  });

  test("removes languages that are no longer present in the v3 survey document", async () => {
    const currentSurveyWithGerman = {
      ...currentSurvey,
      languages: [
        ...currentSurvey.languages,
        {
          language: {
            id: "cllangdede",
            code: "de-DE",
            alias: null,
            workspaceId,
            createdAt: new Date("2026-04-21T10:00:00.000Z"),
            updatedAt: new Date("2026-04-21T10:00:00.000Z"),
          },
          default: false,
          enabled: true,
        },
      ],
    };

    await executeV3SurveyPatch({
      currentSurvey: currentSurveyWithGerman,
      document: {
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: currentSurvey.blocks,
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
      },
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_1",
    });

    expect(prisma.survey.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          languages: expect.objectContaining({
            deleteMany: [{ languageId: "cllangdede" }],
          }),
        }),
      })
    );
  });

  test("carries stored codes over a replaced block by id and codes what is new (ENG-6782)", async () => {
    const storedElement = {
      id: "q-single",
      type: "multipleChoiceSingle",
      code: "age",
      headline: { default: "Age?" },
      required: true,
      choices: [
        { id: "c1", code: "1", label: { default: "Young" } },
        { id: "c2", code: "2", label: { default: "Old" } },
      ],
    };
    const replacedElement = {
      ...storedElement,
      code: undefined,
      choices: [
        { id: "c1", label: { default: "Young" } },
        { id: "c2", label: { default: "Old" } },
        { id: "c3", label: { default: "Ancient" } },
      ],
    };
    const newElement = { id: "q-new", type: "openText", headline: { default: "Why?" }, required: false };

    await executeV3SurveyPatch({
      currentSurvey: {
        ...currentSurvey,
        blocks: [{ id: "block-1", name: "Block 1", elements: [storedElement] }],
      } as unknown as TSurvey,
      document: {
        name: currentSurvey.name,
        status: currentSurvey.status,
        metadata: currentSurvey.metadata,
        defaultLanguage: "en-US",
        languages: [{ code: "en-US", enabled: true }],
        showLanguageSwitch: null,
        autoSelectLanguage: null,
        welcomeCard: currentSurvey.welcomeCard,
        blocks: [{ id: "block-1", name: "Block 1", elements: [replacedElement, newElement] }],
        endings: currentSurvey.endings,
        hiddenFields: currentSurvey.hiddenFields,
        variables: currentSurvey.variables,
        startLogic: [],
      } as unknown as Parameters<typeof executeV3SurveyPatch>[0]["document"],
      languageRequests: [{ code: "en-US", default: true, enabled: true }],
      requestId: "req_1",
    });

    const written = vi.mocked(prisma.survey.update).mock.calls.at(0)?.[0].data.blocks as {
      elements: { id: string; code?: string; choices?: { code?: string }[] }[];
    }[];
    const [single, added] = written[0].elements;
    expect(single.code).toBe("age");
    expect(single.choices?.map((choice) => choice.code)).toEqual(["1", "2", "3"]);
    expect(added.code).toBe("q1");
  });
});
