#!/usr/bin/env node
// ENG-8676: which database reads made by server-rendered pages already have an HTTP endpoint.
//
// Static analysis only (TypeScript parser, no type checker, no build). Usage, from the repo root:
//   node docs/research/ENG-8676-page-reads-api-coverage.mjs [--ts <path to node_modules/typescript>] [--summary | --appendix] [--json out.json]
//
// What it does
//   1. Parses every non-test .ts/.tsx file under apps/web and builds a symbol graph: one node per top-level
//      declaration, one edge per value reference to another top-level declaration (same file, or through
//      import bindings and re-exports). Type-only imports and type positions are ignored.
//   2. Marks the declarations that reach the database: a transitive reference to `prisma` from
//      `@formbricks/database`.
//   3. Page side: starts at every export of each page/layout/template/default/error/loading/not-found file
//      under apps/web/app, walks the graph through .tsx files without entering a "use client" file, and
//      records every edge from a .tsx declaration to a database-reaching declaration in a .ts file. Those
//      targets are the "page functions".
//   4. Route side: for every HTTP method export of every route.ts, the set of declarations it reaches (the
//      Better Auth instance is not walked through: every wrapped route reaches it). A page function inside
//      that set is a candidate "same function" match.
//   5. Joins ENG-8676-page-reads-api-coverage.annotations.json (beside this file), keyed "<file>#<name>". It
//      holds what reading the handlers concluded for each function: reads, class, endpoint, match, verdict
//      (covered | add field | new endpoint | cross-cutting | not needed), inferred, group. The script
//      reports functions without an annotation and annotations without a function.
//
// Output: totals (default), --summary (totals by class, verdict and match), --appendix (the per-function
// markdown table of the report), --json <file> (everything, with call sites and reaching routes).
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const WEB = path.join(REPO, "apps/web");
const arg = (n) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : null);
const require = createRequire(import.meta.url);
let ts;
try {
  ts = require(arg("--ts") ?? path.join(REPO, "node_modules/typescript"));
} catch {
  console.error("typescript not found: pass --ts <path to node_modules/typescript>");
  process.exit(1);
}

const rel = (f) => path.relative(WEB, f);
const EXT = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];
const resolveCache = new Map();
function resolveSpec(from, spec) {
  let base;
  if (spec.startsWith("@/")) base = path.join(WEB, spec.slice(2));
  else if (spec.startsWith(".")) base = path.resolve(path.dirname(from), spec);
  else return null;
  if (resolveCache.has(base)) return resolveCache.get(base);
  let hit = null;
  for (const e of EXT) {
    const p = base + e;
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      hit = p;
      break;
    }
  }
  resolveCache.set(base, hit);
  return hit;
}

