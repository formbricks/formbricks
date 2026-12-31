// PROTOTYPE (ENG-8637), throwaway. The one adapter both non-Next ports share: a Next route export
// (`(req: NextRequest, props) => Promise<Response>`) run as a plain Web handler inside a request scope.
import { NextRequest } from "next/server";
import { runInRequestScope } from "./request-context";

type TNextRouteHandler = (req: NextRequest, props: never) => Promise<Response>;

export const asWebHandler =
  (handler: TNextRouteHandler) =>
  (request: Request, params: Record<string, string> = {}): Promise<Response> =>
    runInRequestScope(request, () =>
      // `NextRequest` only adds `nextUrl` (the wrapper reads `nextUrl.pathname` and `.searchParams`).
      handler(new NextRequest(request), { params: Promise.resolve(params) } as never)
    );
