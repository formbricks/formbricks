// @vitest-environment node
import { type IncomingMessage, createServer as createHttpServer } from "node:http";
import { type AddressInfo, type Socket, connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createUpstream, startNextChild, waitForUpstream } from "./next-upstream";

vi.mock("@/lib/utils/client-ip", () => ({ FORMBRICKS_CLIENT_IP_HEADER: "x-formbricks-client-ip" }));

const closers: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

const socketPath = () => join(tmpdir(), `fb-up-${process.pid}-${Math.random().toString(36).slice(2)}.sock`);

/**
 * A child that runs `script` with Node, as the API server runs Next.js. The script is followed by a
 * listener on `ready`, so a test can wait until the script has run instead of guessing how long a
 * process takes to start.
 */
const startChild = (script: string) => {
  const ready = socketPath();
  const child = startNextChild({
    command: process.execPath,
    args: ["-e", `${script}\nrequire("node:net").createServer().listen(process.env.READY_SOCKET);`],
    env: { ...process.env, READY_SOCKET: ready },
  });
  return {
    ...child,
    ready: () => waitForUpstream({ socketPath: ready }, { timeoutMs: 20_000, intervalMs: 20 }),
  };
};

describe("waiting for Next.js", () => {
  test("resolves once the socket accepts a connection", async () => {
    const path = socketPath();
    const server = createServer((socket) => socket.destroy());
    closers.push(() => new Promise((resolve) => server.close(resolve)));
    setTimeout(() => server.listen(path), 30);

    await expect(waitForUpstream({ socketPath: path }, { timeoutMs: 2000, intervalMs: 10 })).resolves.toBe(
      undefined
    );
  });

  test("resolves for a loopback port, as pnpm dev:split uses", async () => {
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => server.close(resolve)));
    const { port } = server.address() as AddressInfo;

    await expect(
      waitForUpstream({ host: "127.0.0.1", port }, { timeoutMs: 2000, intervalMs: 10 })
    ).resolves.toBe(undefined);
  });

  test("gives up when the time runs out", async () => {
    await expect(
      waitForUpstream({ socketPath: socketPath() }, { timeoutMs: 40, intervalMs: 10 })
    ).rejects.toThrow("Next.js was not ready after 40 ms");
  });

  test("stops waiting when Next.js has stopped", async () => {
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 20);

    await expect(
      waitForUpstream({ socketPath: socketPath() }, { timeoutMs: 5000, intervalMs: 10, signal: abort.signal })
    ).rejects.toThrow("Next.js stopped before it was ready");
  });
});

describe("the Next.js child process", () => {
  test("reports the exit code of a child that ends on its own", async () => {
    const child = startChild("process.exit(7)");

    await expect(child.exited).resolves.toBe(7);
    // Nothing is left to stop.
    await expect(child.stop(1000)).resolves.toBe(undefined);
  });

  test("a command that cannot start counts as a failed child", async () => {
    const child = startNextChild({
      command: join(tmpdir(), "fb-no-such-command"),
      args: [],
      env: { ...process.env },
    });

    await expect(child.exited).resolves.toBe(1);
  });

  test("stop asks the child to shut down and waits for it", async () => {
    const child = startChild("process.on('SIGTERM', () => process.exit(0));");
    await child.ready();

    await child.stop(5000);

    await expect(child.exited).resolves.toBe(0);
  });

  test("stop ends a child that ignores the request once the grace period is over", async () => {
    const child = startChild("process.on('SIGTERM', () => {});");
    await child.ready();

    await child.stop(100);

    // Ended by a signal, so there is no exit code.
    await expect(child.exited).resolves.toBe(null);
  });
});

describe("forwarding to Next.js", () => {
  test("a plain request loses the client's connection headers and gains the client's address", async () => {
    const path = socketPath();
    const seen: IncomingMessage[] = [];
    const next = createHttpServer((request, response) => {
      seen.push(request);
      response.writeHead(200, { "content-type": "text/plain", connection: "close" });
      response.end("page");
    });
    await new Promise<void>((resolve) => next.listen(path, resolve));
    closers.push(() => new Promise((resolve) => next.close(resolve)));
    const upstream = createUpstream({ socketPath: path });
    closers.push(() => upstream.close());
    const front = createHttpServer(upstream.forward);
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => front.close(resolve)));
    const { port } = front.address() as AddressInfo;

    const response = await fetch(`http://127.0.0.1:${port}/page`, {
      headers: { "x-formbricks-client-ip": "203.0.113.9", "proxy-connection": "keep-alive" },
    });

    expect(await response.text()).toBe("page");
    expect(seen[0].headers["x-formbricks-client-ip"]).toBeUndefined();
    expect(seen[0].headers["proxy-connection"]).toBeUndefined();
    expect(seen[0].headers["x-forwarded-for"]).toBe("127.0.0.1");
  });

  test("an upgrade request is tunnelled in both directions, and the client is closed when Next.js goes away", async () => {
    const path = socketPath();
    const received: Buffer[] = [];
    const upstreamSockets: Socket[] = [];
    const next = createServer((socket) => {
      upstreamSockets.push(socket);
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk);
        if (Buffer.concat(received).toString().endsWith("first-frame")) socket.write("from-next");
      });
      socket.on("error", () => undefined);
    });
    await new Promise<void>((resolve) => next.listen(path, resolve));
    closers.push(() => new Promise((resolve) => next.close(resolve)));
    const upstream = createUpstream({ socketPath: path });
    closers.push(() => upstream.close());
    const front = createHttpServer();
    front.on("upgrade", upstream.forwardUpgrade);
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => front.close(resolve)));
    const { port } = front.address() as AddressInfo;

    const client = connect(port, "127.0.0.1");
    const answer = new Promise<string>((resolve) =>
      client.once("data", (chunk) => resolve(chunk.toString()))
    );
    client.write(
      "GET /_next/hmr HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n" +
        "x-formbricks-client-ip: 203.0.113.9\r\n\r\nfirst-frame"
    );

    expect(await answer).toBe("from-next");
    const head = Buffer.concat(received).toString();
    expect(head.startsWith("GET /_next/hmr HTTP/1.1\r\n")).toBe(true);
    expect(head).toContain("upgrade: websocket\r\n");
    expect(head).toContain("x-forwarded-for: 127.0.0.1\r\n");
    expect(head).not.toContain("x-formbricks-client-ip");

    // Next.js going away ends the client's side too.
    const closed = new Promise<void>((resolve) => client.once("close", () => resolve()));
    upstreamSockets[0].destroy();
    await closed;
  });

  test("an upgrade request is dropped when Next.js cannot be reached", async () => {
    const upstream = createUpstream({ socketPath: socketPath() });
    closers.push(() => upstream.close());
    const front = createHttpServer();
    front.on("upgrade", upstream.forwardUpgrade);
    await new Promise<void>((resolve) => front.listen(0, "127.0.0.1", resolve));
    closers.push(() => new Promise((resolve) => front.close(resolve)));
    const { port } = front.address() as AddressInfo;

    const client = connect(port, "127.0.0.1");
    const answered: Buffer[] = [];
    client.on("data", (chunk: Buffer) => answered.push(chunk));
    const closed = new Promise<number>((resolve) =>
      client.once("close", () => resolve(Buffer.concat(answered).length))
    );
    client.write(
      "GET /_next/hmr HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n"
    );

    // The socket is closed, not answered.
    await expect(closed).resolves.toBe(0);
  });
});
