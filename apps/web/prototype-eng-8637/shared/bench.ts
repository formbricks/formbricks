// PROTOTYPE (ENG-8637), throwaway. Small latency comparison: sign in once, then N authenticated GETs
// of the languages list at a fixed concurrency. Prints p50/p95/p99 and requests per second.
//   node --import tsx bench.ts <baseUrl> [requests=2000] [concurrency=10]
import { SEED_CREDENTIALS, SEED_IDS } from "../../../../packages/database/src/seed/constants";

const [base, total = "2000", concurrency = "10"] = process.argv.slice(2);
const origin = new URL(base).origin;

const main = async () => {
  const headers = {
    origin,
    "sec-fetch-site": "same-origin",
    "x-forwarded-for": "203.0.113.99",
    "x-formbricks-client-ip": "203.0.113.99",
  };
  const signIn = await fetch(`${base}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(SEED_CREDENTIALS.ADMIN),
  });
  const cookie = signIn.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  // BENCH_PATH picks another route, e.g. the native Fastify variant.
  const url = `${base}${process.env.BENCH_PATH ?? "/api/internal/languages"}?workspaceId=${SEED_IDS.WORKSPACE}`;
  const once = async () => {
    const start = performance.now();
    const response = await fetch(url, { headers: { ...headers, cookie } });
    await response.arrayBuffer();
    if (response.status !== 200) throw new Error(`status ${response.status}`);
    return performance.now() - start;
  };

  for (let i = 0; i < 50; i++) await once(); // warm-up
  const times: number[] = [];
  let remaining = Number(total);
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Number(concurrency) }, async () => {
      while (remaining-- > 0) times.push(await once());
    })
  );
  const elapsed = performance.now() - started;
  times.sort((a, b) => a - b);
  const at = (q: number) => times[Math.min(times.length - 1, Math.floor(times.length * q))].toFixed(1);
  console.log(
    `${base} n=${times.length} c=${concurrency} p50=${at(0.5)}ms p95=${at(0.95)}ms p99=${at(0.99)}ms rps=${Math.round((times.length / elapsed) * 1000)}`
  );
};

void main();