// ---------------------------------------------------------------- parse
const files = new Map();
const unresolved = new Set();
const DECL_NAME_PARENTS = new Set([
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.JsxAttribute,
  ts.SyntaxKind.EnumMember,
  ts.SyntaxKind.LabeledStatement,
]);
function parse(file) {
  if (files.has(file)) return files.get(file);
  const src = fs.readFileSync(file, "utf8");
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  );
  const first = sf.statements[0];
  const directive =
    first && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression)
      ? first.expression.text
      : null;
  const info = {
    file,
    useClient: directive === "use client",
    useServer: directive === "use server",
    imports: new Map(),
    decls: new Map(),
    exports: new Map(),
    stars: [],
    dyn: [],
  };
  files.set(file, info);
  const addDecl = (names, node) => {
    const d = { id: names[0], node, refs: null };
    for (const n of names) info.decls.set(n, d);
    return d;
  };
  const bindingNames = (name, out = []) => {
    if (ts.isIdentifier(name)) out.push(name.text);
    else for (const el of name.elements) if (!ts.isOmittedExpression(el)) bindingNames(el.name, out);
    return out;
  };
  const isExported = (s) => s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const isDefault = (s) => s.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword);
  for (const s of sf.statements) {
    if (ts.isImportDeclaration(s)) {
      const spec = s.moduleSpecifier.text;
      const c = s.importClause;
      if (!c) continue;
      const to = resolveSpec(file, spec);
      if (!to && (spec.startsWith("@/") || spec.startsWith("."))) unresolved.add(`${rel(file)} -> ${spec}`);
      const typeOnly = !!c.isTypeOnly;
      if (c.name) info.imports.set(c.name.text, { to, spec, name: "default", typeOnly });
      if (c.namedBindings && ts.isNamedImports(c.namedBindings))
        for (const e of c.namedBindings.elements)
          info.imports.set(e.name.text, {
            to,
            spec,
            name: (e.propertyName ?? e.name).text,
            typeOnly: typeOnly || e.isTypeOnly,
          });
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings))
        info.imports.set(c.namedBindings.name.text, { to, spec, name: "*", typeOnly });
    } else if (ts.isExportDeclaration(s)) {
      if (s.isTypeOnly) continue;
      if (s.moduleSpecifier) {
        const spec = s.moduleSpecifier.text;
        const to = resolveSpec(file, spec);
        if (!s.exportClause) info.stars.push({ to, spec });
        else if (ts.isNamedExports(s.exportClause))
          for (const e of s.exportClause.elements)
            if (!e.isTypeOnly)
              info.exports.set(e.name.text, { to, spec, name: (e.propertyName ?? e.name).text });
      } else if (s.exportClause && ts.isNamedExports(s.exportClause)) {
        for (const e of s.exportClause.elements)
          if (!e.isTypeOnly) info.exports.set(e.name.text, { local: (e.propertyName ?? e.name).text });
      }
    } else if (ts.isExportAssignment(s)) {
      if (ts.isIdentifier(s.expression)) info.exports.set("default", { local: s.expression.text });
      else {
        addDecl(["default"], s.expression);
        info.exports.set("default", { local: "default" });
      }
    } else if (ts.isFunctionDeclaration(s) || ts.isClassDeclaration(s) || ts.isEnumDeclaration(s)) {
      const names = [];
      if (s.name) names.push(s.name.text);
      if (isExported(s) && isDefault(s)) names.push("default");
      if (!names.length) continue;
      addDecl(names, s);
      if (isExported(s))
        for (const n of names) if (!(isDefault(s) && n !== "default")) info.exports.set(n, { local: n });
    } else if (ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        const names = bindingNames(d.name);
        if (!names.length) continue;
        addDecl(names, d);
        if (isExported(s)) for (const n of names) info.exports.set(n, { local: n });
      }
    }
  }
  return info;
}

// value references of one declaration: [{ local, prop, calls }]
function refsOf(info, decl) {
  if (decl.refs) return decl.refs;
  const out = new Map();
  const add = (local, prop, isCall) => {
    const k = prop ? `${local}.${prop}` : local;
    const e = out.get(k) ?? { local, prop, calls: 0, uses: 0 };
    e.uses++;
    if (isCall) e.calls++;
    out.set(k, e);
  };
  const visit = (node) => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const to = resolveSpec(info.file, node.arguments[0].text);
      if (to) add(`import:${to}`, null, false);
    }
    if (ts.isIdentifier(node)) {
      const p = node.parent;
      const name = node.text;
      if (!info.imports.has(name) && !info.decls.has(name)) return;
      if (ts.isPropertyAccessExpression(p) && p.name === node) return;
      if (ts.isQualifiedName(p)) return;
      if (DECL_NAME_PARENTS.has(p.kind) && p.name === node) return;
      if (ts.isBindingElement(p) && p.propertyName === node) return;
      if (info.decls.get(name) === decl && info.decls.get(name).node === p) return;
      const imp = info.imports.get(name);
      // call detection: f(...), f.x(...), <F />, await f
      let top = p;
      let prop = null;
      if (ts.isPropertyAccessExpression(p) && p.expression === node) {
        prop = p.name.text;
        top = p.parent;
      }
      const callee = prop ? p : node;
      const isCall =
        (ts.isCallExpression(top) && top.expression === callee) ||
        (ts.isNewExpression(top) && top.expression === callee);
      add(name, imp && !info.decls.has(name) && imp.name === "*" ? prop : null, isCall);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(decl.node);
  decl.refs = [...out.values()];
  return decl.refs;
}

