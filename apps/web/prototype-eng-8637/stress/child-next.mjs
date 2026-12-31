// PROTOTYPE (ENG-8699), throwaway. A child process standing in for Next: answers anything, slowly on request.
import { createServer } from "node:http";

const server = createServer((req, res) => {
  const ms = Number(new URL(req.url, "http://x").searchParams.get("ms") ?? 0);
  setTimeout(() => res.end(JSON.stringify({ from: "child-next", url: req.url, sleptMs: ms })), ms);
});
server.listen(Number(process.env.CHILD_PORT), "127.0.0.1", () => console.log("[child] ready"));
process.once("SIGTERM", () => {
  console.log("[child] SIGTERM");
  server.close(() => {
    console.log("[child] closed, exit 0");
    process.exit(0);
  });
});
