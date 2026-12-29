#!/usr/bin/env node
// ENG-8645: static inventory of what ties each apps/web route file to Next.js.
//
// Two passes over the same parse:
//   1. LOAD graph   - module level. Which files does Node have to evaluate when the route file is imported?
//                     (value imports, re-exports, side-effect imports, literal dynamic import()/require()).
//   2. CALL graph   - symbol level. Starting from the route's exports, which top-level declarations are
//                     referenced (value positions only), followed through import bindings and re-exports?
//                     A Next API counts only when a reachable declaration references its import binding.
//
// Node built-ins only, plus a TypeScript compiler used purely as a parser (no program, no type checker):
//   node docs/research/ENG-8645-route-next-deps.mjs --ts <path-to>/node_modules/typescript [--json out.json]
// Run from the repo root. Reads the working tree; writes only the optional --json file.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
const arg = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const ts = createRequire(import.meta.url)(path.resolve(arg("--ts") ?? "node_modules/typescript"));
const WEB = "apps/web";
const EXTS = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);

const walk = (dir, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next" || e.name === "dist") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
};
const routes = walk(path.join(WEB, "app"))
  .filter((f) => /\/route\.(ts|tsx|js)$/.test(f))
  .sort();

// ---------------------------------------------------------------- resolution
const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};
const tryFile = (base) => {
  if (isFile(base) && EXTS.includes(path.extname(base))) return base;
  const noExt = base.replace(/\.(js|mjs|cjs|jsx)$/, ""); // "./x.js" written for "./x.ts"
  for (const b of [base, noExt]) {
    for (const e of EXTS) if (isFile(b + e)) return b + e;
    for (const e of EXTS) if (isFile(path.join(b, "index" + e))) return path.join(b, "index" + e);
  }
  return null;
};
const jsonc = (p) => {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\s*\/\/.*$/gm, ""));
  } catch {
    return null;
  }
};
const pkgCache = new Map();
const pkgInfo = (name) => {
  if (!pkgCache.has(name)) {
    const dir = path.join("packages", name);
    const alias = jsonc(path.join(dir, "tsconfig.json"))?.compilerOptions?.paths?.["@/*"]?.[0];
    pkgCache.set(name, { dir, pj: jsonc(path.join(dir, "package.json")), aliasDir: alias ? path.join(dir, alias.replace(/\*$/, "")) : dir });
  }
  return pkgCache.get(name);
};
const resolvePkg = (name, sub) => {
  const { dir, pj } = pkgInfo(name);
  if (!pj) return null;
  const key = sub ? "./" + sub : ".";
  const cands = [];
  const collect = (t, star) => {
    if (!t) return;
    if (typeof t === "string") cands.push(star === undefined ? t : t.replace("*", star));
    else if (Array.isArray(t)) t.forEach((x) => collect(x, star));
    else Object.values(t).forEach((x) => collect(x, star));
  };
  const ex = pj.exports;
  if (ex && typeof ex === "object") {
    if (ex[key]) collect(ex[key]);
    for (const [k, v] of Object.entries(ex)) {
      if (!k.includes("*")) continue;
      const [pre, post] = k.split("*");
      if (key.startsWith(pre) && key.endsWith(post)) collect(v, key.slice(pre.length, key.length - post.length));
    }
  } else if (typeof ex === "string" && !sub) cands.push(ex);
  if (!sub && pj.main) cands.push(pj.main);
  const tries = [];
  for (const c of cands) {
    const bare = c.replace(/^\.\//, "").replace(/\.d\.ts$/, "").replace(/\.(umd\.cjs|cjs|mjs|js|ts|tsx)$/, "");
    // packages publish dist/, the source of truth is src/
    tries.push(bare, bare.replace(/^dist\/src\//, "src/"), bare.replace(/^dist\//, "src/"), bare.replace(/^dist\//, ""));
  }
  tries.push(sub ? "src/" + sub : "src/index", sub ? sub : "index");
  for (const t of tries) {
    if (t.startsWith("dist")) continue;
    const r = tryFile(path.join(dir, t));
    if (r) return r;
  }
  return null;
};
const unresolved = new Set();
// returns a repo-relative file, null (internal but not found) or undefined (external package)
const resolve = (spec, from) => {
  if (spec.startsWith(".")) return tryFile(path.join(path.dirname(from), spec));
  if (spec.startsWith("@/")) {
    const m = /^packages\/([^/]+)\//.exec(from);
    return tryFile(path.join(m ? pkgInfo(m[1]).aliasDir : WEB, spec.slice(2)));
  }
  const m = /^@formbricks\/([^/]+)(?:\/(.+))?$/.exec(spec);
  if (m && fs.existsSync(path.join("packages", m[1]))) return resolvePkg(m[1], m[2]);
  return undefined;
};

// ---------------------------------------------------------------- parsing
const isNextSpec = (s) => s === "next" || s.startsWith("next/");
const isMarkerSpec = (s) => isNextSpec(s) || s === "react" || s === "server-only" || s === "client-only";
const fileCache = new Map();
const parse = (file) => {
  if (fileCache.has(file)) return fileCache.get(file);
  const text = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const info = {
    file,
    useClient: false,
    useServer: false,
    loadEdges: new Set(), // resolved files evaluated when this file is evaluated
    loadMarkers: new Set(), // "spec" of marker modules evaluated (value import of any kind)
    imports: new Map(), // local -> { spec, name, to }
    decls: new Map(), // top-level name -> { refs:Set, typeRefs:Set, dyn:Set<file>, members:Map<local, Set<member>> }
    exports: new Map(), // exported name -> { local } | { to, spec, name }
    stars: [], // export * from
    uses: new Set(),
    externals: new Set(), // external packages evaluated by this file
  };
  fileCache.set(file, info);
  for (const st of sf.statements) {
    if (ts.isExpressionStatement(st) && ts.isStringLiteral(st.expression)) {
      if (st.expression.text === "use client") info.useClient = true;
      if (st.expression.text === "use server") info.useServer = true;
    } else break;
  }
  const load = (spec) => {
    if (isMarkerSpec(spec)) info.loadMarkers.add(spec);
    const to = resolve(spec, file);
    if (to === null) unresolved.add(`${spec} <- ${file}`);
    else if (to) info.loadEdges.add(to);
    else info.externals.add(spec);
    return to;
  };
  const MODULE = "(module scope)";
  const decl = (name) => {
    if (!info.decls.has(name)) info.decls.set(name, { refs: new Set(), typeRefs: new Set(), dyn: new Set(), members: new Map() });
    return info.decls.get(name);
  };
  const isRefPosition = (id) => {
    const p = id.parent;
    if (!p) return false;
    if (ts.isPropertyAccessExpression(p) && p.name === id) return false;
    if (ts.isQualifiedName(p) && p.right === id) return false;
    if ((ts.isPropertyAssignment(p) || ts.isPropertySignature(p) || ts.isPropertyDeclaration(p) || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isGetAccessor(p) || ts.isSetAccessor(p) || ts.isEnumMember(p) || ts.isJsxAttribute(p) || ts.isNamedTupleMember(p) || ts.isLabeledStatement(p)) && p.name === id) return false;
    if (ts.isBindingElement(p)) return false; // both sides: property name or a new local binding
    if ((ts.isVariableDeclaration(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassDeclaration(p) || ts.isClassExpression(p) || ts.isTypeParameterDeclaration(p)) && p.name === id) return false;
    if (ts.isImportSpecifier(p) || ts.isExportSpecifier(p) || ts.isImportClause(p) || ts.isNamespaceImport(p)) return false;
    return true;
  };
  const collect = (node, d, inType) => {
    const typeHere = inType || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
    if (ts.isIdentifier(node)) {
      if (isRefPosition(node)) {
        (typeHere ? d.typeRefs : d.refs).add(node.text);
        // remember which members of a namespace/object binding are used: `NextResponse.json`, `ns.fn`
        const p = node.parent;
        if (!typeHere && ts.isPropertyAccessExpression(p) && p.expression === node) {
          if (!d.members.has(node.text)) d.members.set(node.text, new Set());
          let top = p; // `auth.api.getSession` -> "api.getSession"
          const parts = [p.name.text];
          while (parts.length < 3 && ts.isPropertyAccessExpression(top.parent) && top.parent.expression === top) {
            top = top.parent;
            parts.push(top.name.text);
          }
          d.members.get(node.text).add(parts.join("."));
        } else if (!typeHere) {
          if (!d.members.has(node.text)) d.members.set(node.text, new Set());
          d.members.get(node.text).add(ts.isNewExpression(p) && p.expression === node ? "new" : ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword ? "instanceof" : "(value)");
        }
      }
      return;
    }
    if (ts.isCallExpression(node)) {
      const a = node.arguments[0];
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(node.expression) && node.expression.text === "require");
      if (dynamic && a && ts.isStringLiteralLike(a)) {
        const to = load(a.text);
        if (to) d.dyn.add(to);
        if (isMarkerSpec(a.text)) d.refs.add(`dynamic:${a.text}`);
      }
    }
    ts.forEachChild(node, (c) => collect(c, d, typeHere));
  };
  const hasMod = (n, k) => !!ts.getModifiers?.(n)?.some((m) => m.kind === k);
  const bindingNames = (name, out = []) => {
    if (ts.isIdentifier(name)) out.push(name.text);
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindingNames(el.name, out);
    return out;
  };
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && ts.isStringLiteral(st.moduleSpecifier)) {
      const spec = st.moduleSpecifier.text;
      const c = st.importClause;
      if (!c) {
        load(spec); // side-effect import
        continue;
      }
      const wholeType = c.isTypeOnly;
      const bindings = [];
      if (c.name) bindings.push([c.name.text, "default", wholeType]);
      if (c.namedBindings) {
        if (ts.isNamespaceImport(c.namedBindings)) bindings.push([c.namedBindings.name.text, "*", wholeType]);
        else for (const el of c.namedBindings.elements) bindings.push([el.name.text, (el.propertyName ?? el.name).text, wholeType || el.isTypeOnly]);
      }
      // `import type` and all-`type` specifier lists are erased by SWC/esbuild; they do not load the module.
      const value = bindings.some((b) => !b[2]);
      const to = value ? load(spec) : resolve(spec, file);
      for (const [local, name, typeOnly] of bindings) info.imports.set(local, { spec, name, to: to ?? null, typeOnly });
    } else if (ts.isExportDeclaration(st)) {
      if (st.moduleSpecifier && ts.isStringLiteral(st.moduleSpecifier)) {
        const spec = st.moduleSpecifier.text;
        if (st.isTypeOnly) continue;
        const to = load(spec);
        if (!st.exportClause) info.stars.push({ to, spec });
        else if (ts.isNamedExports(st.exportClause)) {
          for (const el of st.exportClause.elements) if (!el.isTypeOnly) info.exports.set(el.name.text, { to: to ?? null, spec, name: (el.propertyName ?? el.name).text });
        } else info.exports.set(st.exportClause.name.text, { to: to ?? null, spec, name: "*" });
      } else if (st.exportClause && ts.isNamedExports(st.exportClause) && !st.isTypeOnly) {
        for (const el of st.exportClause.elements) if (!el.isTypeOnly) info.exports.set(el.name.text, { local: (el.propertyName ?? el.name).text });
      }
    } else if (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st) || ts.isEnumDeclaration(st)) {
      const isDefault = hasMod(st, ts.SyntaxKind.DefaultKeyword);
      const name = st.name?.text ?? "default";
      collect(st, decl(name), false);
      if (hasMod(st, ts.SyntaxKind.ExportKeyword)) info.exports.set(isDefault ? "default" : name, { local: name });
    } else if (ts.isVariableStatement(st)) {
      const exported = hasMod(st, ts.SyntaxKind.ExportKeyword);
      for (const vd of st.declarationList.declarations) {
        for (const name of bindingNames(vd.name)) {
          collect(vd, decl(name), false);
          if (exported) info.exports.set(name, { local: name });
        }
      }
    } else if (ts.isExportAssignment(st)) {
      collect(st.expression, decl("default"), false);
      info.exports.set("default", { local: "default" });
    } else if (ts.isInterfaceDeclaration(st) || ts.isTypeAliasDeclaration(st) || ts.isModuleDeclaration(st)) {
      // erased
    } else {
      collect(st, decl(MODULE), false); // top-level statements run on load
    }
  }
  if (/\.nextUrl\b/.test(text)) info.uses.add("req.nextUrl");
  if (/\b(req|request)\.cookies\b/.test(text)) info.uses.add("req.cookies");
  for (const m of text.matchAll(/export const (dynamic|revalidate|runtime|maxDuration|fetchCache|preferredRegion)\b/g)) info.uses.add(`segment-config:${m[1]}`);
  return info;
};

