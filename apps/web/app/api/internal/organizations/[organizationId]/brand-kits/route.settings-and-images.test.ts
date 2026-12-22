import {
  BrandKitAvailabilityInUseError,
  BrandKitChangedError,
  BrandKitNotFoundError,
  BrandKitWorkspaceNotFoundError,
  KIT,
  KIT_ID,
  ORG_ID,
  OTHER_ORG_ID,
  USER_ID,
  WS_1,
  collectionContext,
  kitContext,
  kitUrl,
  lastAudit,
  mocks,
  write,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { PUT as PUT_ORG_DEFAULT } from "../default-brand-kit/route";
import { POST as POST_IMAGE_UPLOAD } from "./[brandKitId]/image-uploads/route";
import { PATCH } from "./[brandKitId]/route";
import { GET as GET_WORKSPACES } from "./[brandKitId]/workspaces/route";

describe("kit settings (ENG-7666)", () => {
  const usage = {
    surveys: [
      { id: "clsv1111111111111111111111", name: "CSAT", workspaceId: WS_1, workspaceName: "Austria" },
    ],
    surveyCount: 1,
    workflows: [],
    workflowCount: 0,
    popups: [],
    popupCount: 0,
    workspaces: [],
    isOrganizationDefault: false,
  };

  test("saves availability and audits the old and new availability", async () => {
    mocks.update.mockResolvedValue({
      kit: { ...KIT, availability: "workspaces", availableWorkspaceIds: [WS_1] },
      previous: {
        name: "AEG",
        styling: KIT.styling,
        logo: null,
        customCss: null,
        availability: "all",
        availableWorkspaceIds: [],
      },
      customCssWarnings: [],
    });
    const body = { availability: { type: "workspaces", workspaceIds: [WS_1] } };

    const response = await PATCH(write("PATCH", kitUrl, body), kitContext);

    expect(response.status).toBe(200);
    expect(mocks.update).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      brandKitId: KIT_ID,
      ...body,
      principal: USER_ID,
      isRemoveBrandingAllowed: true,
    });
    expect(lastAudit()).toMatchObject({
      oldObject: { availability: "all", availableWorkspaceIds: [] },
      newObject: { availability: "workspaces", availableWorkspaceIds: [WS_1] },
    });
  });

  test("refuses selected workspaces without any, duplicated, or unknown keys", async () => {
    for (const availability of [
      { type: "workspaces", workspaceIds: [] },
      { type: "workspaces" },
      { type: "all", workspaceIds: [WS_1] },
      { type: "some" },
    ]) {
      expect((await PATCH(write("PATCH", kitUrl, { availability }), kitContext)).status).toBe(400);
    }
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test("passes the save's precondition as a date, and answers 409 brand_kit_changed when it is stale", async () => {
    const loaded = "2026-10-01T10:00:00.000Z";
    const current = new Date("2026-10-01T11:00:00.000Z");
    mocks.update.mockRejectedValueOnce(new BrandKitChangedError(new Date(loaded), current));

    const response = await PATCH(
      write("PATCH", kitUrl, { name: "AEG", expectedUpdatedAt: loaded }),
      kitContext
    );

    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ name: "AEG", expectedUpdatedAt: new Date(loaded) })
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: "brand_kit_changed",
      details: { expectedUpdatedAt: loaded, currentUpdatedAt: current.toISOString() },
    });
    // The precondition alone changes nothing.
    expect((await PATCH(write("PATCH", kitUrl, { expectedUpdatedAt: loaded }), kitContext)).status).toBe(400);
  });

  test("answers 409 with what the removed workspaces still use, and 422 for a foreign workspace", async () => {
    mocks.update.mockRejectedValueOnce(new BrandKitAvailabilityInUseError(usage));
    const inUse = await PATCH(
      write("PATCH", kitUrl, { availability: { type: "workspaces", workspaceIds: [WS_1] } }),
      kitContext
    );
    expect(inUse.status).toBe(409);
    expect(await inUse.json()).toMatchObject({ code: "brand_kit_availability_in_use", details: usage });

    mocks.update.mockRejectedValueOnce(new BrandKitWorkspaceNotFoundError());
    const foreign = await PATCH(
      write("PATCH", kitUrl, { availability: { type: "workspaces", workspaceIds: [WS_1] } }),
      kitContext
    );
    expect(foreign.status).toBe(422);
    expect((await foreign.json()).invalid_params[0]).toMatchObject({ name: "availability.workspaceIds" });
  });

  test("lists the organization's workspaces for the Settings tab after the kit's manage check", async () => {
    const rows = [
      {
        id: WS_1,
        name: "Germany",
        isAvailable: true,
        defaultBrandKit: { id: KIT_ID, name: "AEG" },
        surveyCount: 14,
        workflowCount: 0,
        popupCount: 0,
      },
    ];
    mocks.getWorkspaces.mockResolvedValue(rows);

    const response = await GET_WORKSPACES(new NextRequest(`${kitUrl}/workspaces`), kitContext);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(rows);
    expect(mocks.getWorkspaces).toHaveBeenCalledWith(ORG_ID, KIT_ID);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "brandKit.manage", {
      type: "brandKit",
      id: KIT_ID,
    });

    mocks.can.mockResolvedValueOnce(false);
    expect((await GET_WORKSPACES(new NextRequest(`${kitUrl}/workspaces`), kitContext)).status).toBe(403);
  });

  test("makes a kit the Organization default kit and audits the organization", async () => {
    mocks.setOrgDefault.mockResolvedValue({ previousBrandKitId: null });
    const url = `http://localhost/api/internal/organizations/${ORG_ID}/default-brand-kit`;

    const response = await PUT_ORG_DEFAULT(write("PUT", url, { brandKitId: KIT_ID }), collectionContext);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ organizationId: ORG_ID, defaultBrandKitId: KIT_ID });
    expect(mocks.setOrgDefault).toHaveBeenCalledWith(ORG_ID, KIT_ID);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "brandKit.manage", {
      type: "brandKit",
      id: KIT_ID,
    });
    expect(lastAudit()).toMatchObject({
      action: "updated",
      targetType: "organization",
      targetId: ORG_ID,
      oldObject: { defaultBrandKitId: null },
      newObject: { defaultBrandKitId: KIT_ID },
    });

    mocks.getOrganizationId.mockResolvedValueOnce(OTHER_ORG_ID);
    expect((await PUT_ORG_DEFAULT(write("PUT", url, { brandKitId: KIT_ID }), collectionContext)).status).toBe(
      403
    );
    expect(mocks.setOrgDefault).toHaveBeenCalledTimes(1);
  });
});

