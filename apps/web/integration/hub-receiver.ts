import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { getHubClient } from "@/modules/hub/hub-client";

type THubIntegrationCall = { method: string; url: URL; body: unknown };
/** Replace only the external Hub HTTP receiver; keep the app's real SDK transport and auth path. */
export async function startHubIntegrationReceiver(
  body: unknown,
  status = 200,
  respond?: (call: THubIntegrationCall) => { body: unknown; status: number }
) {
  const client = getHubClient();
  if (!client) throw new Error("Owned Hub integration configuration required");
  const config = client.getConfig();
  const requests: URL[] = [];
  const calls: THubIntegrationCall[] = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    requests.push(url);
    const receive = async () => {
      const raw = (await buffer(request)).toString("utf8");
      const call: THubIntegrationCall = {
        method: request.method ?? "GET",
        url,
        body: raw ? (JSON.parse(raw) as unknown) : null,
      };
      calls.push(call);
      const reply = respond?.(call) ?? { body, status };
      response.writeHead(reply.status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(reply.body));
    };
    void receive().catch(() => {
      response.writeHead(500);
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local Hub receiver address");
  client.setConfig({ baseUrl: `http://127.0.0.1:${address.port}`, auth: () => "synthetic-topic-read" });
  return {
    requests,
    calls,
    close: async () => {
      client.setConfig(config);
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}
