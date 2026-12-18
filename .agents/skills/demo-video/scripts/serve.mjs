// Serves a folder of static pages on localhost, for scenes that show a feature on a visitor's website.
// Usage: node <skill>/scripts/serve.mjs FOLDER [port]   (port 8777 by default)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";

const [folder, port = "8777"] = process.argv.slice(2);
if (!folder) {
  console.error("usage: serve.mjs FOLDER [port]");
  process.exit(1);
}
const root = resolve(folder);
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml" };

createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://localhost").pathname));
  const file = join(root, path.endsWith("/") ? path + "index.html" : path);
  if (!file.startsWith(root)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    // no-store: a page edited between two recordings is never served stale.
    res.writeHead(200, { "Content-Type": TYPES[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(Number(port), "127.0.0.1", () => console.log(`serving ${root} on http://localhost:${port}`));
