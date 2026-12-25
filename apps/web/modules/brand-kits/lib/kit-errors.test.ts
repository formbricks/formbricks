import { describe, expect, test } from "vitest";
import { AuthorizationError } from "@formbricks/types/errors";
import {
  BrandKitAvailabilityInUseError,
  BrandKitChangedError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitLimitReachedError,
  BrandKitNameRequiredError,
  BrandKitNameTakenError,
  BrandKitNotFoundError,
  BrandKitNotUsableError,
  BrandKitReplacementInvalidError,
  BrandKitWorkspaceNotFoundError,
  BrandKitsPlanRequiredError,
  DefaultBrandKitOwnerChangedError,
  type TBrandKitUsage,
} from "./kit-errors";

const usage: TBrandKitUsage = {
  surveys: [{ id: "s1", name: "Survey", workspaceId: "ws1", workspaceName: "Workspace" }],
  surveyCount: 1,
  workflows: [],
  workflowCount: 0,
  popups: [],
  popupCount: 0,
  workspaces: [{ id: "ws1", name: "Workspace" }],
  isOrganizationDefault: false,
};

// The internal routes and v3 map each error by its class and fields, so those are the contract.
describe("brand kit errors", () => {
  test.each([
    [new BrandKitNotFoundError(), "BrandKitNotFoundError", "Brand kit not found"],
    [
      new BrandKitNameTakenError(),
      "BrandKitNameTakenError",
      "A brand kit with this name already exists in the organization",
    ],
    [new BrandKitNameRequiredError(), "BrandKitNameRequiredError", "A brand kit needs a name"],
    [
      new BrandKitReplacementInvalidError(),
      "BrandKitReplacementInvalidError",
      "The replacement must be another brand kit of the organization",
    ],
    [
      new BrandKitWorkspaceNotFoundError(),
      "BrandKitWorkspaceNotFoundError",
      "A selected workspace is not a workspace of this organization",
    ],
  ])("%s names itself and says what went wrong", (error, name, message) => {
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name, message });
  });

  test("the plan errors name what the plan lacks", () => {
    expect(new BrandKitsPlanRequiredError().message).toContain(
      "Formbricks Pro on Cloud or a Formbricks license when self-hosting"
    );
    expect(new BrandKitImagesPlanRequiredError().message).toContain("remove branding");
  });

  test("the limit error carries the count and limit, with a default or given message", () => {
    expect(new BrandKitLimitReachedError(20, 20)).toMatchObject({
      count: 20,
      limit: 20,
      message: "An organization can have at most 20 brand kits. Delete one to create another.",
    });
    expect(new BrandKitLimitReachedError(20, 20, "No fresh kit").message).toBe("No fresh kit");
  });

  test("the in-use errors carry what still uses the kit", () => {
    expect(new BrandKitInUseError(usage)).toMatchObject({ name: "BrandKitInUseError", usage });
    expect(new BrandKitAvailabilityInUseError(usage)).toMatchObject({
      name: "BrandKitAvailabilityInUseError",
      usage,
    });
  });

  test("a kit that isn't usable is an AuthorizationError saying why", () => {
    const notFound = new BrandKitNotUsableError("not_found", "kit-1");
    const notAvailable = new BrandKitNotUsableError("not_available", "kit-1");

    expect(notFound).toBeInstanceOf(AuthorizationError);
    expect(notFound).toMatchObject({
      reason: "not_found",
      brandKitId: "kit-1",
      message: "Brand kit not found",
    });
    expect(notAvailable.message).toBe("This brand kit is not available in this workspace");
  });

  test("the precondition errors carry the expected and current updatedAt", () => {
    const expected = new Date("2026-12-01T09:00:00.000Z");
    const current = new Date("2026-12-01T10:00:00.000Z");

    expect(new DefaultBrandKitOwnerChangedError("workspace", expected, current)).toMatchObject({
      owner: "workspace",
      expectedUpdatedAt: expected,
      currentUpdatedAt: current,
      message: "The workspace changed since it was last read",
    });
    expect(new BrandKitChangedError(expected, current)).toMatchObject({
      expectedUpdatedAt: expected,
      currentUpdatedAt: current,
      message: "The brand kit changed since it was last read",
    });
  });
});
