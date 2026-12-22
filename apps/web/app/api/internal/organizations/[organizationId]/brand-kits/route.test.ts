import {
  BrandKitImageLocationError,
  BrandKitImagesPlanRequiredError,
  BrandKitInUseError,
  BrandKitNameTakenError,
  BrandKitReplacementInvalidError,
  BrandKitsPlanRequiredError,
  KIT,
  KIT_ID,
  ORG_ID,
  OTHER_ORG_ID,
  USER_ID,
  WS_1,
  collectionContext,
  collectionUrl,
  kitContext,
  kitUrl,
  lastAudit,
  mocks,
  write,
} from "./__mocks__/route-setup";
import { NextRequest } from "next/server";
import { describe, expect, test } from "vitest";
import { DELETE, GET as GET_ONE, PATCH } from "./[brandKitId]/route";
import { GET, POST } from "./route";

const { CustomCssPlanRequiredError, CustomCssInvalidError } =
  await import("@/modules/custom-css/lib/service");
const REPLACEMENT_ID = "clkit22222222222222222222";

/** The kit as a card of the list shows it: no editor fields. */
const {
  availableWorkspaceIds: _a,
  customCss: _c,
  linkPreviewImageUrl: _l,
  logoPlacement: _p,
  email: _e,
  updatedAt: _u,
  ...SUMMARY
} = KIT;

