import { type Server, type Socket, connect as connectTcp, createServer } from "node:net";

export interface RedisProxy {
  close: () => Promise<void>;
  /** Connections the proxy closed because they sat idle for `idleTimeoutMs`. */
  reapedConnections: () => number;
  restore: () => void;
  takeDown: () => void;
  url: string;
}

/**
 * A TCP proxy in front of Redis for integration tests.
 *
 * - `takeDown` / `restore` stand in for a Redis or DNS outage (formbricks#9697): while down it drops every
 *   open connection and refuses new ones, so a client goes through its reconnect path.
 * - `idleTimeoutMs` closes any connection idle that long, as Redis does with `timeout` set and as managed
 *   Redis services and their load balancers do. It needs no `CONFIG SET`, which would reach every other
 *   client of a shared Redis.
 */
export const startRedisProxy = async (
  target: URL,
  { idleTimeoutMs }: { idleTimeoutMs?: number } = {}
): Promise<RedisProxy> => {
  const sockets = new Set<Socket>();
  let up = true;
  let reaped = 0;
  const server: Server = createServer((client) => {
    if (!up) {
      client.destroy();
      return;
    }
    const upstream = connectTcp(Number(target.port || 6379), target.hostname);
    if (idleTimeoutMs !== undefined) {
      client.setTimeout(idleTimeoutMs, () => {
        reaped += 1;
        client.destroy();
        upstream.destroy();
      });
    }
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.on("close", () => {
        sockets.delete(socket);
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Redis proxy did not bind a port");

  const proxied = new URL(target.toString());
  proxied.hostname = "127.0.0.1";
  proxied.port = String(address.port);

  return {
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    reapedConnections: () => reaped,
    restore: () => {
      up = true;
    },
    takeDown: () => {
      up = false;
      for (const socket of sockets) socket.destroy();
    },
    url: proxied.toString(),
  };
};
