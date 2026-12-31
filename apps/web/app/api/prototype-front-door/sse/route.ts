// PROTOTYPE (ENG-8638) — throwaway. Five SSE events, 300 ms apart (?n=&ms= override), to see whether the hop buffers.
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  const n = Number(request.nextUrl.searchParams.get("n") ?? 5);
  const ms = Number(request.nextUrl.searchParams.get("ms") ?? 300);
  const encoder = new TextEncoder();
  let i = 0;
  let timer: ReturnType<typeof setInterval>;
  const stream = new ReadableStream({
    start(controller) {
      timer = setInterval(() => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ i, t: Date.now() })}\n\n`));
        if (++i >= n) {
          clearInterval(timer);
          controller.close();
        }
      }, ms);
    },
    cancel() {
      clearInterval(timer);
      console.log("PROTOTYPE sse: client disconnect reached Next");
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform" },
  });
}
