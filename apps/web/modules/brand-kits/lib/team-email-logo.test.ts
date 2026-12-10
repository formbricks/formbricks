import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TWorkspaceStyling } from "@formbricks/types/workspace";
import type { TBrandKitEmailSource } from "./email-source";
import { getTeamEmailLogo } from "./team-email-logo";

const mocks = vi.hoisted(() => ({ getOrganizationDefaultBrandKitEmailSource: vi.fn() }));

vi.mock("./email-source", () => ({
  getOrganizationDefaultBrandKitEmailSource: mocks.getOrganizationDefaultBrandKitEmailSource,
}));
vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrl: (url: string | null | undefined) =>
    url?.startsWith("/storage/") ? `https://files.example.com${url}` : (url ?? ""),
}));

const styling: TWorkspaceStyling = { allowStyleOverwrite: true, brandColor: { light: "#0f766e" } };

const kit = (overrides: Partial<TBrandKitEmailSource> = {}): TBrandKitEmailSource => ({
  id: "kit1",
  styling,
  logo: { url: "/storage/ws1/public/kit-logo--fid--a.png" },
  email: {
    logo: null,
    brand: null,
    brandText: null,
    cardBackground: null,
    cardText: null,
    canvasBackground: null,
    canvasText: null,
    footer: null,
    font: null,
    styleSurveyEmails: null,
  },
  ...overrides,
});

const withEmailLogo = (
  logo: TBrandKitEmailSource["email"]["logo"],
  overrides: Partial<TBrandKitEmailSource> = {}
) => kit({ ...overrides, email: { ...kit().email, logo } });

/** What `EmailTemplate` shows without a logo URL and without `hideLogo`. */
const FORMBRICKS_LOGO = { logoUrl: undefined, hideLogo: false };

describe("getTeamEmailLogo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("reads the organization's default kit", async () => {
    mocks.getOrganizationDefaultBrandKitEmailSource.mockResolvedValue(null);

    await getTeamEmailLogo("org1");

    expect(mocks.getOrganizationDefaultBrandKitEmailSource).toHaveBeenCalledWith("org1");
  });

  test("shows the Formbricks logo when the organization has no default kit", async () => {
    mocks.getOrganizationDefaultBrandKitEmailSource.mockResolvedValue(null);

    expect(await getTeamEmailLogo("org1")).toEqual(FORMBRICKS_LOGO);
  });

  test("shows the kit's own email logo, as an absolute URL", async () => {
    mocks.getOrganizationDefaultBrandKitEmailSource.mockResolvedValue(
      withEmailLogo({ type: "custom", url: "/storage/ws1/public/email-logo--fid--b.png" })
    );

    expect(await getTeamEmailLogo("org1")).toEqual({
      logoUrl: "https://files.example.com/storage/ws1/public/email-logo--fid--b.png",
      hideLogo: false,
    });
  });

  test("shows no logo when the kit's email logo is none", async () => {
    mocks.getOrganizationDefaultBrandKitEmailSource.mockResolvedValue(withEmailLogo({ type: "none" }));

    expect(await getTeamEmailLogo("org1")).toEqual({ logoUrl: undefined, hideLogo: true });
  });

  test.each([
    ["an unset email logo", null],
    ["an email logo that follows the survey style", { type: "survey" } as const],
  ])("shows the kit's survey logo for %s", async (_label, logo) => {
    mocks.getOrganizationDefaultBrandKitEmailSource.mockResolvedValue(withEmailLogo(logo));

    expect(await getTeamEmailLogo("org1")).toEqual({
      logoUrl: "https://files.example.com/storage/ws1/public/kit-logo--fid--a.png",
      hideLogo: false,
    });
  });

  test.each([
    ["the kit has no survey logo", { logo: null }],
    ["the kit's survey style hides its logo", { styling: { ...styling, isLogoHidden: true } }],
  ])("shows the Formbricks logo when the email logo follows the survey and %s", async (_label, overrides) => {
    mocks.getOrganizationDefaultBrandKitEmailSource.mockResolvedValue(
      withEmailLogo({ type: "survey" }, overrides)
    );

    expect(await getTeamEmailLogo("org1")).toEqual(FORMBRICKS_LOGO);
  });
});
