// PROTOTYPE (ENG-8637), throwaway. Stands in for `next/headers` through a tsconfig path, so the shared
// functions that call `headers()` / `cookies()` run unchanged outside Next.
import { getRequestScope } from "./request-context";

export const headers = async (): Promise<Headers> => getRequestScope().headers;

export const cookies = async () => {
  const scope = getRequestScope();
  const jar = new Map(
    (scope.headers.get("cookie") ?? "")
      .split(";")
      .map((pair) => pair.trim().split("="))
      .filter(([name]) => name)
      .map(([name, ...rest]) => [name, decodeURIComponent(rest.join("="))] as const)
  );
  return {
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    has: (name: string) => jar.has(name),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: () => {
      throw new Error("prototype: cookies().set is not shimmed");
    },
    delete: () => {
      throw new Error("prototype: cookies().delete is not shimmed");
    },
  };
};
