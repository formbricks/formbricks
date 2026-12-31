// PROTOTYPE (ENG-8638) — throwaway. Shows what Next sees behind the front door.
import { NextRequest } from "next/server";
import { getClientIpFromHeaders } from "@/lib/utils/client-ip";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return Response.json({
    url: request.url,
    nextUrlOrigin: request.nextUrl.origin,
    nextUrlBasePath: request.nextUrl.basePath,
    clientIp: await getClientIpFromHeaders(request.headers),
    privateOrigin: process.env.__NEXT_PRIVATE_ORIGIN,
    pid: process.pid,
    headers: Object.fromEntries(request.headers),
  });
}
