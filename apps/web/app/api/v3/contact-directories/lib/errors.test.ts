import { describe, expect, test, vi } from "vitest";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryChangedError,
  ContactDirectoryContentsNotWritableError,
  ContactDirectoryNameRequiredError,
  ContactDirectoryNameTakenError,
  ContactDirectoryNotFoundError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
  ContactDirectoryWorkspacesInOtherDirectoryError,
  ContactDirectoryWorkspacesNotFoundError,
  ContactDirectoryWorkspacesNotMovableError,
} from "@/modules/ee/contacts/directories/lib/directory-errors";
import { contactDirectoryErrorToProblem } from "./errors";

vi.mock("server-only", () => ({}));

const requestId = "req_1";
const instance = "/api/v3/contact-directories/clcd1234567890123456789012";
const workspaceIds = ["clws1234567890123456789012", "clws2234567890123456789012"];

const problemFor = async (error: unknown) => {
  const response = contactDirectoryErrorToProblem(error, requestId, instance);
  expect(response).not.toBeNull();
  return { status: response!.status, body: await response!.json() };
};

describe("contactDirectoryErrorToProblem", () => {
  test("a missing name is a 422 naming the name field", async () => {
    const error = new ContactDirectoryNameRequiredError();
    expect(error.name).toBe("ContactDirectoryNameRequiredError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(422);
    expect(body).toMatchObject({
      status: 422,
      code: "contact_directory_name_required",
      detail: "A contact directory needs a name",
      instance,
      requestId,
      invalid_params: [
        { name: "name", reason: "A contact directory needs a name", code: "missing_required_field" },
      ],
    });
  });

  test("a taken name is a 409 contact_directory_name_taken", async () => {
    const error = new ContactDirectoryNameTakenError();
    expect(error.name).toBe("ContactDirectoryNameTakenError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: "contact_directory_name_taken",
      detail: "A contact directory with this name already exists in the organization",
      instance,
    });
  });

  test("unknown workspaces are a 422 invalid_reference on workspaceIds", async () => {
    const error = new ContactDirectoryWorkspacesNotFoundError(workspaceIds);
    expect(error.name).toBe("ContactDirectoryWorkspacesNotFoundError");
    expect(error.workspaceIds).toEqual(workspaceIds);

    const { status, body } = await problemFor(error);

    expect(status).toBe(422);
    expect(body).toMatchObject({
      code: "unprocessable_content",
      invalid_params: [
        {
          name: "workspaceIds",
          reason: "Some workspaces were not found in the organization",
          code: "invalid_reference",
        },
      ],
    });
  });

  test("workspaces that can't move are a 409 naming them", async () => {
    const error = new ContactDirectoryWorkspacesNotMovableError(workspaceIds);
    expect(error.name).toBe("ContactDirectoryWorkspacesNotMovableError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: "contact_directory_workspace_not_movable",
      detail: "Some workspaces bring contacts that can't join this contact directory",
      details: { workspaceIds },
    });
  });

  test("workspaces in another directory are a 409 naming them", async () => {
    const error = new ContactDirectoryWorkspacesInOtherDirectoryError(workspaceIds);
    expect(error.name).toBe("ContactDirectoryWorkspacesInOtherDirectoryError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: "contact_directory_workspace_in_other_directory",
      detail: "Some workspaces already use another contact directory",
      details: { workspaceIds },
    });
  });

  test("an archived directory is a 409 contact_directory_archived", async () => {
    const error = new ContactDirectoryArchivedError();
    expect(error.name).toBe("ContactDirectoryArchivedError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: "contact_directory_archived",
      detail: "The contact directory is archived. Unarchive it to add workspaces",
    });
  });

  test("archiving a directory with workspaces is a 409 contact_directory_archive_has_workspaces", async () => {
    const error = new ContactDirectoryArchiveHasWorkspacesError();
    expect(error.name).toBe("ContactDirectoryArchiveHasWorkspacesError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: "contact_directory_archive_has_workspaces",
      detail: "A contact directory with workspaces can't be archived",
    });
  });

  test("targeted surveys blocking an unlink are a 409 listing them and their counts", async () => {
    const surveys = [{ id: "clsv1234567890123456789012", name: "NPS", status: "paused" as const }];
    const error = new ContactDirectoryWorkspaceHasTargetedSurveysError(workspaceIds[0], surveys, {
      totalCount: 3,
      hiddenCount: 2,
    });
    expect(error.name).toBe("ContactDirectoryWorkspaceHasTargetedSurveysError");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body).toMatchObject({
      code: "contact_directory_workspace_has_targeted_surveys",
      details: { workspaceId: workspaceIds[0], targetedSurveys: surveys, totalCount: 3, hiddenCount: 2 },
    });
  });

  test("a stale expectedUpdatedAt is a 409 carrying both timestamps", async () => {
    const expected = new Date("2026-04-21T10:00:00.000Z");
    const current = new Date("2026-04-21T11:00:00.000Z");
    const error = new ContactDirectoryChangedError(expected, current);
    expect(error.name).toBe("ContactDirectoryChangedError");
    expect(error.message).toBe("The contact directory changed since it was last read");

    const { status, body } = await problemFor(error);

    expect(status).toBe(409);
    expect(body.code).toBe("conflict");
    expect(body.detail).toContain("updatedAt is now 2026-04-21T11:00:00.000Z");
    expect(body.details).toEqual({
      expectedUpdatedAt: "2026-04-21T10:00:00.000Z",
      currentUpdatedAt: "2026-04-21T11:00:00.000Z",
    });
  });

  test.each([
    ["a directory that isn't there", new ContactDirectoryNotFoundError(), "ContactDirectoryNotFoundError"],
    [
      "contents the caller can't write",
      new ContactDirectoryContentsNotWritableError(),
      "ContactDirectoryContentsNotWritableError",
    ],
  ])("%s is the indistinguishable 403", async (_label, error, name) => {
    expect(error.name).toBe(name);

    const { status, body } = await problemFor(error);

    expect(status).toBe(403);
    expect(body).toMatchObject({ code: "forbidden", instance });
  });

  test("any other error is not a directory rule, so it maps to null", () => {
    expect(contactDirectoryErrorToProblem(new Error("boom"), requestId, instance)).toBeNull();
    expect(contactDirectoryErrorToProblem("not an error", requestId)).toBeNull();
  });
});