const key = (file, id) => `${file}#${id}`;
const fileOf = (k) => k.slice(0, k.lastIndexOf("#"));
const nameOf = (k) => k.slice(k.lastIndexOf("#") + 1);

// exported name -> node keys ("ext:<spec>#<name>" for packages)
function resolveExport(file, name, seen = new Set()) {
  const sk = `${file}\t${name}`;
  if (seen.has(sk)) return [];
  seen.add(sk);
  const info = parse(file);
  const e = info.exports.get(name);
  if (e) {
    if (e.local !== undefined) return resolveLocal(info, e.local, null, seen);
    if (!e.to) return [`ext:${e.spec}#${e.name}`];
    return e.name === "*" ? allExports(e.to, seen) : resolveExport(e.to, e.name, seen);
  }
  const out = [];
  for (const s of info.stars) if (s.to && name !== "default") out.push(...resolveExport(s.to, name, seen));
  return out;
}
function allExports(file, seen = new Set()) {
  const info = parse(file);
  const out = [];
  for (const n of info.exports.keys()) out.push(...resolveExport(file, n, new Set(seen)));
  for (const s of info.stars)
    if (s.to && !seen.has(`*${s.to}`)) {
      seen.add(`*${s.to}`);
      out.push(...allExports(s.to, seen));
    }
  return out;
}
function resolveLocal(info, local, prop, seen = new Set()) {
  if (local.startsWith("import:")) return allExports(local.slice(7));
  const d = info.decls.get(local);
  if (d) return [key(info.file, d.id)];
  const imp = info.imports.get(local);
  if (!imp || imp.typeOnly) return [];
  if (!imp.to) return [`ext:${imp.spec}#${imp.name === "*" ? (prop ?? "*") : imp.name}`];
  if (imp.name === "*") return prop ? resolveExport(imp.to, prop, seen) : allExports(imp.to);
  return resolveExport(imp.to, imp.name, seen);
}

const edgeCache = new Map();
// edges of a node: [{ to, calls, uses }]
function edges(k) {
  if (edgeCache.has(k)) return edgeCache.get(k);
  const info = parse(fileOf(k));
  const decl = info.decls.get(nameOf(k));
  const out = [];
  edgeCache.set(k, out);
  if (!decl) return out;
  for (const r of refsOf(info, decl))
    for (const to of new Set(resolveLocal(info, r.local, r.prop)))
      if (to !== k) out.push({ to, calls: r.calls, uses: r.uses });
  return out;
}

// ---------------------------------------------------------------- whole-program graph
// Skipped anywhere: dependencies, build output, mocks. Skipped at the top of apps/web only: test and tooling folders
// (a nested folder may share the name: lib/integration is product code).
const SKIP_ANYWHERE = new Set(["node_modules", ".next", ".turbo", "__mocks__"]);
const SKIP_TOP = new Set(["playwright", "integration", "coverage", "dist", "public", "scripts"]);
const all = [];
(function walk(d, top) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP_ANYWHERE.has(e.name) && !(top && SKIP_TOP.has(e.name))) walk(path.join(d, e.name), false);
    } else if (/\.tsx?$/.test(e.name) && !/\.(test|spec|d)\.tsx?$/.test(e.name))
      all.push(path.join(d, e.name));
  }
})(WEB, true);
for (const f of all) parse(f);

// markers: which external bindings count as which store
const STORE = (ext) => {
  const [spec, name] = [ext.slice(4, ext.lastIndexOf("#")), ext.slice(ext.lastIndexOf("#") + 1)];
  if (spec === "@formbricks/database" && name === "prisma") return "db";
  if (spec === "@formbricks/cache") return "cache";
  if (spec.startsWith("@authzed/")) return "spicedb";
  if (spec === "@formbricks/hub" || spec.startsWith("@formbricks/hub/")) return "hub";
  if (spec === "stripe") return "stripe";
  return null;
};
const reverse = new Map();
const direct = new Map(); // node -> Set(store)
const nodes = [];
// A file outside the walk (imported from a skipped folder) is parsed on demand, so loop until no new file appears.
for (const seenFiles = new Set(); seenFiles.size < files.size; )
  for (const info of [...files.values()]) {
    if (seenFiles.has(info.file)) continue;
    seenFiles.add(info.file);
    for (const d of new Set(info.decls.values())) {
      nodes.push(key(info.file, d.id));
      edges(key(info.file, d.id));
    }
  }
