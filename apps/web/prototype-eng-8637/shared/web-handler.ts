// PROTOTYPE (ENG-8637), throwaway. The one adapter both non-Next ports share: a Next route export
// (`(req: NextRequest, props) => Promise<Response>`) run as a plain Web handler inside a request scope.
import { NextRequest } from "next/server";
import { runInRequestScope } from "./request-context";

type TNextRouteHandler = (req: NextRequest, props: never) => Promise<Response>;

/**
 * `NextRequest` only adds `nextUrl` (the wrapper reads `nextUrl.pathname` and `.searchParams`). Built from
 * the parts, not `new NextRequest(request)`: @hono/node-server passes a lightweight object that is not an
 * `instanceof Request`, and Next's constructor then reads it as a URL and throws ERR_INVALID_URL.
 */
const toNextRequest = (request: Request): NextRequest =>
  new NextRequest(request.url, {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    ...(request.body ? { body: request.body, duplex: "half" } : {}),
  });

export const asWebHandler =
  (handler: TNextRouteHandler) =>
  (request: Request, params: Record<string, string> = {}): Promise<Response> =>
    runInRequestScope(request, () =>
      handler(toNextRequest(request), { params: Promise.resolve(params) } as never)
    );