describe("kit image uploads", () => {
  const uploadUrl = `${kitUrl}/image-uploads`;
  const signed = {
    signedUrl: "https://s3.example.com/upload",
    presignedFields: { key: "value" },
    fileUrl: `/storage/${KIT_ID}/public/logo--fid--1.png`,
  };

  test("signs a public upload filed under the kit, after the kit's manage check", async () => {
    mocks.signUpload.mockResolvedValue({ ok: true, data: signed });

    const response = await POST_IMAGE_UPLOAD(
      write("POST", uploadUrl, { fileName: "logo.png", fileType: "image/png" }),
      kitContext
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(signed);
    expect(mocks.signUpload).toHaveBeenCalledWith("logo.png", KIT_ID, "public", expect.any(Number));
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "brandKit.manage", {
      type: "brandKit",
      id: KIT_ID,
    });

    mocks.can.mockResolvedValueOnce(false);
    const refused = await POST_IMAGE_UPLOAD(
      write("POST", uploadUrl, { fileName: "logo.png", fileType: "image/png" }),
      kitContext
    );
    expect(refused.status).toBe(403);
    expect(mocks.signUpload).toHaveBeenCalledTimes(1);
  });

  test("accepts an icon under either of its types", async () => {
    mocks.signUpload.mockResolvedValue({ ok: true, data: signed });

    for (const fileType of ["image/x-icon", "image/vnd.microsoft.icon"]) {
      const response = await POST_IMAGE_UPLOAD(
        write("POST", uploadUrl, { fileName: "favicon.ico", fileType }),
        kitContext
      );
      expect(response.status).toBe(200);
    }
  });

  test.each([
    { name: "an SVG", body: { fileName: "logo.svg", fileType: "image/svg+xml" }, param: "fileName" },
    {
      name: "a type that is not its name's",
      body: { fileName: "logo.png", fileType: "image/jpeg" },
      param: "fileType",
    },
  ])("refuses $name before signing anything", async ({ body, param }) => {
    const response = await POST_IMAGE_UPLOAD(write("POST", uploadUrl, body), kitContext);

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain(param);
    expect(mocks.signUpload).not.toHaveBeenCalled();
  });

  test("an upload storage can't sign answers 422", async () => {
    mocks.signUpload.mockResolvedValue({ ok: false, error: { code: "unknown" } });

    const response = await POST_IMAGE_UPLOAD(
      write("POST", uploadUrl, { fileName: "logo.png", fileType: "image/png" }),
      kitContext
    );

    expect(response.status).toBe(422);
  });
});

describe("a kit gone between the access check and the write", () => {
  test("answers 403, as for a kit of another organization", async () => {
    mocks.getWorkspaces.mockRejectedValueOnce(new BrandKitNotFoundError());
    expect((await GET_WORKSPACES(new NextRequest(`${kitUrl}/workspaces`), kitContext)).status).toBe(403);

    mocks.setOrgDefault.mockRejectedValueOnce(new BrandKitNotFoundError());
    const url = `http://localhost/api/internal/organizations/${ORG_ID}/default-brand-kit`;
    expect((await PUT_ORG_DEFAULT(write("PUT", url, { brandKitId: KIT_ID }), collectionContext)).status).toBe(
      403
    );
  });

  test("any other error is a 500", async () => {
    mocks.getWorkspaces.mockRejectedValueOnce(new Error("connection lost"));

    expect((await GET_WORKSPACES(new NextRequest(`${kitUrl}/workspaces`), kitContext)).status).toBe(500);
  });
});