describe("GET /api/internal/organizations/{organizationId}/brand-kits", () => {
  test("lists the kits with their usage for owners and managers", async () => {
    // A field the service carries beyond the card's (here the editor's `customCss`) stays out.
    mocks.list.mockResolvedValue([{ ...SUMMARY, customCss: { light: ".x{}", dark: null } }]);

    const response = await GET(new NextRequest(collectionUrl), collectionContext);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual([SUMMARY]);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
  });

  test("answers 401 without a session and 403 to a member", async () => {
    mocks.getSession.mockResolvedValueOnce(null);
    expect((await GET(new NextRequest(collectionUrl), collectionContext)).status).toBe(401);

    mocks.can.mockResolvedValueOnce(false);
    expect((await GET(new NextRequest(collectionUrl), collectionContext)).status).toBe(403);
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

describe("POST /api/internal/organizations/{organizationId}/brand-kits", () => {
  test("creates a kit under the organization's plan, answers 201 and audits it", async () => {
    mocks.create.mockResolvedValue({ id: KIT_ID });
    mocks.get.mockResolvedValue(KIT);

    const response = await POST(write("POST", collectionUrl, { name: "AEG" }), collectionContext);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(
      `/api/internal/organizations/${ORG_ID}/brand-kits/${KIT_ID}`
    );
    expect(mocks.create).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      name: "AEG",
      isMultipleKitsAllowed: false,
    });
    expect(lastAudit()).toMatchObject({ action: "created", targetType: "brandKit", targetId: KIT_ID });
  });

  test("answers the plan problem for another kit without the plan, and 409 for a taken name", async () => {
    mocks.create.mockRejectedValueOnce(new BrandKitsPlanRequiredError());
    const plan = await POST(write("POST", collectionUrl, { name: "AEG" }), collectionContext);
    expect(plan.status).toBe(403);
    expect((await plan.json()).code).toBe("brand_kits_plan_required");

    mocks.create.mockRejectedValueOnce(new BrandKitNameTakenError());
    const taken = await POST(write("POST", collectionUrl, { name: "AEG" }), collectionContext);
    expect(taken.status).toBe(409);
    expect((await taken.json()).code).toBe("brand_kit_name_taken");
  });

  test("refuses a name over its cap with 422 naming the limit, and stray fields with 400", async () => {
    const overlong = await POST(write("POST", collectionUrl, { name: "x".repeat(101) }), collectionContext);
    expect(overlong.status).toBe(422);
    expect(await overlong.json()).toMatchObject({
      invalid_params: [{ name: "name", code: "limit_exceeded", reason: expect.stringContaining("100") }],
    });
    expect(
      (await POST(write("POST", collectionUrl, { name: "AEG", styling: {} }), collectionContext)).status
    ).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("/api/internal/organizations/{organizationId}/brand-kits/{brandKitId}", () => {
  test("reads a kit after the kit's own manage check", async () => {
    mocks.get.mockResolvedValue(KIT);

    const response = await GET_ONE(new NextRequest(kitUrl), kitContext);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(KIT);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "brandKit.manage", {
      type: "brandKit",
      id: KIT_ID,
    });
  });

  test("answers 403 for a kit of another organization or an unknown kit, without asking further", async () => {
    mocks.getOrganizationId.mockResolvedValueOnce(OTHER_ORG_ID);
    expect((await GET_ONE(new NextRequest(kitUrl), kitContext)).status).toBe(403);

    mocks.getOrganizationId.mockResolvedValueOnce(null);
    expect((await GET_ONE(new NextRequest(kitUrl), kitContext)).status).toBe(403);
    expect(mocks.get).not.toHaveBeenCalled();
  });

  test("saves a kit and audits the change", async () => {
    mocks.update.mockResolvedValue({
      kit: { ...KIT, name: "AEG Germany" },
      previous: { name: "AEG", styling: KIT.styling, logo: null, customCss: null },
      customCssWarnings: [],
    });
    const body = {
      name: "AEG Germany",
      styling: { allowStyleOverwrite: true, brandColor: { light: "#ff0000" } },
      logo: null,
      customCss: { light: ".fb { color: red; }", dark: null },
    };

    const response = await PATCH(write("PATCH", kitUrl, body), kitContext);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      kit: { name: "AEG Germany" },
      customCssWarnings: [],
    });
    expect(mocks.update).toHaveBeenCalledWith({
      organizationId: ORG_ID,
      brandKitId: KIT_ID,
      ...body,
      principal: USER_ID,
      isRemoveBrandingAllowed: true,
    });
    expect(lastAudit()).toMatchObject({ action: "updated", targetType: "brandKit", targetId: KIT_ID });
  });

  test("saves the email style and refuses a footer over its limit with 400 (ENG-7911)", async () => {
    const email = { ...KIT.email, brand: "#0f766e", footer: "<p><b>AEG</b></p>" };
    mocks.update.mockResolvedValue({ kit: { ...KIT, email }, previous: {}, customCssWarnings: [] });

    const response = await PATCH(
      write("PATCH", kitUrl, { email: { brand: "#0f766e", cardText: null, footer: "<p><b>AEG</b></p>" } }),
      kitContext
    );

    expect(response.status).toBe(200);
    expect((await response.json()).data.kit.email).toEqual(email);
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        email: { brand: "#0f766e", cardText: null, footer: "<p><b>AEG</b></p>" },
      })
    );
    expect(lastAudit()).toMatchObject({ newObject: { email } });

    mocks.update.mockClear();
    const tooLong = await PATCH(
      write("PATCH", kitUrl, { email: { footer: `<p>${"a".repeat(2001)}</p>` } }),
      kitContext
    );
    expect(tooLong.status).toBe(400);
    expect((await tooLong.json()).invalid_params).toEqual([
      expect.objectContaining({ name: "email.footer" }),
    ]);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test("saves the kit's logo placement and refuses one it does not know (ENG-7668)", async () => {
    mocks.update.mockResolvedValue({
      kit: { ...KIT, logoPlacement: "card" },
      previous: {
        name: KIT.name,
        styling: KIT.styling,
        logo: null,
        customCss: null,
        logoPlacement: "topLeft",
      },
      customCssWarnings: [],
    });

    const response = await PATCH(write("PATCH", kitUrl, { logoPlacement: "card" }), kitContext);

    expect(response.status).toBe(200);
    expect((await response.json()).data.kit.logoPlacement).toBe("card");
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG_ID,
        brandKitId: KIT_ID,
        logoPlacement: "card",
        principal: USER_ID,
      })
    );
    expect(lastAudit()).toMatchObject({ newObject: { logoPlacement: "card" } });

    mocks.update.mockClear();
    const unknown = await PATCH(write("PATCH", kitUrl, { logoPlacement: "bottomLeft" }), kitContext);
    expect(unknown.status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test("renames up to the name cap and refuses one character more with 422", async () => {
    mocks.update.mockResolvedValue({ kit: KIT, previous: {}, customCssWarnings: [] });
    expect((await PATCH(write("PATCH", kitUrl, { name: "x".repeat(100) }), kitContext)).status).toBe(200);

    mocks.update.mockClear();
    const overlong = await PATCH(write("PATCH", kitUrl, { name: "x".repeat(101) }), kitContext);
    expect(overlong.status).toBe(422);
    expect((await overlong.json()).invalid_params).toEqual([
      expect.objectContaining({ name: "name", code: "limit_exceeded" }),
    ]);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test("saves the kit's favicon and link preview image, with whether the plan can remove branding (ENG-7667)", async () => {
    mocks.isRemoveBrandingAllowed.mockResolvedValue(false);
    mocks.update.mockResolvedValue({
      kit: { ...KIT, faviconUrl: "/storage/ws/public/aeg.ico" },
      previous: { name: "AEG", styling: KIT.styling, logo: null, customCss: null },
      customCssWarnings: [],
    });
    const body = { faviconUrl: "/storage/ws/public/aeg.ico", linkPreviewImageUrl: null };

    const response = await PATCH(write("PATCH", kitUrl, body), kitContext);

    expect(response.status).toBe(200);
    expect(mocks.isRemoveBrandingAllowed).toHaveBeenCalledWith(ORG_ID);
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ ...body, isRemoveBrandingAllowed: false })
    );
    expect(lastAudit()?.newObject).toMatchObject({ faviconUrl: "/storage/ws/public/aeg.ico" });
  });

  test("answers 403 brand_kit_images_plan_required for a new image the plan can't show", async () => {
    mocks.update.mockRejectedValueOnce(new BrandKitImagesPlanRequiredError());

    const response = await PATCH(
      write("PATCH", kitUrl, { linkPreviewImageUrl: "https://cdn.example.com/aeg.png" }),
      kitContext
    );

    expect(response.status).toBe(403);
    expect((await response.json()).code).toBe("brand_kit_images_plan_required");
  });

  test("answers 422 brand_kit_image_location for a new image filed outside the kit", async () => {
    mocks.update.mockRejectedValueOnce(new BrandKitImageLocationError("logo"));

    const response = await PATCH(
      write("PATCH", kitUrl, { logo: { url: "/storage/ws/public/other.png" } }),
      kitContext
    );

    expect(response.status).toBe(422);
    const body = await response.json();
    expect(body.code).toBe("brand_kit_image_location");
    expect(body.invalid_params[0].name).toBe("logo");
  });

  test("refuses an image URL that is not a storage or http(s) URL", async () => {
    const response = await PATCH(write("PATCH", kitUrl, { faviconUrl: "javascript:alert(1)" }), kitContext);

    expect(response.status).toBe(400);
    expect(mocks.update).not.toHaveBeenCalled();
  });

  test("maps CSS the plan or the processor refuses", async () => {
    mocks.update.mockRejectedValueOnce(new CustomCssPlanRequiredError());
    const plan = await PATCH(write("PATCH", kitUrl, { customCss: { light: "a{}", dark: null } }), kitContext);
    expect(plan.status).toBe(403);
    expect((await plan.json()).code).toBe("custom_css_plan_required");

    mocks.update.mockRejectedValueOnce(
      new CustomCssInvalidError([
        { code: "syntax_error", scope: "workspace", appearance: "light", line: 1, column: 1, reason: "Bad" },
      ])
    );
    expect(
      (await PATCH(write("PATCH", kitUrl, { customCss: { light: "a{", dark: null } }), kitContext)).status
    ).toBe(422);
  });

  test("deletes an unused kit, and answers 409 with what still uses a kit in use", async () => {
    const deleted = { name: "Deleted", styling: { allowStyleOverwrite: true }, logo: null };
    mocks.remove.mockResolvedValueOnce(deleted);
    expect((await DELETE(write("DELETE", kitUrl), kitContext)).status).toBe(204);
    expect(lastAudit()).toMatchObject({ action: "deleted", targetType: "brandKit", targetId: KIT_ID });
    // The audit records the kit the delete read under its lock.
    expect(JSON.stringify(lastAudit())).toContain('"name":"Deleted"');

    const usage = {
      surveys: [
        { id: "clsv1111111111111111111111", name: "NPS", workspaceId: WS_1, workspaceName: "Germany" },
      ],
      surveyCount: 21,
      workflows: [],
      workflowCount: 0,
      popups: [],
      popupCount: 0,
      workspaces: [{ id: WS_1, name: "Germany" }],
      isOrganizationDefault: true,
    };
    mocks.remove.mockRejectedValueOnce(new BrandKitInUseError(usage));
    const inUse = await DELETE(write("DELETE", kitUrl), kitContext);
    expect(inUse.status).toBe(409);
    expect(await inUse.json()).toMatchObject({ code: "brand_kit_in_use", details: usage });
  });

  test("deletes a kit in use when a replacement is given, and audits what moved", async () => {
    const replacement = {
      brandKitId: REPLACEMENT_ID,
      surveysMoved: 400,
      workspacesMoved: 1,
      organizationDefaultMoved: true,
    };
    mocks.remove.mockResolvedValueOnce({ name: "Deleted", styling: {}, logo: null, replacement });

    const response = await DELETE(
      write("DELETE", `${kitUrl}?replacementBrandKitId=${REPLACEMENT_ID}`),
      kitContext
    );

    expect(response.status).toBe(204);
    expect(mocks.remove).toHaveBeenLastCalledWith(ORG_ID, KIT_ID, REPLACEMENT_ID);
    expect(JSON.stringify(lastAudit())).toContain('"surveysMoved":400');
  });

  test("answers 422 for a replacement that is not another kit of the organization", async () => {
    mocks.remove.mockRejectedValueOnce(new BrandKitReplacementInvalidError());

    const response = await DELETE(
      write("DELETE", `${kitUrl}?replacementBrandKitId=${REPLACEMENT_ID}`),
      kitContext
    );

    expect(response.status).toBe(422);
    expect(JSON.stringify(await response.json())).toContain("replacementBrandKitId");
  });

  test("refuses a malformed replacement id and unknown query keys with 400", async () => {
    mocks.remove.mockClear();
    expect(
      (await DELETE(write("DELETE", `${kitUrl}?replacementBrandKitId=Not-A-Kit`), kitContext)).status
    ).toBe(400);
    expect(
      (await DELETE(write("DELETE", `${kitUrl}?replacement=${REPLACEMENT_ID}`), kitContext)).status
    ).toBe(400);
    expect(mocks.remove).not.toHaveBeenCalled();
  });
});
