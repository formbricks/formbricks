// PROTOTYPE (ENG-8637), throwaway. Stands in for `next/server` through a tsconfig path: the request and
// response classes are Next's own (plain classes, no runtime needed), `after()` is ours.
import { getRequestScope } from "./request-context";

export { NextRequest } from "next/dist/server/web/spec-extension/request";
export { NextResponse } from "next/dist/server/web/spec-extension/response";
export { userAgent, userAgentFromString } from "next/dist/server/web/spec-extension/user-agent";

export const after = (task: (() => unknown) | Promise<unknown>): void => {
  if (typeof task !== "function") return void task.catch((error) => console.error("after() failed", error));
  getRequestScope().after.push(task);
};
