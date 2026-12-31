// PROTOTYPE (ENG-8638) — throwaway. Counts body bytes and when they arrived, to see whether the hop buffers uploads.
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const start = Date.now();
  let bytes = 0;
  let firstChunkMs: number | null = null;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    firstChunkMs ??= Date.now() - start;
    bytes += value.byteLength;
  }
  return Response.json({
    bytes,
    firstChunkMs,
    lastChunkMs: Date.now() - start,
    contentLength: request.headers.get("content-length"),
    transferEncoding: request.headers.get("transfer-encoding"),
    rssMb: Math.round(process.memoryUsage().rss / 1048576),
  });
}
