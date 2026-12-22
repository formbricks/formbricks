import { email, mocks, startPlainSmtpServer } from "./__mocks__/send-email-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { TooManyRequestsError } from "@formbricks/types/errors";
import {
  SMTP_CONNECTION_TIMEOUT_MS,
  SMTP_GREETING_TIMEOUT_MS,
  SMTP_SOCKET_TIMEOUT_MS,
  sendEmail,
  withPooledSmtpTransport,
} from "./send-email";

// ENG-7965: the alert emails of one pipeline job share one pooled SMTP transport.
describe("withPooledSmtpTransport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.applyEmailRateLimits.mockResolvedValue(undefined);
    mocks.createTransport.mockReturnValue({ sendMail: mocks.sendMail, close: mocks.close });
    mocks.sendMail.mockResolvedValue({ messageId: "smtp-message-id" });
    mocks.beginEmailSendAudit.mockResolvedValue(null);
    mocks.finishEmailSendAudit.mockResolvedValue(undefined);
    mocks.reportEmailAuditFailure.mockResolvedValue(undefined);
    mocks.constants.IS_SMTP_CONFIGURED = true;
    mocks.constants.SES_CONFIGURATION_SET = undefined;
    mocks.constants.SES_EMAIL_ENVIRONMENT = undefined;
    mocks.constants.SMTP_HOST = "localhost";
    mocks.constants.SMTP_PORT = "1025";
    mocks.constants.SMTP_REQUIRE_TLS = false;
    mocks.constants.SMTP_AUTHENTICATED = false;
    mocks.constants.SMTP_USER = undefined;
    mocks.constants.SMTP_PASSWORD = undefined;
  });

  const recipients = Array.from({ length: 10 }, (_, index) => `recipient-${index}@example.com`);

  test("creates one pooled transport capped at 3 connections for every email of the step, then closes it", async () => {
    await withPooledSmtpTransport(async (transport) => {
      await Promise.all(recipients.map((to) => sendEmail({ ...email, to, transport })));
    });

    expect(mocks.createTransport).toHaveBeenCalledOnce();
    const [options] = mocks.createTransport.mock.calls[0];
    expect(options).toEqual(
      expect.objectContaining({
        pool: true,
        maxConnections: 3,
        port: 1025,
        tls: { rejectUnauthorized: true },
      })
    );
    // ENG-3765: the same bounds as the per-send transport.
    expect(options).toEqual(
      expect.objectContaining({
        connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
        greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
        socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      })
    );
    expect(mocks.sendMail).toHaveBeenCalledTimes(recipients.length);
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  test("uses the same SMTP options as the per-send transport, plus only the pool settings", async () => {
    mocks.constants.SMTP_REQUIRE_TLS = true;
    mocks.constants.SMTP_AUTHENTICATED = true;
    mocks.constants.SMTP_USER = "user";
    mocks.constants.SMTP_PASSWORD = "secret";
    await sendEmail(email);
    await withPooledSmtpTransport(async () => {});

    const [[perSendOptions], [pooledOptions]] = mocks.createTransport.mock.calls;
    expect(pooledOptions).toEqual({ ...perSendOptions, pool: true, maxConnections: 3 });
  });

  test("closes the pool when the email step fails, and passes the failure on", async () => {
    const failure = new Error("step failed");
    await expect(withPooledSmtpTransport(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(mocks.close).toHaveBeenCalledOnce();
  });

  test("keeps rate limits, audit, SES headers and the failure contract for pooled sends", async () => {
    mocks.constants.SES_CONFIGURATION_SET = "formbricks-email-config";
    mocks.constants.SES_EMAIL_ENVIRONMENT = "production_eu";
    const alert = { ...email, emailType: "response_notification" as const };

    await withPooledSmtpTransport(async (transport) => {
      await expect(sendEmail({ ...alert, transport })).resolves.toBe(true);
      expect(mocks.sendMail).toHaveBeenLastCalledWith({
        to: email.to,
        subject: email.subject,
        html: email.html,
        from: "Formbricks <hola@example.com>",
        headers: {
          "X-SES-CONFIGURATION-SET": "formbricks-email-config",
          "X-SES-MESSAGE-TAGS": "email_type=response_notification, environment=production_eu",
        },
      });
      expect(mocks.beginEmailSendAudit).toHaveBeenCalledOnce();
      expect(mocks.finishEmailSendAudit).toHaveBeenCalledWith(
        null,
        "response_notification",
        email.auditContext,
        "accepted",
        { messageId: "smtp-message-id" }
      );

      mocks.applyEmailRateLimits.mockRejectedValueOnce(
        new TooManyRequestsError("Maximum number of requests")
      );
      await expect(sendEmail({ ...alert, transport })).rejects.toBeInstanceOf(TooManyRequestsError);

      mocks.sendMail.mockRejectedValueOnce(Object.assign(new Error("rejected"), { code: "EENVELOPE" }));
      await expect(sendEmail({ ...alert, transport })).rejects.toThrow("Incorrect SMTP credentials");
      expect(mocks.loggerError).toHaveBeenLastCalledWith(
        { emailType: "response_notification", event: "email_send_failed", errorCode: "EENVELOPE" },
        "Error in sendEmail"
      );
    });

    expect(mocks.sendMail).toHaveBeenCalledTimes(2);
    expect(mocks.createTransport).toHaveBeenCalledOnce();
  });

  test("refuses a server without STARTTLS through the pool before sending credentials or message data", async () => {
    const smtp = await startPlainSmtpServer();
    const nodemailer = await vi.importActual<typeof import("nodemailer")>("nodemailer");
    try {
      mocks.constants.SMTP_HOST = "127.0.0.1";
      mocks.constants.SMTP_PORT = String(smtp.port);
      mocks.constants.SMTP_REQUIRE_TLS = true;
      mocks.constants.SMTP_AUTHENTICATED = true;
      mocks.constants.SMTP_USER = "test-user";
      mocks.constants.SMTP_PASSWORD = "test-secret";
      mocks.createTransport.mockImplementation((options) => nodemailer.createTransport(options));

      await withPooledSmtpTransport(async (transport) => {
        await expect(sendEmail({ ...email, transport })).rejects.toThrow("Incorrect SMTP credentials");
      });
      expect(smtp.commands.some((command) => /^(AUTH|MAIL|RCPT|DATA)\b/i.test(command))).toBe(false);
      expect(smtp.commands.some((command) => /^EHLO\b/i.test(command))).toBe(true);
    } finally {
      await smtp.close();
    }
  });

  test("opens at most 3 SMTP connections for 10 recipients against a real SMTP server", async () => {
    const smtp = await startPlainSmtpServer();
    const nodemailer = await vi.importActual<typeof import("nodemailer")>("nodemailer");
    try {
      mocks.constants.SMTP_HOST = "127.0.0.1";
      mocks.constants.SMTP_PORT = String(smtp.port);
      mocks.createTransport.mockImplementation((options) => nodemailer.createTransport(options));

      await withPooledSmtpTransport(async (transport) => {
        await Promise.all(recipients.map((to) => sendEmail({ ...email, to, transport })));
      });

      expect(smtp.commands.filter((command) => command === "DATA")).toHaveLength(recipients.length);
      expect(smtp.getConnectionCount()).toBeLessThanOrEqual(3);
      expect(smtp.getMaxOpenConnections()).toBeLessThanOrEqual(3);
    } finally {
      await smtp.close();
    }
  });
});
