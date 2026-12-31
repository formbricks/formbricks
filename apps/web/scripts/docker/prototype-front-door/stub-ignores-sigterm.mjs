// PROTOTYPE (ENG-8638): a fake Next child that listens and ignores SIGTERM, to exercise the SIGKILL deadline.
import http from "node:http";

process.on("SIGTERM", () => console.log("stub: ignoring SIGTERM"));
http.createServer((_, res) => res.end("stub")).listen(process.env.NEXT_LISTEN_SOCKET);
