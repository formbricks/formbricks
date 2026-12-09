import { createServer } from "node:http";
import { getHubClient } from "@/modules/hub/hub-client";

/** Replace only the external Hub HTTP receiver; keep the app's real SDK transport and auth path. */
export async function startHubIntegrationReceiver(body: unknown, status = 200) {
  const client = getHubClient();
  if (!client) throw new Error("Owned Hub integration configuration required");
  const config = client.getConfig();
  const requests: URL[] = [];
  const server = createServer((request, response) => {
    requests.push(new URL(request.url ?? "/", "http://receiver"));
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local Hub receiver address");
  client.setConfig({ baseUrl: `http://127.0.0.1:${address.port}`, auth: () => "synthetic-topic-read" });
  return {
    requests,
    close: async () => {
      client.setConfig(config);
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      });
    },
  };
}
