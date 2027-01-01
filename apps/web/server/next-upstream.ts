import { type ChildProcess, spawn } from "node:child_process";
import { Agent, type IncomingMessage, type ServerResponse, request as httpRequest } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { FORMBRICKS_CLIENT_IP_HEADER } from "@/lib/utils/client-ip";

/**
 * Next.js behind the API server (ADR 0130): started as a child that listens on a Unix socket, and
 * reached with plain `node:http`. Everything the API server does not answer itself goes through here
 * unchanged, so a page request sees what it saw when Next.js owned the port.
 */

/** A Unix socket in the container; a loopback port only for `pnpm dev:split`, where `next dev` has no socket. */
export type TUpstreamTarget = { socketPath: string } | { host: string; port: number };

export type TUpstream = {
  forward: (request: IncomingMessage, response: ServerResponse) => void;
  forwardUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
  close: () => void;
};

const forwardedHeaders = (request: IncomingMessage): Record<string, string | string[] | undefined> => {
  const headers = { ...request.headers };
  // Next.js fills this in from the connection when it is absent, and the address resolution in Proxy
  // reads it. Behind the socket the connection is ours, so the client's address is filled in here.
  headers["x-forwarded-for"] ??= request.socket.remoteAddress;
  // Proxy sets its own; a client's copy must not reach it even if Proxy were skipped.
  delete headers[FORMBRICKS_CLIENT_IP_HEADER];
  return headers;
};

// These describe the connection between the two processes, not the one to the client.
const CONNECTION_HEADERS: ReadonlySet<string> = new Set(["connection", "keep-alive"]);

/**
 * The headers of a request forwarded as a plain request. The client's connection headers stop here
 * (RFC 9110 §7.6.1): with `Upgrade` passed on, Next.js would take the request as a protocol upgrade
 * and hold the socket open without answering.
 */
const plainRequestHeaders = (request: IncomingMessage): Record<string, string | string[] | undefined> => {
  const headers = forwardedHeaders(request);
  for (const name of [...CONNECTION_HEADERS, "upgrade", "proxy-connection"]) delete headers[name];
  return headers;
};

// The body is framed again for the client's connection: chunked for HTTP/1.1, by closing for an
// HTTP/1.0 client (nginx's default towards an upstream), which cannot read a chunked body.
const RESPONSE_CONNECTION_HEADERS: ReadonlySet<string> = new Set([
  ...CONNECTION_HEADERS,
  "transfer-encoding",
]);

const withoutConnectionHeaders = (rawHeaders: string[]): string[] => {
  const kept: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (!RESPONSE_CONNECTION_HEADERS.has(rawHeaders[index].toLowerCase()))
      kept.push(rawHeaders[index], rawHeaders[index + 1]);
  }
  return kept;
};

/** The request line and headers of an upgrade request, as bytes for the socket to Next.js. */
const toRequestHead = (request: IncomingMessage): string => {
  const lines: string[] = [];
  for (const [name, value] of Object.entries(forwardedHeaders(request))) {
    for (const item of [value].flat()) {
      if (item !== undefined) lines.push(`${name}: ${item}`);
    }
  }
  return `${request.method} ${request.url} HTTP/1.1\r\n${lines.join("\r\n")}\r\n\r\n`;
};

export const createUpstream = (target: TUpstreamTarget): TUpstream => {
  const agent = new Agent({ keepAlive: true });

  const forward: TUpstream["forward"] = (request, response) => {
    const upstreamRequest = httpRequest({
      ...target,
      agent,
      method: request.method,
      path: request.url,
      headers: plainRequestHeaders(request),
    });

    upstreamRequest.on("response", (upstreamResponse) => {
      response.writeHead(
        upstreamResponse.statusCode ?? 502,
        upstreamResponse.statusMessage,
        withoutConnectionHeaders(upstreamResponse.rawHeaders)
      );
      upstreamResponse.pipe(response);
      // A response cut short upstream must be cut short for the client too, not ended as if complete.
      upstreamResponse.on("error", () => response.destroy());
      upstreamResponse.on("aborted", () => response.destroy());
    });
    upstreamRequest.on("error", () => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      response.writeHead(502, { "content-length": "0" });
      response.end();
    });
    // The client left: stop the work upstream.
    response.on("close", () => {
      if (!response.writableFinished) upstreamRequest.destroy();
    });

    request.pipe(upstreamRequest);
  };

  const forwardUpgrade: TUpstream["forwardUpgrade"] = (request, socket, head) => {
    const upstreamSocket =
      "socketPath" in target ? connect(target.socketPath) : connect(target.port, target.host);
    const close = () => {
      upstreamSocket.destroy();
      socket.destroy();
    };
    upstreamSocket.on("error", close);
    socket.on("error", close);
    // Either side going away ends the pair: a half-open tunnel would hold both descriptors.
    upstreamSocket.on("close", close);
    socket.on("close", close);
    upstreamSocket.on("connect", () => {
      upstreamSocket.write(toRequestHead(request));
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    });
  };

  return { forward, forwardUpgrade, close: () => agent.destroy() };
};

const canConnect = (target: TUpstreamTarget): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = "socketPath" in target ? connect(target.socketPath) : connect(target.port, target.host);
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/** Resolves when the target accepts connections; rejects when `signal` aborts or the time runs out. */
export const waitForUpstream = async (
  target: TUpstreamTarget,
  options: { timeoutMs: number; signal?: AbortSignal; intervalMs?: number }
): Promise<void> => {
  const deadline = Date.now() + options.timeoutMs;
  for (;;) {
    if (options.signal?.aborted) throw new Error("Next.js stopped before it was ready");
    if (await canConnect(target)) return;
    if (Date.now() >= deadline) throw new Error(`Next.js was not ready after ${options.timeoutMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 100));
  }
};

export type TNextChild = {
  /** Settles when the child has exited, with its exit code (null when a signal ended it). */
  exited: Promise<number | null>;
  /** Ask the child to shut down, and end it if it has not after `graceMs`. */
  stop: (graceMs: number) => Promise<void>;
};

/**
 * Start Next.js as a child. Its output goes to this process's output. The IPC channel carries no
 * messages: the child watches it close, which is how it learns that this process is gone without
 * having been told to stop.
 */
export const startNextChild = (options: {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  cwd?: string;
}): TNextChild => {
  const child: ChildProcess = spawn(options.command, options.args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ["ignore", "inherit", "inherit", "ipc"],
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", (code) => resolve(code));
    child.once("error", () => resolve(1));
  });

  const stop: TNextChild["stop"] = async (graceMs) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
    await exited;
    clearTimeout(timer);
  };

  return { exited, stop };
};