for (const k of nodes)
  for (const e of edges(k)) {
    if (e.to.startsWith("ext:")) {
      const s = STORE(e.to);
      if (s) (direct.get(k) ?? direct.set(k, new Set()).get(k)).add(s);
    } else (reverse.get(e.to) ?? reverse.set(e.to, new Set()).get(e.to)).add(k);
  }
const reachStore = new Map(); // store -> Set(node)
for (const store of ["db", "cache", "spicedb", "hub", "stripe"]) {
  const set = new Set();
  const q = nodes.filter((k) => direct.get(k)?.has(store));
  for (const k of q) set.add(k);
  while (q.length) for (const p of reverse.get(q.pop()) ?? []) if (!set.has(p)) (set.add(p), q.push(p));
  reachStore.set(store, set);
}
const DB = reachStore.get("db");

// ---------------------------------------------------------------- page side
const ENTRY = /^(page|layout|template|default|not-found|error|global-error|loading)\.tsx$/;
const entries = [];
const routes = [];
(function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (ENTRY.test(e.name)) entries.push(p);
    else if (/^route\.tsx?$/.test(e.name)) routes.push(p);
  }
})(path.join(WEB, "app"));
entries.sort();
routes.sort();

const urlOf = (f) =>
  "/" +
  rel(f)
    .split("/")
    .slice(1, -1)
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => s.replace(/^\[\.\.\.(.+)\]$/, "{...$1}").replace(/^\[(.+)\]$/, "{$1}"))
    .join("/");
// page area: the URL with ids removed, cut to a readable depth
const areaOf = (f) => {
  const segs = urlOf(f)
    .split("/")
    .filter((s) => s && !s.startsWith("{"));
  if (!segs.length) return "(root)";
  if (segs[0] === "workspaces") return segs.slice(0, 3).join("/");
  if (segs[0] === "organizations") return segs.slice(0, 3).join("/");
  return segs.slice(0, 2).join("/");
};

const pageFns = new Map(); // node -> { sites: Map("file#decl" -> {calls, uses}), entries:Set, areas:Map }
const serverTsx = new Set();
const serverTsxDbDirect = new Set();
const clientStops = new Set();
const entryInfo = [];
for (const entry of entries) {
  const info = parse(entry);
  const reached = new Set();
  const q = [];
  const push = (k) => {
    if (k.startsWith("ext:") || reached.has(k)) return;
    reached.add(k);
    q.push(k);
  };
  if (info.useClient) {
    entryInfo.push({ entry: rel(entry), client: true, fns: [] });
    continue;
  }
  for (const n of info.exports.keys()) for (const k of resolveExport(entry, n)) push(k);
  const fns = new Set();
  while (q.length) {
    const k = q.pop();
    const f = fileOf(k);
    if (parse(f).useClient) {
      clientStops.add(f);
      continue;
    }
    if (!f.endsWith(".tsx")) continue; // a .ts declaration is a leaf: it is either a page function or not database-reaching
    serverTsx.add(f);
    if (direct.get(k)?.has("db")) serverTsxDbDirect.add(k);
    for (const e of edges(k)) {
      if (e.to.startsWith("ext:")) continue;
      const tf = fileOf(e.to);
      if (!tf.endsWith(".tsx") && !parse(tf).useClient && DB.has(e.to)) {
        const pf =
          pageFns.get(e.to) ??
          pageFns.set(e.to, { sites: new Map(), entries: new Set(), areas: new Map() }).get(e.to);
        pf.sites.set(k, { calls: e.calls, uses: e.uses });
        pf.entries.add(entry);
        fns.add(e.to);
      }
      push(e.to);
    }
  }
  for (const fn of fns) {
    const a = pageFns.get(fn).areas;
    a.set(areaOf(entry), (a.get(areaOf(entry)) ?? 0) + 1);
  }
  entryInfo.push({
    entry: rel(entry),
    url: urlOf(entry),
    area: areaOf(entry),
    fns: [...fns].map((k) => rel(k)).sort(),
  });
}