// ---------------------------------------------------------------- categories
const category = (spec, name) => {
  if (spec === "server-only" || spec === "client-only") return spec;
  if (spec === "react") return name === "cache" ? "react:cache" : null;
  if (spec === "next/server") return name === "after" ? "next/server:after" : name === "NextRequest" || name === "NextResponse" ? "next/server:NextRequest|NextResponse" : `next/server:${name}`;
  if (spec === "next/headers") return `next/headers:${name}`;
  if (spec === "next/cache") return "next/cache";
  if (spec === "next/navigation") return "next/navigation";
  if (isNextSpec(spec)) return `${spec}:${name}`;
  return null;
};
const tree = (f) => {
  const r = f.slice((WEB + "/app/").length);
  if (/^api\/\(internal\)\/(envoy-auth|traefik-auth)\//.test(r) || r.startsWith("api/v3/gateway/")) return "gateway-auth";
  if (r.startsWith("api/internal/")) return "api/internal"; // the api/(internal) route group serves /api/<x>, not /api/internal
  for (const t of ["api/v3", "api/v2", "api/v1", "api/auth", "api/mcp"]) if (r.startsWith(t + "/")) return t;
  if (r.startsWith("storage/")) return "storage";
  if (r.startsWith("health/")) return "health";
  return "other";
};

// ---------------------------------------------------------------- pass 1: load graph
const loadReach = (start) => {
  const parent = new Map([[start, null]]);
  const queue = [start];
  const clientStops = [];
  while (queue.length) {
    const f = queue.shift();
    const info = parse(f);
    if (info.useClient && f !== start) {
      clientStops.push(f); // server sees a client reference, not the module body
      continue;
    }
    for (const to of info.loadEdges) if (!parent.has(to)) {
      parent.set(to, f);
      queue.push(to);
    }
  }
  return { parent, clientStops };
};
const chain = (parent, k) => {
  const p = [];
  for (let c = k; c; c = parent.get(c)) p.unshift(c);
  return p;
};

// ---------------------------------------------------------------- pass 2: call graph
const key = (f, n) => `${f}#${n}`;
// resolve an export name of a file to concrete (file, decl) nodes
const resolveExport = (file, name, seen = new Set()) => {
  const k = key(file, name);
  if (seen.has(k)) return [];
  seen.add(k);
  const info = parse(file);
  if (info.useClient) return [];
  if (name === "*") {
    const out = [];
    for (const n of info.exports.keys()) out.push(...resolveExport(file, n, seen));
    for (const s of info.stars) if (s.to) out.push(...resolveExport(s.to, "*", seen));
    return out;
  }
  const e = info.exports.get(name);
  if (e) {
    if (e.local !== undefined) {
      if (info.decls.has(e.local)) return [{ file, name: e.local }];
      const imp = info.imports.get(e.local);
      if (imp) return imp.to ? resolveExport(imp.to, imp.name, seen) : [{ file, name: e.local, external: imp }];
      return [];
    }
    return e.to ? resolveExport(e.to, e.name, seen) : [{ file, name, external: { spec: e.spec, name: e.name } }];
  }
  for (const s of info.stars) {
    if (!s.to) continue;
    const r = resolveExport(s.to, name, seen);
    if (r.length) return r;
  }
  return [];
};
// `cut`: nodes that are reached but not expanded ("assume this one is fixed")
const callReach = (route, cut = new Set()) => {
  const parent = new Map();
  const queue = [];
  const hits = []; // { category, spec, name, members, at }
  const typeHits = [];
  const liveFiles = new Set();
  const memberUse = new Map(); // target node key -> Set(member chains used on a binding that resolves to it)
  const push = (f, n, from) => {
    const k = key(f, n);
    if (parent.has(k)) return;
    parent.set(k, from);
    if (!cut.has(k)) queue.push([f, n]);
  };
  const enter = (f, from) => {
    if (liveFiles.has(f)) return;
    liveFiles.add(f);
    if (parse(f).decls.has("(module scope)")) push(f, "(module scope)", from);
  };
  const followExport = (f, n, from) => {
    for (const t of resolveExport(f, n)) {
      if (t.external) {
        const c = category(t.external.spec, t.external.name);
        if (c) hits.push({ category: c, spec: t.external.spec, name: t.external.name, members: ["(re-exported)"], at: from });
      } else push(t.file, t.name, from);
    }
  };
  const rinfo = parse(route);
  enter(route, null);
  for (const n of rinfo.exports.keys()) followExport(route, n, null);
  for (const s of rinfo.stars) if (s.to) followExport(s.to, "*", null);
  while (queue.length) {
    const [f, n] = queue.shift();
    const info = parse(f);
    const k = key(f, n);
    enter(f, k);
    const d = info.decls.get(n);
    if (!d) continue;
    for (const to of d.dyn) followExport(to, "*", k);
    for (const r of d.refs) {
      if (r.startsWith("dynamic:")) {
        hits.push({ category: category(r.slice(8), "*") ?? r, spec: r.slice(8), name: "*", members: ["dynamic import"], at: k });
        continue;
      }
      if (r !== n && info.decls.has(r)) push(f, r, k);
      const imp = info.imports.get(r);
      if (!imp || imp.typeOnly) continue;
      const c = category(imp.spec, imp.name);
      if (c) hits.push({ category: c, spec: imp.spec, name: imp.name, members: [...(d.members.get(r) ?? [])], at: k });
      else if (imp.to) {
        followExport(imp.to, imp.name, k);
        for (const t of resolveExport(imp.to, imp.name)) {
          if (t.external) continue;
          const tk = key(t.file, t.name);
          if (!memberUse.has(tk)) memberUse.set(tk, new Set());
          for (const m of d.members.get(r) ?? []) memberUse.get(tk).add(m);
        }
      }
    }
    for (const r of d.typeRefs) {
      const imp = info.imports.get(r);
      if (imp && isNextSpec(imp.spec) && !d.refs.has(r)) typeHits.push({ spec: imp.spec, name: imp.name, at: k });
    }
  }
  return { parent, hits, typeHits, liveFiles, memberUse };
};

// ---------------------------------------------------------------- run
const W = (p) => `${WEB}/${p}`;
// The Better Auth instance. Its config object references hooks and e-mail callbacks that call cookies()/after();
// they run inside auth flows (sign-in, sign-up, 2FA ...), not on a session read. Reachability through this node
// alone is reported separately ("via auth instance") and only counted for routes that drive an auth flow.
const AUTH = W("modules/auth/lib/auth.ts#auth");
// Shared carriers: one fix here frees every route behind it. Anything else is "route-local".
const SHARED = new Set([
  W("lib/authorization/context.ts#scheduleChecksPerRequestObservation"),
  W("modules/ee/audit-logs/lib/handler.ts#queueAuditEvent"),
  W("modules/auth/lib/session.ts#getBetterAuthSession"),
  W("lib/utils/client-ip.ts#getClientIpFromHeaders"),
  W("modules/ee/audit-logs/lib/request-metadata.ts#getAuditRequestMetadata"),
  W("lib/utils/locale.ts#findMatchingLocale"),
  W("lib/feedback-source/mapping-reconciliation.ts#scheduleFeedbackSourceReconciliation"),
]);
// Helpers worth naming per route (deliverable 4). Reported when live in the route's call graph.
const HELPERS = {
  withV3ApiWrapper: W("app/api/v3/lib/api-wrapper.ts#withV3ApiWrapper"),
  withV1ApiWrapper: W("app/lib/api/with-api-logging.ts#withV1ApiWrapper"),
  authenticatedApiClient: W("modules/api/v2/auth/authenticated-api-client.ts#authenticatedApiClient"),
  "apiWrapper(v2)": W("modules/api/v2/auth/api-wrapper.ts#apiWrapper"),
  "authenticateRequest(v1)": W("app/api/v1/auth.ts#authenticateRequest"),
  "authenticateRequest(v2)": W("modules/api/v2/auth/authenticate-request.ts#authenticateRequest"),
  getSession: W("modules/auth/lib/session.ts#getSession"),
  authInstance: AUTH,
  withAuthorizationSurface: W("lib/authorization/context.ts#withAuthorizationSurface"),
  queueAuditEvent: W("modules/ee/audit-logs/lib/handler.ts#queueAuditEvent"),
  applyIPRateLimit: W("modules/core/rate-limit/helpers.ts#applyIPRateLimit"),
  applyRateLimit: W("modules/core/rate-limit/helpers.ts#applyRateLimit"),
  getClientIpFromHeaders: W("lib/utils/client-ip.ts#getClientIpFromHeaders"),
};
const SHIM = {
  "next/server:after": "after()",
  "next/headers:headers": "headers()",
  "next/headers:cookies": "cookies()",
  "next/server:NextRequest|NextResponse": "NextRequest/NextResponse value",
  "next/server:userAgent": "userAgent()",
  "next/og:ImageResponse": "next/og ImageResponse",
  "next/navigation": "redirect()/notFound()",
  "next/cache": "revalidatePath()",
};
const fileOf = (k) => k.slice(0, k.lastIndexOf("#"));

const out = { routes: [], unresolved: [], clientStops: {} };
const loadCarriers = new Map();
const callCarriers = new Map();
const liveFileRoutes = new Map();
const loadFileRoutes = new Map();
const nextishExternals = new Map();
for (const r of routes) {
  const lr = loadReach(r);
  const rinfo = parse(r);
  // the handler file: route.ts itself, or the module it re-exports its methods from
  const handlerFiles = new Set([r]);
  for (const n of rinfo.exports.keys()) if (METHODS.has(n)) for (const t of resolveExport(r, n)) handlerFiles.add(t.file);
  const load = {};
  for (const f of lr.parent.keys()) {
    loadFileRoutes.set(f, (loadFileRoutes.get(f) ?? 0) + 1);
    const info = parse(f);
    if (info.useClient && f !== r) continue;
    for (const e of info.externals) if (/next/i.test(e) && !isNextSpec(e)) {
      if (!nextishExternals.has(e)) nextishExternals.set(e, { routes: new Set(), files: new Set() });
      nextishExternals.get(e).routes.add(r);
      nextishExternals.get(e).files.add(f);
    }
    for (const spec of info.loadMarkers) {
      const e = (load[spec] ??= { direct: false, carriers: 0, nearest: null });
      if (handlerFiles.has(f)) e.direct = true;
      else {
        e.carriers++;
        const c = chain(lr.parent, f);
        if (!e.nearest || c.length < e.nearest.length) e.nearest = c;
      }
      const k = `${spec}\t${f}`;
      if (!loadCarriers.has(k)) loadCarriers.set(k, new Set());
      loadCarriers.get(k).add(r);
    }
  }
  for (const s of lr.clientStops) out.clientStops[s] = (out.clientStops[s] ?? 0) + 1;

  const cr = callReach(r);
  const noAuth = callReach(r, new Set([AUTH]));
  const noAuthSites = new Set(noAuth.hits.map((h) => `${h.category}\t${h.at}`));
  for (const f of cr.liveFiles) liveFileRoutes.set(f, (liveFileRoutes.get(f) ?? 0) + 1);
  const authMembers = [...(cr.memberUse.get(AUTH) ?? [])].sort();
  // a route drives an auth flow when it uses the instance for anything but a session read
  const authFlow = authMembers.some((m) => m !== "api.getSession");
  const call = {};
  for (const h of cr.hits) {
    const viaAuthOnly = !noAuthSites.has(`${h.category}\t${h.at}`);
    const e = (call[h.category] ??= { direct: false, sites: [] });
    if (handlerFiles.has(fileOf(h.at))) e.direct = true;
    if (!e.sites.some((s) => s.at === h.at)) e.sites.push({ at: h.at, shared: SHARED.has(h.at), viaAuthOnly, members: h.members.map((m) => `${h.name}.${m}`), chain: chain(cr.parent, h.at) });
    const k = `${h.category}\t${h.at}`;
    if (!callCarriers.has(k)) callCarriers.set(k, { routes: new Set(), authOnly: new Set(), members: new Set() });
    callCarriers.get(k).routes.add(r);
    if (viaAuthOnly) callCarriers.get(k).authOnly.add(r);
    for (const m of h.members) callCarriers.get(k).members.add(`${h.name}.${m}`);
  }
  const nextUrlFiles = [...cr.liveFiles].filter((f) => parse(f).uses.has("req.nextUrl"));
  const helpers = Object.entries(HELPERS).filter(([, k]) => cr.parent.has(k)).map(([n]) => n);

  // ---- classification (rules, in order; see the report for the reasoning)
  const shimsShared = new Set();
  const shimsLocal = new Set();
  const shimsAuth = new Set();
  const localSites = [];
  for (const [c, e] of Object.entries(call)) {
    if (c === "react:cache") continue; // passthrough outside a React render, no shim needed
    for (const s of e.sites) {
      const label = SHIM[c] ?? c;
      if (s.viaAuthOnly) {
        if (authFlow) shimsAuth.add(label);
      } else if (s.shared) shimsShared.add(label);
      else {
        shimsLocal.add(label);
        localSites.push(`${label} @ ${s.at.replace(WEB + "/", "")}`);
      }
    }
  }
  if (authFlow) shimsAuth.add("better-auth nextCookies plugin"); // external, see method notes
  let cls;
  if (shimsLocal.has("revalidatePath()")) cls = "rewrite";
  else if (shimsLocal.size || shimsAuth.size) cls = shimsShared.size ? "shim: shared + route-local" : "shim: route-local";
  else if (shimsShared.size) cls = "shim: shared only";
  else cls = "unchanged";

  out.routes.push({
    route: r,
    tree: tree(r),
    methods: [...rinfo.exports.keys()].filter((n) => METHODS.has(n)),
    handlerFiles: [...handlerFiles],
    segmentConfig: [...new Set([...handlerFiles].flatMap((f) => [...parse(f).uses].filter((u) => u.startsWith("segment-config"))))],
    nextUrlFiles,
    typeOnlyNext: [...new Set(cr.typeHits.filter((h) => handlerFiles.has(fileOf(h.at))).map((h) => `${h.spec}:${h.name}`))],
    helpers,
    helpersDirect: Object.entries(HELPERS).filter(([, k]) => [...handlerFiles].some((f) => [...parse(f).imports.values()].some((i) => !i.typeOnly && i.to === fileOf(k) && i.name === k.slice(k.lastIndexOf("#") + 1)))).map(([n]) => n),
    authMembers,
    authFlow,
    load,
    call,
    class: cls,
    shimsShared: [...shimsShared].sort(),
    shimsLocal: [...shimsLocal].sort(),
    shimsAuth: [...shimsAuth].sort(),
    localSites: [...new Set(localSites)],
    loadModules: lr.parent.size,
    liveModules: cr.liveFiles.size,
  });
}
out.loadCarriers = [...loadCarriers].map(([k, s]) => ({ spec: k.split("\t")[0], file: k.split("\t")[1], routes: s.size })).sort((a, b) => b.routes - a.routes);
out.callCarriers = [...callCarriers].map(([k, v]) => ({ category: k.split("\t")[0], at: k.split("\t")[1], routes: v.routes.size, viaAuthOnly: v.authOnly.size, members: [...v.members], routeList: [...v.routes] })).sort((a, b) => b.routes - a.routes);
out.liveFileRoutes = Object.fromEntries([...liveFileRoutes].sort((a, b) => b[1] - a[1]));
out.loadFileRoutes = Object.fromEntries([...loadFileRoutes].sort((a, b) => b[1] - a[1]));
out.nextishExternals = [...nextishExternals].map(([spec, v]) => ({ spec, routes: v.routes.size, files: [...v.files] }));
out.unresolved = [...unresolved].sort();
out.totals = { routes: routes.length, modulesParsed: fileCache.size, useClientStops: Object.keys(out.clientStops).length };

// ---------------------------------------------------------------- summary
const LOAD = ["next/server", "next/headers", "next/cache", "next/navigation", "react", "server-only"];
const CALL = ["next/server:NextRequest|NextResponse", "next/server:after", "next/headers:headers", "next/headers:cookies", "next/cache", "next/navigation", "react:cache"];
const trees = ["api/internal", "api/v3", "api/v2", "api/v1", "api/auth", "api/mcp", "storage", "gateway-auth", "health", "other"];
const lines = [];
const p = (s = "") => lines.push(s);
p(`routes=${routes.length} modules parsed=${fileCache.size} unresolved internal specifiers=${out.unresolved.length} use-client stops=${out.totals.useClientStops}`);
const table = (title, cols, cell) => {
  p(`\n${title}\n`);
  p(`| tree | files | ${cols.join(" | ")} |`);
  p(`|---|---|${cols.map(() => "---").join("|")}|`);
  for (const t of [...trees, "ALL"]) {
    const rs = out.routes.filter((r) => t === "ALL" || r.tree === t);
    p(`| ${t} | ${rs.length} | ${cols.map((c) => cell(rs, c)).join(" | ")} |`);
  }
};
const dt = (pick) => (rs, c) => `${rs.filter((r) => pick(r)[c]?.direct).length} / ${rs.filter((r) => pick(r)[c] && !pick(r)[c].direct).length}`;
table("LOAD graph: module is evaluated (direct / transitive only)", LOAD, dt((r) => r.load));
table("CALL graph: binding referenced from a reachable declaration (direct / transitive only)", CALL, dt((r) => r.call));
table(
  "CALL graph, excluding sites reachable only through the Better Auth instance (direct / transitive only)",
  CALL,
  (rs, c) => {
    const live = (r) => r.call[c]?.sites.some((s) => !s.viaAuthOnly || r.authFlow);
    return `${rs.filter((r) => live(r) && r.call[c].direct).length} / ${rs.filter((r) => live(r) && !r.call[c].direct).length}`;
  }
);
const CLASSES = ["unchanged", "shim: shared only", "shim: shared + route-local", "shim: route-local", "rewrite"];
table("Classification", CLASSES, (rs, c) => rs.filter((r) => r.class === c).length);
p(`\nother call categories: ${[...new Set(out.routes.flatMap((r) => Object.keys(r.call)).filter((c) => !CALL.includes(c)))].sort().join(", ") || "none"}`);
p(`external packages with "next" in the name on the load graph: ${out.nextishExternals.map((e) => `${e.spec} (${e.routes} routes)`).join(", ") || "none"}`);
console.log(lines.join("\n"));
p(`routes whose live call graph reads req.nextUrl: ${out.routes.filter((r) => r.nextUrlFiles.length).length}`);
if (arg("--json")) fs.writeFileSync(arg("--json"), JSON.stringify(out, null, 1));
if (arg("--md")) {
  const md = [];
  const short = (x) => x.replace(WEB + "/app/", "").replace(WEB + "/", "");
  const code = (x) => "`" + x + "`";
  md.push("| route file (under `apps/web/app/`) | methods | class | shared shims | route-local ties | via auth flow | wrapper / helpers imported by the handler |", "|---|---|---|---|---|---|---|");
  for (const t of trees) {
    for (const r of out.routes.filter((x) => x.tree === t)) {
      md.push(`| ${code(short(r.route))} | ${r.methods.join(" ")} | ${r.class} | ${r.shimsShared.join(", ")} | ${r.localSites.map((x) => x.replace(/ @ .*#/, " @ ")).filter((x, i, a) => a.indexOf(x) === i).join("; ")} | ${r.shimsAuth.join(", ")} | ${r.helpersDirect.join(", ")} |`);
    }
  }
  fs.writeFileSync(arg("--md"), md.join("\n") + "\n");
}
