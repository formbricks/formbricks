import http from "node:http";
import type { AddressInfo } from "node:net";

/** Another site: a page on its own origin that shows `url` in an iframe. */
export const serveFramingPage = async (
  url: string
): Promise<{ origin: string; close: () => Promise<void> }> => {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "text/html" });
    response.end(
      `<!doctype html><html><head><title>Customer site</title></head><body>` +
        `<iframe title="survey" src="${url}" width="800" height="700"></iframe></body></html>`
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
};
