import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  CONTACT_DIRECTORY_MISSING_MESSAGE,
  getWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { SurveyImportInputError } from "@/modules/survey/import/core/errors";
import type { TFormbricksFileReferences } from "./envelope";
import { applyFormbricksFileReferences, planFormbricksFileReferences } from "./resolve";

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  getWorkspaceContactDirectory: vi.fn(),
}));

const WORKSPACE_ID = "clxx1234567890123456789012";

beforeEach(() => {
  vi.mocked(getWorkspaceContactDirectory).mockResolvedValue({
    id: "cldirectory0000000000001",
    matchingKey: "email",
  });
});

/** The resolver's reads, as this test reaches them: the workspace has none of the references yet. */
const emptyReader = () => ({
  actionClass: { findMany: vi.fn(() => Promise.resolve([])) },
  contactAttributeKey: {
    findMany: vi.fn<() => Promise<{ key: string }[]>>(() => Promise.resolve([])),
    count: vi.fn(() => Promise.resolve(0)),
  },
  language: { findMany: vi.fn(() => Promise.resolve([])) },
  embeddedData: {},
  $queryRaw: vi.fn(),
});

/** A survey whose targeting names one contact attribute key. */
const surveyTargeting = (key: string) => ({
  type: "app",
  defaultLanguage: "en-US",
  targeting: {
    filters: [
      {
        id: "clfilter0000000000000001",
        connector: null,
        resource: {
          id: "clresource00000000000001",
          root: { type: "attribute", contactAttributeKey: key },
          qualifier: { operator: "equals" },
          value: "pro",
        },
      },
    ],
  },
});

const references = (attributeKeys: { key: string; name: string | null }[]): TFormbricksFileReferences => ({
  actionClasses: [],
  attributeKeys: attributeKeys.map(({ key, name }) => ({
    key,
    name,
    description: null,
    dataType: "string",
  })),
  embeddedFields: [],
  languages: [],
});

describe("planFormbricksFileReferences", () => {
  test("creates an attribute key a file names more than once once, with its first definition", async () => {
    const plan = await planFormbricksFileReferences(emptyReader() as never, {
      workspaceId: WORKSPACE_ID,
      survey: surveyTargeting("plan"),
      references: references([
        { key: "plan", name: "Plan" },
        { key: "plan", name: "Plan, again" },
      ]),
      t: (key: string) => key,
      fieldPrefix: null,
    });

    expect(plan.attributeKeysToCreate).toEqual([
      { key: "plan", name: "Plan", description: null, dataType: "string" },
    ]);
    expect(plan.issues.filter((issue) => issue.code === "attribute_key_created")).toHaveLength(1);
  });

  test.each([
    ["one that is not a safe identifier", "Plan Tier"],
    ["one reserved for a future default attribute", "user_id"],
  ])("refuses to create %s, as every other way of creating a key does", async (_what, key) => {
    const refusal = await planFormbricksFileReferences(emptyReader() as never, {
      workspaceId: WORKSPACE_ID,
      survey: surveyTargeting(key),
      references: references([{ key, name: null }]),
      t: (text: string) => text,
      fieldPrefix: "file",
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyImportInputError);
    expect((refusal as SurveyImportInputError).invalidParams).toEqual([
      expect.objectContaining({ name: "file.references.attributeKeys.0.key" }),
    ]);
  });

  test("names a refused key at its place in the file, past keys the survey doesn't use", async () => {
    const refusal = await planFormbricksFileReferences(emptyReader() as never, {
      workspaceId: WORKSPACE_ID,
      survey: surveyTargeting("Plan Tier"),
      references: references([
        { key: "unused", name: null },
        { key: "Plan Tier", name: null },
      ]),
      t: (text: string) => text,
      fieldPrefix: "file",
    }).catch((error: unknown) => error);

    expect((refusal as SurveyImportInputError).invalidParams).toEqual([
      expect.objectContaining({ name: "file.references.attributeKeys.1.key" }),
    ]);
  });

  test("plans a language the file names in the canonical spelling the create looks it up by", async () => {
    const plan = await planFormbricksFileReferences(emptyReader() as never, {
      workspaceId: WORKSPACE_ID,
      survey: { type: "link", defaultLanguage: "en-US", languages: [{ code: "en-US" }, { code: "de-de" }] },
      references: { ...references([]), languages: [{ code: "de-de", alias: "German" }] },
      t: (key: string) => key,
      fieldPrefix: null,
    });

    expect(plan.languagesToCreate).toEqual([{ code: "de-DE", alias: "German" }]);
  });

  test("refuses targeting by attribute keys when the workspace has no contact directory", async () => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);
    const reader = emptyReader();

    const refusal = await planFormbricksFileReferences(reader as never, {
      workspaceId: WORKSPACE_ID,
      survey: surveyTargeting("email"),
      references: references([{ key: "email", name: "Email" }]),
      t: (text: string) => text,
      fieldPrefix: "file",
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyImportInputError);
    expect((refusal as SurveyImportInputError).message).toBe(CONTACT_DIRECTORY_MISSING_MESSAGE);
    expect(reader.contactAttributeKey.findMany).not.toHaveBeenCalled();
  });

  test("imports a survey without targeting into a workspace with no contact directory", async () => {
    vi.mocked(getWorkspaceContactDirectory).mockResolvedValue(null);

    const plan = await planFormbricksFileReferences(emptyReader() as never, {
      workspaceId: WORKSPACE_ID,
      survey: { type: "link", defaultLanguage: "en-US" },
      references: references([]),
      t: (text: string) => text,
      fieldPrefix: null,
    });

    expect(plan.attributeKeysToCreate).toEqual([]);
  });

  test("links a key the workspace already has, whatever it is called", async () => {
    const reader = emptyReader();
    reader.contactAttributeKey.findMany.mockResolvedValue([{ key: "userId" }]);

    const plan = await planFormbricksFileReferences(reader as never, {
      workspaceId: WORKSPACE_ID,
      survey: surveyTargeting("userId"),
      references: references([{ key: "userId", name: "User Id" }]),
      t: (text: string) => text,
      fieldPrefix: null,
    });

    expect(plan.attributeKeysToCreate).toEqual([]);
  });
});

