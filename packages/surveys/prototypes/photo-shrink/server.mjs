// PROTOTYPE (ENG-8292). Static server on the LAN so phones can open the page.
// Serves public/, the local sample set under /samples/, and saves POSTed results to results/.
import { createReadStream, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces, homedir } from "node:os";
import { dirname, extname, resolve } from "node:path";

const root = dirname(new URL(import.meta.url).pathname);
const samples = process.env.SAMPLES_DIR ?? resolve(homedir(), "pandeyman/work/photo-samples-eng-8291");
const port = Number(process.env.PORT ?? 8292);
const types = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".jpg": "image/jpeg", ".png": "image/png", ".heic": "image/heic" };
const isSample = (name) => /\.(jpe?g|png|heic|webp)$/i.test(name);

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/report") {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      mkdirSync(resolve(root, "results"), { recursive: true });
      const label = (url.searchParams.get("label") ?? "run").replace(/[^\w.-]/g, "_");
      writeFileSync(resolve(root, "results", `${Date.now()}-${label}.json`), body);
      res.end("saved");
    });
    return;
  }
  if (req.method === "POST" && url.pathname === "/output") {
    const dir = resolve(root, "results", "outputs", (url.searchParams.get("label") || "run").replace(/[^\w.-]/g, "_"));
    mkdirSync(dir, { recursive: true });
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      writeFileSync(resolve(dir, url.searchParams.get("name").replace(/[^\w.-]/g, "_")), Buffer.concat(chunks));
      res.end("saved");
    });
    return;
  }
  if (url.pathname === "/samples.json") {
    const files = readdirSync(samples).filter(isSample).sort().map((name) => ({ name, size: statSync(resolve(samples, name)).size }));
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(files));
    return;
  }
  const name = decodeURIComponent(url.pathname);
  const file = name.startsWith("/samples/")
    ? resolve(samples, name.slice(9))
    : resolve(root, "public", name === "/" ? "index.html" : name.slice(1));
  if (!file.startsWith(samples) && !file.startsWith(resolve(root, "public"))) return res.writeHead(403).end();
  try {
    statSync(file);
  } catch {
    return res.writeHead(404).end();
  }
  res.setHeader("content-type", types[extname(file).toLowerCase()] ?? "application/octet-stream");
  res.setHeader("cache-control", "no-store");
  createReadStream(file).pipe(res);
}).listen(port, "0.0.0.0", () => {
  const lan = Object.values(networkInterfaces()).flat().find((i) => i.family === "IPv4" && !i.internal)?.address;
  console.log(`photo-shrink prototype: http://localhost:${port}  (phones: http://${lan}:${port})`);
});