// ---------------------------------------------------------------- route side
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
const treeOf = (f) => {
  const r = rel(f);
  const m = r.match(/^app\/api\/(internal|v3|v2|v1|auth|mcp)\//);
  return m ? m[1] : "other";
};
// The Better Auth instance: its config object references sign-in/sign-up hooks and e-mail callbacks. A route that only
// reads the session does not run them, so route-side reachability does not pass through this node.
const AUTH_INSTANCE = path.join(WEB, "modules/auth/lib/auth.ts#auth");
const routeReach = []; // { url, method, tree, depth: Map(node -> depth) }
for (const r of routes) {
  const info = parse(r);
  const names = new Set([...info.exports.keys()]);
  for (const s of info.stars) if (s.to) for (const n of parse(s.to).exports.keys()) names.add(n);
  for (const m of names) {
    if (!METHODS.has(m)) continue;
    const depth = new Map();
    let frontier = resolveExport(r, m).filter((k) => !k.startsWith("ext:"));
    for (const k of frontier) depth.set(k, 0);
    let d = 0;
    while (frontier.length) {
      d++;
      const next = [];
      for (const k of frontier) {
        if (parse(fileOf(k)).useClient || k === AUTH_INSTANCE) continue;
        for (const e of edges(k))
          if (!e.to.startsWith("ext:") && !depth.has(e.to)) (depth.set(e.to, d), next.push(e.to));
      }
      frontier = next;
    }
    routeReach.push({ file: rel(r), url: urlOf(r), method: m, tree: treeOf(r), depth });
  }
}
// what the shared wrappers reach on their own: a page function in here is reached by every wrapped route
const WRAPPERS = ["app/api/v3/lib/api-wrapper.ts#withV3ApiWrapper"];
const wrapperReach = new Set();
{
  const q = WRAPPERS.map((w) => path.join(WEB, w)).filter((k) => parse(fileOf(k)).decls.has(nameOf(k)));
  for (const k of q) wrapperReach.add(k);
  while (q.length) {
    const k = q.pop();
    if (k === AUTH_INSTANCE) continue;
    for (const e of edges(k))
      if (!e.to.startsWith("ext:") && !wrapperReach.has(e.to)) (wrapperReach.add(e.to), q.push(e.to));
  }
}

// ---------------------------------------------------------------- output
const annPath = path.join(HERE, "ENG-8676-page-reads-api-coverage.annotations.json");
const ANN = fs.existsSync(annPath) ? JSON.parse(fs.readFileSync(annPath, "utf8")) : {};
const out = [];
for (const [k, pf] of pageFns) {
  const id = `${rel(fileOf(k))}#${nameOf(k)}`;
  const sites = [...pf.sites].map(([s, v]) => ({
    at: `${rel(fileOf(s))}#${nameOf(s)}`,
    calls: v.calls,
    uses: v.uses,
  }));
  const hits = routeReach
    .filter((r) => r.depth.has(k))
    .map((r) => ({ method: r.method, url: r.url, tree: r.tree, depth: r.depth.get(k) }));
  const stores = ["db", "cache", "spicedb", "hub", "stripe"].filter((s) => reachStore.get(s).has(k));
  out.push({
    id,
    file: rel(fileOf(k)),
    name: nameOf(k),
    callSites: sites.reduce((n, s) => n + (s.calls || 0), 0),
    refSites: sites.reduce((n, s) => n + (s.calls ? 0 : 1), 0),
    callerDecls: sites.length,
    pages: pf.entries.size,
    areas: Object.fromEntries([...pf.areas].sort((a, b) => b[1] - a[1])),
    dbDirect: !!direct.get(k)?.has("db"),
    stores,
    viaWrapper: wrapperReach.has(k),
    routes: hits.sort((a, b) => a.depth - b.depth),
    sites,
    ann: ANN[id] ?? null,
  });
}
out.sort((a, b) => b.callSites + b.refSites - (a.callSites + a.refSites) || a.id.localeCompare(b.id));

const totals = {
  entryFiles: entries.length,
  entryFilesClient: entryInfo.filter((e) => e.client).length,
  entryFilesWithDbRead: entryInfo.filter((e) => e.fns?.length).length,
  serverTsxFiles: serverTsx.size,
  clientBoundaryFiles: clientStops.size,
  pageFunctions: out.length,
  callSites: out.reduce((n, f) => n + f.callSites, 0),
  nonCallReferences: out.reduce((n, f) => n + f.refSites, 0),
  serverTsxDeclsUsingPrismaDirectly: [...serverTsxDbDirect].map((k) => `${rel(fileOf(k))}#${nameOf(k)}`),
  routeFiles: routes.length,
  routeMethods: routeReach.length,
  routeMethodsByTree: routeReach.reduce((o, r) => ((o[r.tree] = (o[r.tree] ?? 0) + 1), o), {}),
  modulesParsed: files.size,
  unresolvedInternalSpecifiers: [...unresolved],
  unannotated: out.filter((f) => !f.ann).map((f) => f.id),
  staleAnnotations: Object.keys(ANN).filter((id) => !out.some((f) => f.id === id)),
};
if (arg("--json"))
  fs.writeFileSync(
    arg("--json"),
    JSON.stringify(
      {
        totals,
        functions: out,
        entries: entryInfo,
        routes: routeReach.map((r) => ({ file: r.file, url: r.url, method: r.method, tree: r.tree })),
      },
      null,
      1
    )
  );

if (process.argv.includes("--appendix")) {
  const esc = (s) => String(s).replace(/\|/g, "\\|");
  const lines = [
    "| # | Function | Reads | Calls | Pages | Areas | Class | Endpoint today | Match | Result |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  out.forEach((f, i) => {
    const a = f.ann ?? {};
    const areas =
      Object.entries(f.areas)
        .slice(0, 3)
        .map(([n, c]) => `${n} (${c})`)
        .join(", ") + (Object.keys(f.areas).length > 3 ? `, +${Object.keys(f.areas).length - 3}` : "");
    lines.push(
      `| ${i + 1} | \`${f.name}\`<br>\`${f.file}\` | ${esc(a.reads ?? "")} | ${f.callSites}${f.refSites ? `+${f.refSites}r` : ""} | ${f.pages} | ${esc(areas)} | ${esc(a.class ?? "")} | ${esc(a.endpoint ?? "")} | ${esc(a.match ?? "")}${a.inferred ? " (inferred)" : ""} | ${esc(a.verdict ?? "")} |`
    );
  });
  console.log(lines.join("\n"));
} else if (process.argv.includes("--summary")) {
  const by = (pick) => {
    const m = new Map();
    for (const f of out) {
      const k = pick(f);
      const e = m.get(k) ?? { fns: 0, calls: 0 };
      e.fns++;
      e.calls += f.callSites + f.refSites;
      m.set(k, e);
    }
    return Object.fromEntries([...m].sort((a, b) => b[1].fns - a[1].fns));
  };
  const cross = {};
  for (const f of out) {
    const c = f.ann?.class ?? "?";
    const v = f.ann?.verdict ?? "?";
    ((cross[c] ??= {})[v] ??= { fns: 0, calls: 0 }).fns++;
    cross[c][v].calls += f.callSites + f.refSites;
  }
  console.log(
    JSON.stringify(
      {
        totals,
        byClass: by((f) => f.ann?.class ?? "?"),
        byVerdict: by((f) => f.ann?.verdict ?? "?"),
        byMatch: by((f) => f.ann?.match ?? "?"),
        cross,
      },
      null,
      1
    )
  );
} else console.log(JSON.stringify({ ...totals, unannotated: totals.unannotated.length }, null, 1));
