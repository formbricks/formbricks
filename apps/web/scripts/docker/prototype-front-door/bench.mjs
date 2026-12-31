#!/usr/bin/env node
// PROTOTYPE (ENG-8638) — throwaway. Closed-loop keep-alive load: C connections, N requests, latency percentiles.
//   node bench.mjs <url> [n=2000] [c=16]
import http from "node:http";

const url = new URL(process.argv[2]);
const n = Number(process.argv[3] || 2000);
const c = Number(process.argv[4] || 16);
const agent = new http.Agent({ keepAlive: true, maxSockets: c });
const lat = [];
let sent = 0,
  bad = 0;
const one = () =>
  new Promise((resolve) => {
    const t = process.hrtime.bigint();
    http
      .get(
        {
          host: url.hostname,
          port: url.port,
          path: url.pathname + url.search,
          agent,
          headers: { accept: "text/html" },
        },
        (res) => {
          if (res.statusCode !== 200) bad++;
          res.resume();
          res.on("end", () => (lat.push(Number(process.hrtime.bigint() - t) / 1e6), resolve()));
        }
      )
      .on("error", () => (bad++, resolve()));
  });
const worker = async () => {
  while (sent++ < n) await one();
};
for (let i = 0; i < Math.min(200, n); i++) await one(); // warm-up, discarded
lat.length = 0;
sent = 0;
const t0 = Date.now();
await Promise.all(Array.from({ length: c }, worker));
const secs = (Date.now() - t0) / 1000;
lat.sort((a, b) => a - b);
const p = (q) => lat[Math.floor(lat.length * q)].toFixed(2);
console.log(
  JSON.stringify({
    url: url.pathname,
    n: lat.length,
    c,
    rps: Math.round(lat.length / secs),
    meanMs: (lat.reduce((a, b) => a + b, 0) / lat.length).toFixed(2),
    p50: p(0.5),
    p95: p(0.95),
    p99: p(0.99),
    non200: bad,
  })
);
agent.destroy();