const plannedCodeAction = {
  name: "Pricing page",
  description: null,
  type: "code" as const,
  key: "pricing",
  noCodeConfig: null,
};

const planOf = (actionClasses: Map<string, { create: typeof plannedCodeAction }>) => ({
  actionClasses,
  attributeKeysToCreate: [],
  attributeKeyDirectoryId: null,
  languagesToCreate: [],
  issues: [],
});

describe("applyFormbricksFileReferences", () => {
  test("links a concurrent create by its key, never a same-named action class of another key", async () => {
    const tx = {
      actionClass: {
        // The insert skipped: another transaction took the name or the key after this one's plan.
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() =>
          Promise.resolve([
            { id: "action_other", type: "noCode", key: null, noCodeConfig: { type: "click" } },
            { id: "action_same", type: "code", key: "pricing", noCodeConfig: null },
          ])
        ),
      },
    } as never;

    const applied = await applyFormbricksFileReferences(
      tx,
      WORKSPACE_ID,
      planOf(new Map([["file_action_1", { create: plannedCodeAction }]]))
    );

    expect(applied.actionClassIds.get("file_action_1")).toBe("action_same");
    // It is not this import's to report as created.
    expect(applied.created.actionClasses).toEqual([]);
  });

  test("refuses, rather than link, when only a same-named action class of another identity took the name", async () => {
    const tx = {
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() =>
          Promise.resolve([
            { id: "action_other", type: "noCode", key: null, noCodeConfig: { type: "click" } },
          ])
        ),
      },
    } as never;

    await expect(
      applyFormbricksFileReferences(
        tx,
        WORKSPACE_ID,
        planOf(new Map([["file_action_1", { create: plannedCodeAction }]]))
      )
    ).rejects.toBeInstanceOf(SurveyImportInputError);
  });

  test("keeps a keyless code action and a no-code action distinct when both were skipped", async () => {
    const tx = {
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() =>
          Promise.resolve([
            { id: "code_row", type: "code", key: null, noCodeConfig: null },
            { id: "nocode_row", type: "noCode", key: null, noCodeConfig: null },
          ])
        ),
      },
    } as never;

    const applied = await applyFormbricksFileReferences(tx, WORKSPACE_ID, {
      actionClasses: new Map([
        [
          "file_code",
          { create: { name: "Code action", description: null, type: "code", key: null, noCodeConfig: null } },
        ],
        [
          "file_nocode",
          {
            create: {
              name: "No-code action",
              description: null,
              type: "noCode",
              key: null,
              noCodeConfig: null,
            },
          },
        ],
      ]),
      attributeKeysToCreate: [],
      attributeKeyDirectoryId: null,
      languagesToCreate: [],
      issues: [],
    });

    expect(applied.actionClassIds.get("file_code")).toBe("code_row");
    expect(applied.actionClassIds.get("file_nocode")).toBe("nocode_row");
  });

  test("names an attribute key the file gives no name after its key, as the other create paths do", async () => {
    const createManyAndReturn = vi.fn(() => Promise.resolve([{ key: "plan_tier" }]));
    const tx = {
      $executeRaw: vi.fn(() => Promise.resolve(0)),
      workspace: {
        findUnique: vi.fn(() => Promise.resolve({ contactDirectory: { id: "dir-1", matchingKey: "email" } })),
      },
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      contactAttributeKey: { count: vi.fn(() => Promise.resolve(0)), createManyAndReturn },
      language: { createManyAndReturn: vi.fn(() => Promise.resolve([])) },
    } as never;

    await applyFormbricksFileReferences(tx, WORKSPACE_ID, {
      actionClasses: new Map(),
      attributeKeysToCreate: [{ key: "plan_tier", name: null, description: null, dataType: "string" }],
      attributeKeyDirectoryId: "dir-1",
      languagesToCreate: [],
      issues: [],
    });

    expect(createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({ data: [expect.objectContaining({ key: "plan_tier", name: "Plan Tier" })] })
    );
  });

  // Keys belong to the workspace's contact directory, with the workspace as their origin; the cap and
  // its lock are the directory's, which every workspace on it shares.
  test("creates attribute keys in the workspace's directory and caps them per directory", async () => {
    const createManyAndReturn = vi.fn(() => Promise.resolve([{ key: "plan" }]));
    const count = vi.fn(() => Promise.resolve(0));
    const executeRaw = vi.fn(() => Promise.resolve(0));
    const tx = {
      $executeRaw: executeRaw,
      workspace: {
        findUnique: vi.fn(() => Promise.resolve({ contactDirectory: { id: "dir-1", matchingKey: "email" } })),
      },
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      contactAttributeKey: { count, createManyAndReturn },
      language: { createManyAndReturn: vi.fn(() => Promise.resolve([])) },
    } as never;

    await applyFormbricksFileReferences(tx, WORKSPACE_ID, {
      actionClasses: new Map(),
      attributeKeysToCreate: [{ key: "plan", name: "Plan", description: null, dataType: "string" }],
      attributeKeyDirectoryId: "dir-1",
      languagesToCreate: [],
      issues: [],
    });

    expect(count).toHaveBeenCalledWith({ where: { directoryId: "dir-1" } });
    // After the workspace lock: the cap lock on the directory.
    expect(executeRaw.mock.calls.flat()).toContain("survey-import:attribute-keys:dir-1");
    expect(createManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [expect.objectContaining({ key: "plan", directoryId: "dir-1", workspaceId: WORKSPACE_ID })],
      })
    );
  });

  test("creates no attribute key once the workspace has no directory", async () => {
    const createManyAndReturn = vi.fn(() => Promise.resolve([]));
    const tx = {
      $executeRaw: vi.fn(() => Promise.resolve(0)),
      // The workspace was removed from its directory after the plan.
      workspace: { findUnique: vi.fn(() => Promise.resolve({ contactDirectory: null })) },
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      contactAttributeKey: { count: vi.fn(() => Promise.resolve(0)), createManyAndReturn },
      language: { createManyAndReturn: vi.fn(() => Promise.resolve([])) },
    } as never;

    await expect(
      applyFormbricksFileReferences(tx, WORKSPACE_ID, {
        actionClasses: new Map(),
        attributeKeysToCreate: [{ key: "plan", name: "Plan", description: null, dataType: "string" }],
        attributeKeyDirectoryId: "dir-1",
        languagesToCreate: [],
        issues: [],
      })
    ).rejects.toBeInstanceOf(SurveyImportInputError);
    expect(createManyAndReturn).not.toHaveBeenCalled();
  });

  test("refuses when the workspace moved to another directory after the plan", async () => {
    const createManyAndReturn = vi.fn(() => Promise.resolve([]));
    const tx = {
      $executeRaw: vi.fn(() => Promise.resolve(0)),
      workspace: {
        findUnique: vi.fn(() => Promise.resolve({ contactDirectory: { id: "dir-2", matchingKey: "email" } })),
      },
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      contactAttributeKey: { count: vi.fn(() => Promise.resolve(0)), createManyAndReturn },
      language: { createManyAndReturn: vi.fn(() => Promise.resolve([])) },
    } as never;

    // The plan matched "plan" in dir-1 and creates nothing; the survey's filter still needs it.
    const refusal = await applyFormbricksFileReferences(tx, WORKSPACE_ID, {
      actionClasses: new Map(),
      attributeKeysToCreate: [],
      attributeKeyDirectoryId: "dir-1",
      languagesToCreate: [],
      issues: [],
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyImportInputError);
    expect(createManyAndReturn).not.toHaveBeenCalled();
  });

  test("holds the directory's attribute key cap again inside the transaction, under a lock", async () => {
    const executeRaw = vi.fn(() => Promise.resolve(0));
    const createManyAndReturn = vi.fn(() => Promise.resolve([]));
    const tx = {
      $executeRaw: executeRaw,
      workspace: {
        findUnique: vi.fn(() => Promise.resolve({ contactDirectory: { id: "dir-1", matchingKey: "email" } })),
      },
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      // Another import filled the workspace between this one's plan and its write.
      contactAttributeKey: { count: vi.fn(() => Promise.resolve(150)), createManyAndReturn },
      language: { createManyAndReturn: vi.fn(() => Promise.resolve([])) },
    } as never;

    const refusal = await applyFormbricksFileReferences(tx, WORKSPACE_ID, {
      actionClasses: new Map(),
      attributeKeysToCreate: [{ key: "plan", name: "Plan", description: null, dataType: "string" }],
      attributeKeyDirectoryId: "dir-1",
      languagesToCreate: [],
      issues: [],
    }).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(SurveyImportInputError);
    expect(executeRaw).toHaveBeenCalled();
    expect(createManyAndReturn).not.toHaveBeenCalled();
  });

  test("reports only the attribute keys and languages this transaction inserted", async () => {
    const tx = {
      actionClass: {
        createManyAndReturn: vi.fn(() => Promise.resolve([])),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      // One of each was skipped: another import inserted it first.
      $executeRaw: vi.fn(() => Promise.resolve(0)),
      workspace: {
        findUnique: vi.fn(() => Promise.resolve({ contactDirectory: { id: "dir-1", matchingKey: "email" } })),
      },
      contactAttributeKey: {
        count: vi.fn(() => Promise.resolve(0)),
        createManyAndReturn: vi.fn(() => Promise.resolve([{ key: "plan" }])),
      },
      language: { createManyAndReturn: vi.fn(() => Promise.resolve([{ code: "de-DE" }])) },
    } as never;

    const applied = await applyFormbricksFileReferences(tx, WORKSPACE_ID, {
      actionClasses: new Map(),
      attributeKeysToCreate: [
        { key: "plan", name: "Plan", description: null, dataType: "string" },
        { key: "seat", name: "Seat", description: null, dataType: "string" },
      ],
      attributeKeyDirectoryId: "dir-1",
      languagesToCreate: [
        { code: "de-DE", alias: "German" },
        { code: "fr-FR", alias: "French" },
      ],
      issues: [],
    });

    expect(applied.created.attributeKeys).toEqual(["plan"]);
    expect(applied.created.languages).toEqual(["de-DE"]);
  });
});
