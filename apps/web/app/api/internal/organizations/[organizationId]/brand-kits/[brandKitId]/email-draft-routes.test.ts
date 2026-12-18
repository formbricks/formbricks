import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError, TooManyRequestsError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST as POST_PREVIEW } from "./email-previews/route";
import { POST } from "./test-emails/route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  getOrganizationId: vi.fn(),
  getUser: vi.fn(),
  sendEmail: vi.fn(),
  showBranding: vi.fn(),
  queueAuditEvent: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/modules/brand-kits/lib/kits", () => ({ getBrandKitOrganizationId: mocks.getOrganizationId }));
vi.mock("@/lib/user/service", () => ({ getUser: mocks.getUser }));
vi.mock("@/modules/email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/modules/brand-kits/lib/respondent-email-branding", () => ({
  getShowFormbricksBrandingInRespondentEmails: mocks.showBranding,
}));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: vi.fn(() => Promise.resolve((key: string) => key)) }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@formbricks/database", () => ({ prisma: {} }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const ORG_ID = "clorg11111111111111111111";
const OTHER_ORG_ID = "clorg22222222222222222222";
const USER_ID = "cluser1111111111111111111";
const KIT_ID = "clkit11111111111111111111";

const DRAFT = {
  styling: { allowStyleOverwrite: true, brandColor: { light: "#0f766e" } },
  logo: null,
  email: { brand: "#7c3aed", footer: "<p>Acme Inc.</p>" },
};

const call = (
  handler: typeof POST,
  resource: "test-emails" | "email-previews",
  body: unknown = DRAFT
): Promise<Response> =>
  handler(
    new NextRequest(
      `http://localhost/api/internal/organizations/${ORG_ID}/brand-kits/${KIT_ID}/${resource}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", ...SAME_ORIGIN_HEADERS },
        body: JSON.stringify(body),
      }
    ),
    { params: Promise.resolve({ organizationId: ORG_ID, brandKitId: KIT_ID }) }
  );
const sendTest = (body?: unknown) => call(POST, "test-emails", body);
const preview = (body?: unknown) => call(POST_PREVIEW, "email-previews", body);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.getOrganizationId.mockResolvedValue(ORG_ID);
  mocks.getUser.mockResolvedValue({ id: USER_ID, email: "ada@example.com", name: "Ada", locale: "de-DE" });
  mocks.sendEmail.mockResolvedValue(true);
  mocks.showBranding.mockResolvedValue(true);
});

describe("POST …/brand-kits/{brandKitId}/test-emails", () => {
  test("emails the caller's own address the sample email in the draft's style, and answers 202", async () => {
    const response = await sendTest();

    expect(response.status).toBe(202);
    expect((await response.json()).data).toEqual({ emailSent: true });
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "brandKit.manage", {
      type: "brandKit",
      id: KIT_ID,
    });
    expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
    const sent = mocks.sendEmail.mock.calls[0][0];
    expect(sent).toMatchObject({
      emailType: "customization_preview",
      to: "ada@example.com",
      subject: "emails.brand_kit_preview_email_subject",
      rateLimit: { actorUserId: USER_ID },
      auditContext: { trigger: "user", actorUserId: USER_ID, organizationId: ORG_ID },
    });
    expect(sent.html).toContain("#7c3aed");
    expect(sent.html).toContain("Acme Inc.");
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });

  test("refuses a body that names a recipient: only the caller's own address is ever used", async () => {
    const response = await sendTest({ ...DRAFT, to: "someone@else.com" });

    expect(response.status).toBe(400);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  test("answers 403 to a member without kit edit rights, and sends nothing", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await sendTest()).status).toBe(403);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  test("answers the same 403 for a kit of another organization", async () => {
    mocks.getOrganizationId.mockResolvedValue(OTHER_ORG_ID);

    expect((await sendTest()).status).toBe(403);
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  test("answers 429 when the caller's preview budget is spent", async () => {
    mocks.sendEmail.mockRejectedValue(new TooManyRequestsError("Too many requests", 3600));

    expect((await sendTest()).status).toBe(429);
  });

  test("answers 502 when the SMTP server refuses the email", async () => {
    mocks.sendEmail.mockRejectedValue(new InvalidInputError("Incorrect SMTP credentials"));

    expect((await sendTest()).status).toBe(502);
  });

  test("answers 202 with emailSent false on an instance without SMTP", async () => {
    mocks.sendEmail.mockResolvedValue(false);
    const response = await sendTest();

    expect(response.status).toBe(202);
    expect((await response.json()).data).toEqual({ emailSent: false });
  });
});

describe("POST …/brand-kits/{brandKitId}/email-previews", () => {
  test("answers the draft's sample email, its subject, and what each untouched color follows", async () => {
    const response = await preview();

    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.subject).toBe("emails.brand_kit_preview_email_subject");
    expect(data.html).toContain("#7c3aed");
    expect(data.html).toContain("Acme Inc.");
    expect(data.inherited.brand).toBe("#0f766e");
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    expect(mocks.queueAuditEvent).not.toHaveBeenCalled();
  });

  test("answers 403 to a member without kit edit rights", async () => {
    mocks.can.mockResolvedValue(false);

    const response = await preview();
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("html");
  });

  test("answers the same 403 for a kit of another organization", async () => {
    mocks.getOrganizationId.mockResolvedValue(OTHER_ORG_ID);

    const response = await preview();
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("html");
  });

  test("refuses a footer over the stored HTML bound", async () => {
    const response = await preview({ ...DRAFT, email: { footer: `<p>${"a".repeat(10_001)}</p>` } });

    expect(response.status).toBe(400);
  });

  test("refuses an email color that is not a color", async () => {
    const response = await preview({ ...DRAFT, email: { brand: "red;background:url(x)" } });

    expect(response.status).toBe(400);
  });
});
