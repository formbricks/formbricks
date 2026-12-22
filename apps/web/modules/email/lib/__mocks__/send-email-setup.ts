import { type Socket, createServer } from "node:net";
import { vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendMail: vi.fn(),
  close: vi.fn(),
  createTransport: vi.fn(),
  applyEmailRateLimits: vi.fn(),
  beginEmailSendAudit: vi.fn(),
  finishEmailSendAudit: vi.fn(),
  reportEmailAuditFailure: vi.fn(),
  loggerError: vi.fn(),
  constants: {
    DEBUG: false,
    IS_SMTP_CONFIGURED: true,
    MAIL_FROM: "hola@example.com",
    MAIL_FROM_NAME: "Formbricks",
    SES_CONFIGURATION_SET: undefined as string | undefined,
    SES_EMAIL_ENVIRONMENT: undefined as string | undefined,
    EMAIL_SEND_AUDIT_ENABLED: false,
    SMTP_AUTHENTICATED: false,
    SMTP_HOST: "localhost",
    SMTP_PASSWORD: undefined as string | undefined,
    SMTP_PORT: "1025",
    SMTP_REQUIRE_TLS: false,
    SMTP_REJECT_UNAUTHORIZED_TLS: true,
    SMTP_SECURE_ENABLED: false,
    SMTP_USER: undefined as string | undefined,
  },
}));

vi.mock("@/lib/constants", () => mocks.constants);
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), error: mocks.loggerError } }));
vi.mock("nodemailer", () => ({
  createTransport: mocks.createTransport,
}));
vi.mock("../email-rate-limits", () => ({ applyEmailRateLimits: mocks.applyEmailRateLimits }));
vi.mock("../email-send-audit", () => ({
  beginEmailSendAudit: mocks.beginEmailSendAudit,
  finishEmailSendAudit: mocks.finishEmailSendAudit,
}));
vi.mock("../email-audit-monitoring", () => ({ reportEmailAuditFailure: mocks.reportEmailAuditFailure }));

export const email = {
  emailType: "invite" as const,
  auditContext: { trigger: "system" as const },
  to: "recipient@example.com",
  subject: "Invitation",
  html: "<p>Join</p>",
};

export const startPlainSmtpServer = async () => {
  const commands: string[] = [];
  const sockets = new Set<Socket>();
  let connections = 0;
  let maxOpenConnections = 0;
  const server = createServer((socket) => {
    connections++;
    sockets.add(socket);
    maxOpenConnections = Math.max(maxOpenConnections, sockets.size);
    socket.on("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    socket.write("220 local test SMTP\r\n");
    let pending = "";
    let readingData = false;
    socket.on("data", (chunk: string) => {
      pending += chunk;
      while (pending.includes("\r\n")) {
        const lineEnd = pending.indexOf("\r\n");
        const line = pending.slice(0, lineEnd);
        pending = pending.slice(lineEnd + 2);
        if (readingData) {
          if (line === ".") {
            readingData = false;
            socket.write("250 accepted\r\n");
          }
          continue;
        }
        commands.push(line);
        if (line.startsWith("EHLO")) socket.write("250-localhost\r\n250 SIZE 100000\r\n");
        else if (line.startsWith("HELO")) socket.write("250 localhost\r\n");
        else if (line.startsWith("MAIL FROM") || line.startsWith("RCPT TO") || line === "RSET")
          socket.write("250 OK\r\n");
        else if (line === "DATA") {
          readingData = true;
          socket.write("354 go ahead\r\n");
        } else if (line === "QUIT") socket.end("221 bye\r\n");
        else socket.write("502 unsupported\r\n");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("SMTP test server has no port");
  return {
    port: address.port,
    commands,
    getConnectionCount: () => connections,
    getMaxOpenConnections: () => maxOpenConnections,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    },
  };
};

export { mocks };
