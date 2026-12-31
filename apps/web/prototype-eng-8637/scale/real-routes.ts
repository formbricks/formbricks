// PROTOTYPE (ENG-8699), throwaway. Every real `route.ts` of apps/web, imported eagerly, as a mount table.
type TRouteModule = Record<string, unknown>;
const modules = import.meta.glob<TRouteModule>("../../app/**/route.ts", { eager: true });

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"] as const;
export type TNextHandler = (req: never, props: never) => Promise<Response>;
export type TRealRoute = { paths: string[]; pattern: string; handlers: [(typeof METHODS)[number], TNextHandler][] };

export const realRoutes: TRealRoute[] = Object.entries(modules).map(([file, module]) => {
  const segments = file.replace(/^.*\/app\//, "").split("/").slice(0, -1).filter((s) => !/^\(.*\)$/.test(s));
  let optional = false;
  const pattern =
    "/" +
    segments
      .map((s) => {
        if (/^\[\[\.\.\..+\]\]$/.test(s)) return (optional = true), "*";
        if (/^\[\.\.\..+\]$/.test(s)) return "*";
        const param = /^\[(.+)\]$/.exec(s);
        return param ? `:${param[1]}` : s;
      })
      .join("/");
  return {
    pattern,
    paths: optional ? [pattern.replace(/\/\*$/, "") || "/", pattern] : [pattern],
    handlers: METHODS.filter((m) => typeof module[m] === "function").map((m) => [m, module[m] as TNextHandler]),
  };
});
