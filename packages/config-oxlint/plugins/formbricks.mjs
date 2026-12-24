/*
 * Formbricks' own oxlint JS plugin. oxlint has no `no-restricted-syntax`, so the repo's selector-based
 * guardrails (direct `process.env` reads in apps/web, markup-parsing APIs in code that runs on customer
 * pages) run through `formbricks/restricted-syntax`, which takes the same `{ selector, message }` options
 * ESLint's rule did. oxlint JS plugins support ESLint selector syntax, so the selectors carry over as-is.
 *
 * A line that has to use a restricted API disables the rule with the reason it is safe:
 *   // oxlint-disable-next-line formbricks/restricted-syntax -- <reason>
 *
 * `formbricks/no-inline-lint-config` reports ESLint's inline configuration comments, which oxlint
 * ignores without a warning: a rule configured that way silently does nothing.
 *
 * `formbricks/prefer-read-only-props` replaces eslint-plugin-react's rule of the same name, whose
 * component detection cost about half of apps/web's lint run (ENG-7401).
 *
 * `formbricks/loggable-error` reports a caught error handed to a logger raw (ENG-7688).
 *
 * `formbricks/no-loose-schema` (ENG-7127), `formbricks/no-request-regexp` (ENG-7109) and
 * `formbricks/no-tsx-unit-test` enforce CODING_STANDARDS.md's Security and Testing rules (ENG-7450); each
 * is documented above its own code.
 *
 * `formbricks/shared-ui-control` reports a raw HTML control where a shared component exists. The config
 * names the elements and the component that replaces each.
 *
 * `formbricks/ui-rules` checks the lines of docs/agents/ui-components.md "Rules" that one file can show.
 */

const restrictedSyntax = {
  meta: {
    type: "problem",
    docs: { description: "Disallow syntax matched by the configured ESLint selectors." },
    schema: {
      type: "array",
      items: {
        type: "object",
        properties: { selector: { type: "string" }, message: { type: "string" } },
        required: ["selector"],
        additionalProperties: false,
      },
      uniqueItems: true,
    },
  },
  create(context) {
    const visitors = {};
    for (const { selector, message } of context.options) {
      const report = (node) =>
        context.report({ node, message: message ?? `Using '${selector}' is not allowed.` });
      const previous = visitors[selector];
      visitors[selector] = previous
        ? (node) => {
            previous(node);
            report(node);
          }
        : report;
    }
    return visitors;
  },
};

// `/* eslint <rule>: … */`, `/* eslint-env */`, `/* global(s) */` and `/* exported */`, as ESLint reads
// them. Disable and enable directives (`eslint-disable…`, `eslint-enable…`), which oxlint honours, do
// not match.
const INLINE_CONFIG = /^\s*(eslint(?:-env)?|globals?|exported)(?:\s|$)/;

const noInlineLintConfig = {
  meta: {
    type: "problem",
    docs: { description: "Disallow ESLint inline configuration comments, which oxlint ignores." },
    schema: [],
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          const match = comment.type === "Block" ? INLINE_CONFIG.exec(comment.value) : null;
          if (!match) continue;
          context.report({
            loc: comment.loc,
            message: `oxlint ignores \`/* ${match[1]} */\` comments, so this configures nothing. Set the rule, environment or global in the workspace's oxlint.config.ts, in an override scoped to this file if needed.`,
          });
        }
      },
    };
  },
};

/*
 * `prefer-read-only-props`: every prop a component declares is read-only. It resolves props as
 * eslint-plugin-react 7.37 did, without its component detection:
 * - A component is a function that returns JSX or `null`, optionally through `memo`/`forwardRef`:
 *   named in PascalCase (declared, a named function expression, a variable or an object key), or
 *   the anonymous default export. A class extending `Component`/`PureComponent` is one too.
 * - Its props type is a wrapper's type argument (`forwardRef<Ref, Props>`'s second), else the first
 *   parameter's annotation (default value or not), else the `FC<Props>`-style annotation of its
 *   variable; for a class, its first type argument and the annotation of its `props` field.
 * - That type resolves through type literals, intersections, the React generics (`FC`,
 *   `PropsWithChildren`, …) and the interfaces and type aliases declared in the same file. A type
 *   imported from elsewhere, or wrapped in `Readonly<>`, is not looked into, so `Readonly<Props>`
 *   passes.
 * - Unlike eslint-plugin-react, it does not follow a returned variable (`const el = <div />;
 *   return el;`) to see that the function returns JSX.
 * Each property signature found without `readonly` is reported. There is no autofix:
 * CODING_STANDARDS.md asks for the `Readonly<Props>` wrapper, not `readonly` members.
 */
const PROPS_TYPE_ARGUMENT = {
  ComponentProps: 0,
  ComponentPropsWithRef: 0,
  ComponentPropsWithoutRef: 0,
  ForwardRefRenderFunction: 1,
  VoidFunctionComponent: 0,
  VFC: 0,
  PropsWithChildren: 0,
  SFC: 0,
  StatelessComponent: 0,
  FunctionComponent: 0,
  FC: 0,
};
// The call wrappers a component passes through, and which of their type arguments is the props type.
const WRAPPERS = { memo: 0, forwardRef: 1 };
const COMPONENT_CLASSES = new Set(["Component", "PureComponent"]);
const PASCAL_CASE = /^[A-Z]/;

const typeArgumentsOf = (node) => node.typeArguments?.params ?? [];

const isFunction = (node) =>
  node?.type === "ArrowFunctionExpression" ||
  node?.type === "FunctionExpression" ||
  node?.type === "FunctionDeclaration";

const isJsx = (node) => {
  switch (node?.type) {
    case "JSXElement":
    case "JSXFragment":
      return true;
    case "Literal":
      return node.value === null && node.raw === "null";
    case "ConditionalExpression":
      return isJsx(node.consequent) || isJsx(node.alternate);
    case "LogicalExpression":
      return isJsx(node.left) || isJsx(node.right);
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
      return isJsx(node.expression);
    default:
      return false;
  }
};

// Whether a function returns JSX or `null` from its own body, not from a nested function.
const returnsJsx = (fn) => {
  if (fn.body?.type !== "BlockStatement") return isJsx(fn.body);
  const visit = (node) => {
    if (!node || typeof node.type !== "string") return false;
    if (node.type === "ReturnStatement") return isJsx(node.argument);
    if (isFunction(node) || node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      return false;
    }
    for (const key of Object.keys(node)) {
      if (key === "parent") continue;
      const child = node[key];
      if (Array.isArray(child)) {
        if (child.some(visit)) return true;
      } else if (child && typeof child === "object" && visit(child)) {
        return true;
      }
    }
    return false;
  };
  return visit(fn.body);
};

const preferReadOnlyProps = {
  meta: {
    type: "suggestion",
    docs: { description: "Enforce that component props are read-only." },
    schema: [],
  },
  create(context) {
    // Names that refer to React: namespace/default imports, and `FC`-style generics under their local name.
    const reactNamespaces = new Set();
    const reactGenerics = new Map();
    // Local name → imported name, so `forwardRef as fwd` still reads its second type argument.
    const reactWrappers = new Map();
    const reactClasses = new Set();
    const declarations = new Map();
    const reported = new Set();

    // The React generic (`FC`, `React.PropsWithChildren`, …) a type name refers to, if any.
    const reactGenericOf = (name) => {
      if (name?.type === "Identifier") return reactGenerics.get(name.name);
      if (name?.type === "TSQualifiedName" && reactNamespaces.has(name.left?.name)) {
        return Object.hasOwn(PROPS_TYPE_ARGUMENT, name.right.name) ? name.right.name : undefined;
      }
      return undefined;
    };

    // Collects into `members` the property signatures a props type declares in this file.
    const resolve = (node, members, seen) => {
      switch (node?.type) {
        case "TSTypeAnnotation":
        case "TSParenthesizedType":
          resolve(node.typeAnnotation, members, seen);
          return;
        case "TSTypeLiteral":
          members.push(...node.members);
          return;
        case "TSIntersectionType":
          for (const type of node.types) resolve(type, members, seen);
          return;
        case "TSTypeReference":
        case "TSInterfaceHeritage":
        case "TSClassImplements":
          resolveReference(node, members, seen);
          return;
        default:
      }
    };

    const resolveReference = (node, members, seen) => {
      const name = node.typeName ?? node.expression;
      const generic = reactGenericOf(name);
      if (generic !== undefined) {
        resolve(typeArgumentsOf(node)[PROPS_TYPE_ARGUMENT[generic]], members, seen);
        return;
      }
      if (name?.type !== "Identifier" || seen.has(name.name)) return;
      seen.add(name.name);
      for (const declaration of declarations.get(name.name) ?? []) {
        if (declaration.type === "TSTypeAliasDeclaration") {
          resolve(declaration.typeAnnotation, members, seen);
          continue;
        }
        members.push(...declaration.body.body);
        for (const heritage of declaration.extends ?? []) resolve(heritage, members, seen);
      }
    };

    const check = (propsType) => {
      if (!propsType) return;
      const members = [];
      resolve(propsType, members, new Set());
      for (const member of members) {
        if (member.type !== "TSPropertySignature" || member.readonly || reported.has(member)) continue;
        reported.add(member);
        const name =
          member.key.type === "Identifier" ? member.key.name : String(member.key.value ?? member.key.raw);
        context.report({
          node: member,
          message: `Prop '${name}' should be read-only. Wrap the props type in \`Readonly<>\`.`,
        });
      }
    };

    // `({ a }: Props)`, `(props: Props)`, or either with a default value (`… = {}`).
    const propsOfFunction = (fn) => {
      const param = fn.params[0];
      return (param?.type === "AssignmentPattern" ? param.left : param)?.typeAnnotation;
    };

    const isWrapperCall = (node) => {
      if (node?.type !== "CallExpression") return false;
      const { callee } = node;
      if (callee.type === "Identifier") return reactWrappers.has(callee.name);
      return (
        callee.type === "MemberExpression" &&
        reactNamespaces.has(callee.object.name) &&
        Object.hasOwn(WRAPPERS, callee.property.name)
      );
    };

    // `memo(forwardRef<Ref, Props>((props, ref) => …))`: the innermost function and the props type
    // the wrappers' type arguments give, if any.
    const unwrap = (node) => {
      let propsType;
      let current = node;
      while (isWrapperCall(current)) {
        const { callee } = current;
        const name = callee.type === "Identifier" ? reactWrappers.get(callee.name) : callee.property.name;
        const typeArgument = typeArgumentsOf(current)[WRAPPERS[name]];
        propsType ??= typeArgument;
        current = current.arguments[0];
      }
      return { fn: isFunction(current) ? current : undefined, propsType };
    };

    const components = [];
    // Functions already checked through `addComponent`, whose props type may come from a wrapper.
    const wrapped = new Set();

    // A function component, possibly wrapped: a wrapper's type argument names the props before the
    // parameter's annotation does, then the annotation of the variable it is assigned to.
    const addComponent = (init, annotation) => {
      const { fn, propsType } = unwrap(init);
      if (!fn || !returnsJsx(fn)) return;
      wrapped.add(fn);
      components.push(() => check(propsType ?? propsOfFunction(fn) ?? annotation));
    };

    return {
      ImportDeclaration(node) {
        if (node.source.value !== "react") return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") {
            reactNamespaces.add(specifier.local.name);
            continue;
          }
          const imported = specifier.imported.name ?? specifier.imported.value;
          if (Object.hasOwn(PROPS_TYPE_ARGUMENT, imported)) reactGenerics.set(specifier.local.name, imported);
          if (Object.hasOwn(WRAPPERS, imported)) reactWrappers.set(specifier.local.name, imported);
          if (COMPONENT_CLASSES.has(imported)) reactClasses.add(specifier.local.name);
        }
      },
      "TSInterfaceDeclaration, TSTypeAliasDeclaration"(node) {
        // Only top-level declarations (exported or not), as eslint-plugin-react resolved them.
        const parent = node.parent?.type === "ExportNamedDeclaration" ? node.parent.parent : node.parent;
        if (parent?.type !== "Program") return;
        const list = declarations.get(node.id.name) ?? [];
        list.push(node);
        declarations.set(node.id.name, list);
      },
      "FunctionDeclaration, FunctionExpression"(node) {
        if (node.id && PASCAL_CASE.test(node.id.name) && returnsJsx(node)) {
          // `forwardRef<Ref, Props>(function Hello(…) {…})` is checked against the wrapper's type.
          components.push(() => {
            if (!wrapped.has(node)) check(propsOfFunction(node));
          });
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier" || !PASCAL_CASE.test(node.id.name)) return;
        addComponent(node.init, node.id.typeAnnotation);
      },
      // `export default function ({ a }: Props)`, `export default (props: Props) => …`.
      ExportDefaultDeclaration(node) {
        const { declaration } = node;
        if (declaration.type !== "FunctionDeclaration" || !declaration.id) addComponent(declaration);
      },
      // `{ Heading: ({ a }: Props) => <h1>{a}</h1> }`.
      Property(node) {
        const name = node.key.type === "Identifier" ? node.key.name : node.key.value;
        if (!node.computed && typeof name === "string" && PASCAL_CASE.test(name)) addComponent(node.value);
      },
      "ClassDeclaration, ClassExpression"(node) {
        const superClass = node.superClass;
        const isComponent =
          (superClass?.type === "Identifier" && reactClasses.has(superClass.name)) ||
          (superClass?.type === "MemberExpression" &&
            reactNamespaces.has(superClass.object.name) &&
            COMPONENT_CLASSES.has(superClass.property.name));
        if (!isComponent) return;
        const typeArgument = node.superTypeArguments?.params?.[0];
        // `props: Props` or `declare props: Props` in the class body declares the props too.
        const propsField = node.body.body.find(
          (member) => member.type === "PropertyDefinition" && !member.static && member.key.name === "props"
        );
        components.push(() => {
          check(typeArgument);
          check(propsField?.typeAnnotation);
        });
      },
      // Type declarations may follow the component that uses them, so props resolve at the end.
      "Program:exit"() {
        for (const run of components) run();
      },
    };
  },
};

/*
 * Taint tracking for `no-request-regexp` (ENG-7450). A JS plugin sees one file at a time, so a value is
 * followed only inside the file: through variables, destructuring, object spreads, closures declared
 * after the value, and the parameters of a function the file declares and calls with it
 * (`helper(tainted)`, `.action(fn)`, `rows.map(check)`). Not followed: a source in another file, the
 * return value of the file's own functions (a `replace` callback's return included), `this.method(x)`,
 * an unknown call (`decodeURIComponent(x)` clears the taint), a request argument not named `req` or
 * `request`, request headers or cookies, a route's dynamic `params`, a closure declared before the
 * value it reads, a write to a property (`o.p = x`, `a.push(x)`), a spread argument, a method call
 * (`this.m(x)`, `obj.m(x)`), a `var` that redeclares a `catch` parameter, an assignment inside an
 * expression that reads the same name earlier (`p + (p = x)`), and a same-file call chain longer than
 * the pass cap. A write clears a label only in straight-line code of the scope (function or block) that
 * declares the name; in a branch that scope does not own, a loop or a closure it may not run, so it
 * only adds to the label. Each arm of an `if` or `?:` starts from the labels before it; after it, a
 * name carries either arm's label. A loop body is walked once, so taint a later iteration carries back
 * to an earlier line is missed; a labeled block's early `break` and an optional call `o?.f(…)` count as
 * straight-line. A one-argument `.search(q)` on a search client reads as a sink.
 *
 * A label says what is tainted: `false` (nothing), `true` (the whole value) or an object whose keys
 * label the value's properties (`{ parsedInput: true }` for a server action's first argument).
 */
const EXPRESSION_WRAPPERS = new Set([
  "ChainExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);
const FUNCTION_TYPES = new Set(["ArrowFunctionExpression", "FunctionDeclaration", "FunctionExpression"]);
const BLOCK_SCOPES = new Set(["BlockStatement", "StaticBlock"]);
// Type positions hold no values; skipping them keeps the walk cheap.
const TYPE_KEYS = new Set(["parent", "returnType", "typeAnnotation", "typeArguments", "typeParameters"]);
const KEEPS_LEFT_VALUE = new Set(["+=", "||=", "??=", "&&="]);
// A same-file call can taint a function visited earlier, so the walk repeats until the labels settle.
const MAX_TAINT_PASSES = 8;

const unwrapExpression = (node) => {
  let current = node;
  while (current && EXPRESSION_WRAPPERS.has(current.type)) current = current.expression;
  return current;
};

const keyOf = (node) => {
  if (!node.computed) return node.key?.name ?? node.property?.name ?? node.key?.value;
  const key = node.key ?? node.property;
  if (key?.type === "TemplateLiteral" && key.expressions.length === 0) return key.quasis[0].value.cooked;
  return key?.type === "Literal" ? key.value : undefined;
};

// Merges per key at every depth, so a wider taint from one call site never hides behind a narrower one.
// Labels are never mutated once built and are shared between bindings, so a label graph can hold the
// same object many times. Joins are cached per pair, so a shared node is joined once, not once per path.
const unionCache = new WeakMap();
const union = (a, b) => {
  if (a === true || b === true) return true;
  if (!a) return b;
  if (!b || a === b) return a;
  let cached = unionCache.get(a);
  if (!cached) {
    cached = new WeakMap();
    unionCache.set(a, cached);
  }
  if (!cached.has(b)) cached.set(b, mergeLabels(a, b));
  return cached.get(b);
};
const mergeLabels = (a, b) => {
  const merged = { ...a };
  // A defined own property, so a `__proto__` key stays a key instead of setting the prototype.
  for (const [key, value] of Object.entries(b)) {
    const joined = union(Object.hasOwn(merged, key) ? merged[key] : false, value);
    Object.defineProperty(merged, key, {
      value: joined,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return merged;
};

// What reading one element of a value gives: the whole label for a tainted value, otherwise the join of
// its per-index labels (an element of `[{ pattern: tainted }]`, or `a[i]` with an index lint can't read).
// Named keys (a handler's `{ parsedInput }`) are fields, not elements.
const ARRAY_INDEX = /^(?:0|[1-9]\d*)$/;
const elementLabel = (label, deep) => {
  if (label === true) return deep;
  if (!label) return false;
  let joined = false;
  for (const [key, value] of Object.entries(label)) if (ARRAY_INDEX.test(key)) joined = union(joined, value);
  return joined || false;
};

const memberLabel = (label, key, deep) => {
  if (label === true) return deep;
  if (label && key === undefined) return elementLabel(label, deep);
  if (label && Object.hasOwn(label, key)) return label[key];
  return false;
};

const unionLabels = (a = [], b = []) =>
  Array.from({ length: Math.max(a.length, b.length) }, (_, index) => union(a[index], b[index]) || false);

// Structural equality that visits each pair of shared nodes once (JSON would expand the graph).
const equalLabel = (a, b, seen) => {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return (a || false) === (b || false);
  let pairs = seen.get(a);
  if (pairs?.has(b)) return true;
  if (!pairs) {
    pairs = new WeakSet();
    seen.set(a, pairs);
  }
  pairs.add(b);
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && equalLabel(a[key], b[key], seen))
  );
};
const sameLabels = (a, b) => {
  const seen = new WeakMap();
  return Array.from({ length: Math.max(a.length, b.length) }, (_, index) => index).every((index) =>
    equalLabel(a[index] || false, b[index] || false, seen)
  );
};

// A function scope's `branchDepth` counts the conditional constructs (if, loop, switch, try, `? :`, `&&`)
// the walk is inside; a scope's `depth` is that count where the scope opened.
const newScope = (isFunctionScope, depth = 0) => ({
  vars: new Map(),
  fns: new Map(),
  isFunction: isFunctionScope,
  depth,
  branchDepth: 0,
});

// The names a binding pattern declares: `p`, `{ a, b: [c] }`, `...rest`.
const patternNames = (pattern, names = []) => {
  switch (pattern?.type) {
    case "Identifier":
      names.push(pattern.name);
      break;
    case "ObjectPattern":
      for (const property of pattern.properties) patternNames(property.argument ?? property.value, names);
      break;
    case "ArrayPattern":
      for (const element of pattern.elements) patternNames(element, names);
      break;
    case "AssignmentPattern":
      patternNames(pattern.left, names);
      break;
    case "RestElement":
      patternNames(pattern.argument, names);
      break;
    default:
  }
  return names;
};

// `export function f` / `export const f = …` declare `f` like the unwrapped statement.
const declarationOf = (statement) =>
  statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
    ? statement.declaration
    : statement;

/*
 * Walks `program` and calls `policy.sink(node, labelOf)` on every call and `new` expression, once the
 * labels have settled. `policy` decides what is a source:
 * - `deep`: a property of a tainted value is tainted.
 * - `sourceKeys`: property names whose value is a source wherever they are read (`.searchParams`).
 * - `strings`: a template, a concatenation or a string method carries the taint of its operands.
 * - `callLabel(node, labelOf)`: the label of a call's result, for sources (`req.json()`) and
 *   pass-throughs (`schema.parse(tainted)`).
 * - `paramLabels(fn)`: labels every function's parameters start with.
 * - `callbackLabels(node, labelOf, setParams)`: for a call, the labels of the parameters of a function
 *   among its arguments (a `.map` callback).
 */
function walkTaint(program, policy) {
  // Labels the file's own calls pass to each function it declares, kept across passes.
  const calledWith = new Map();
  let changed = false;
  let reporting = false;

  const pass = () => {
    const scopes = [newScope(true)];
    const presetParams = new Map();

    const scopeOf = (name) => {
      for (let index = scopes.length - 1; index >= 0; index -= 1) {
        if (scopes[index].vars.has(name) || scopes[index].fns.has(name)) return scopes[index];
      }
      return undefined;
    };
    const lookup = (name) => scopeOf(name)?.vars.get(name) ?? false;
    // Every label write goes through here, so an open `if` arm can undo it (see `visitArms`). Each open
    // arm's log keeps only the first write to a name, the one its undo needs, so nested arms cost their
    // writes times their depth.
    const writeLogs = [];
    const setLabel = (scope, name, label) => {
      for (const log of writeLogs) {
        let names = log.get(scope);
        if (!names) {
          names = new Map();
          log.set(scope, names);
        }
        if (!names.has(name)) names.set(name, { had: scope.vars.has(name), previous: scope.vars.get(name) });
      }
      scope.vars.set(name, label);
    };
    const currentFunction = () => scopes.findLast((scope) => scope.isFunction);
    const blockScope = () => newScope(false, currentFunction().branchDepth);
    // A write replaces the label only in straight-line code of the scope that declares the name. In a
    // branch that scope does not own, or from a closure that may never run, it may not happen, so it
    // only adds to the label.
    const assign = (name, label) => {
      const index = scopes.findLastIndex((scope) => scope.vars.has(name) || scope.fns.has(name));
      if (index === -1) return;
      const target = scopes[index];
      const owner = scopes.slice(0, index + 1).findLast((scope) => scope.isFunction);
      const current = currentFunction();
      const replaces = owner === current && current.branchDepth === target.depth;
      setLabel(target, name, replaces ? label : union(target.vars.get(name), label) || false);
    };
    const inBranch = (walk) => {
      const fn = currentFunction();
      fn.branchDepth += 1;
      walk();
      fn.branchDepth -= 1;
    };
    const functionNamed = (expression) => {
      const node = unwrapExpression(expression);
      if (node?.type !== "Identifier") return undefined;
      return scopeOf(node.name)?.fns.get(node.name);
    };
    const passTo = (fn, labels) => {
      const merged = unionLabels(calledWith.get(fn), labels);
      if (sameLabels(merged, calledWith.get(fn) ?? [])) return;
      calledWith.set(fn, merged);
      changed = true;
    };
    // An inline function takes the labels for this pass; a named one through `calledWith`.
    const setParams = (fn, labels) => {
      const node = unwrapExpression(fn);
      if (node?.type === "ArrowFunctionExpression" || node?.type === "FunctionExpression") {
        presetParams.set(node, labels);
        return;
      }
      const named = functionNamed(node);
      if (named) passTo(named, labels);
    };

    const memberExpressionLabel = (node) => {
      const key = keyOf(node);
      // A length is a number, not a pattern.
      if (key === "length") return false;
      if (policy.sourceKeys?.has(key)) return true;
      return memberLabel(labelOf(node.object), key, policy.deep);
    };

    // An array's label is per index, so `[{ pattern: tainted }]` keeps the field's label. After a spread,
    // indices are unknown, so a partly tainted element taints the whole array.
    const arrayLabel = (node) => {
      if (!policy.deep) return false;
      let label = false;
      let afterSpread = false;
      for (const [index, element] of node.elements.entries()) {
        if (!element) continue;
        const value = labelOf(element.argument ?? element);
        if (value === true || (value && (afterSpread || element.type === "SpreadElement"))) return true;
        afterSpread ||= element.type === "SpreadElement";
        if (value) label = union(label, { [index]: value });
      }
      return label;
    };

    const objectLabel = (node) => {
      /** @type {boolean | Record<string, unknown>} */
      let label = false;
      for (const property of node.properties) {
        if (property.type === "SpreadElement") {
          label = union(label, labelOf(property.argument));
          continue;
        }
        const value = labelOf(property.value);
        const key = keyOf(property);
        if (value && key !== undefined && label !== true) label = union(label, { [key]: value });
      }
      return label;
    };

    function labelOf(expression) {
      const node = unwrapExpression(expression);
      switch (node?.type) {
        case "Identifier":
          return lookup(node.name);
        case "MemberExpression":
          return memberExpressionLabel(node);
        case "AwaitExpression":
          return labelOf(node.argument);
        case "AssignmentExpression":
          // `a ||= b`, `a += b`: the result can be, or contain, the left side's old value. `-=` and the
          // other arithmetic operators produce a number.
          return KEEPS_LEFT_VALUE.has(node.operator)
            ? union(labelOf(node.left), labelOf(node.right))
            : labelOf(node.right);
        case "SequenceExpression":
          return labelOf(node.expressions.at(-1));
        case "ConditionalExpression":
          return union(labelOf(node.consequent), labelOf(node.alternate));
        case "LogicalExpression":
          return union(labelOf(node.left), labelOf(node.right));
        case "ObjectExpression":
          return objectLabel(node);
        case "TemplateLiteral":
          return policy.strings && node.expressions.some((part) => labelOf(part) === true);
        case "BinaryExpression":
          return (
            policy.strings &&
            node.operator === "+" &&
            (labelOf(node.left) === true || labelOf(node.right) === true)
          );
        case "ArrayExpression":
          return arrayLabel(node);
        case "CallExpression":
          return policy.callLabel(node, labelOf) || false;
        default:
          return false;
      }
    }

    // `var` belongs to the enclosing function, `let` and `const` to the block.
    const declareIn = (kind) => {
      const scope = kind === "var" ? scopes.findLast((candidate) => candidate.isFunction) : scopes.at(-1);
      return (name, label) => setLabel(scope, name, label);
    };
    // `{ searchParams: sp } = url` binds a source key like `url.searchParams` reads it.
    const propertyLabel = (label, key) =>
      policy.sourceKeys?.has(key) ? true : memberLabel(label, key, policy.deep);
    const bind = (pattern, label, set) => {
      switch (pattern?.type) {
        case "Identifier":
          set(pattern.name, label);
          return;
        case "ObjectPattern":
          for (const property of pattern.properties) {
            if (property.type === "RestElement") bind(property.argument, label, set);
            else bind(property.value, propertyLabel(label, keyOf(property)), set);
          }
          return;
        case "ArrayPattern":
          pattern.elements.forEach((element, index) => {
            if (element?.type === "RestElement")
              bind(element.argument, label === true ? policy.deep : false, set);
            else bind(element, memberLabel(label, index, policy.deep), set);
          });
          return;
        case "AssignmentPattern":
          bind(pattern.left, union(label, labelOf(pattern.right)), set);
          return;
        case "RestElement":
          bind(pattern.argument, label, set);
          return;
        case "TSParameterProperty":
          bind(pattern.parameter, label, set);
          return;
        default:
      }
    };

    // Function declarations and function-valued `const`s are callable before their line is reached.
    const hoistDeclaration = (declaration, scope) => {
      if (declaration?.type === "FunctionDeclaration" && declaration.id) {
        scope.fns.set(declaration.id.name, declaration);
        return;
      }
      if (declaration?.type !== "VariableDeclaration") return;
      const target =
        declaration.kind === "var" ? scopes.findLast((candidate) => candidate.isFunction) : scope;
      for (const declarator of declaration.declarations) {
        const init = unwrapExpression(declarator.init);
        if (declarator.id.type === "Identifier" && FUNCTION_TYPES.has(init?.type)) {
          target.fns.set(declarator.id.name, init);
        }
      }
    };
    // `var` names belong to the whole function from its first line, so an arm that declares one (`if (c)
    // { var p = … }`) writes to a binding the other arm and the code after it share.
    const varNames = (node, names = []) => {
      if (!node || typeof node.type !== "string" || FUNCTION_TYPES.has(node.type)) return names;
      if (node.type === "VariableDeclaration" && node.kind === "var") {
        for (const declarator of node.declarations) patternNames(declarator.id, names);
      }
      for (const key of Object.keys(node)) {
        if (TYPE_KEYS.has(key)) continue;
        const child = node[key];
        if (Array.isArray(child)) for (const item of child) varNames(item, names);
        else if (child && typeof child.type === "string") varNames(child, names);
      }
      return names;
    };
    const hoistVars = (statements) => {
      const scope = currentFunction();
      for (const statement of statements ?? []) {
        for (const name of varNames(statement)) if (!scope.vars.has(name)) scope.vars.set(name, false);
      }
    };
    const hoist = (statements) => {
      const scope = scopes.at(-1);
      for (const statement of statements ?? []) hoistDeclaration(declarationOf(statement), scope);
    };

    const visitChildren = (node) => {
      for (const key of Object.keys(node)) {
        if (TYPE_KEYS.has(key)) continue;
        const child = node[key];
        if (Array.isArray(child)) for (const item of child) visit(item);
        else if (child && typeof child.type === "string") visit(child);
      }
    };

    const visitFunction = (fn) => {
      const labels = unionLabels(presetParams.get(fn) ?? policy.paramLabels?.(fn) ?? [], calledWith.get(fn));
      scopes.push(newScope(true));
      const set = declareIn("let");
      fn.params.forEach((param, index) => {
        if (param.type === "AssignmentPattern") visit(param.right);
        bind(param, labels[index] ?? false, set);
      });
      if (fn.body?.type === "BlockStatement") {
        hoistVars(fn.body.body);
        hoist(fn.body.body);
        fn.body.body.forEach(visit);
      } else {
        visit(fn.body);
      }
      scopes.pop();
    };

    const visitLoop = (node) => {
      visit(node.right);
      const label = labelOf(node.right);
      // `for (const x of tainted)` yields its elements; `for (const k in tainted)` its keys.
      const element = elementLabel(label, policy.deep);
      inBranch(() => {
        // Opened inside the branch: each iteration's loop variable belongs to the body.
        scopes.push(blockScope());
        if (node.left.type === "VariableDeclaration") {
          bind(node.left.declarations[0].id, element, declarationSetter(node.left.kind));
        } else if (node.left.type === "Identifier") {
          assign(node.left.name, element);
        } else if (node.left.type === "ObjectPattern" || node.left.type === "ArrayPattern") {
          // `for ({ pattern: p } of rules)` assigns to existing names.
          bind(node.left, element, assign);
        }
        visit(node.body);
        scopes.pop();
      });
    };

    // A declaration's setter. Redeclaring a `var` the function already has is a write to it, so it is
    // branch-aware like any other write.
    const declarationSetter = (kind) => {
      const declare = declareIn(kind);
      if (kind !== "var") return declare;
      const functionScope = currentFunction();
      return (name, label) => (functionScope.vars.has(name) ? assign(name, label) : declare(name, label));
    };

    const visitDeclaration = (node) => {
      const set = declarationSetter(node.kind);
      const functionScope = currentFunction();
      for (const declarator of node.declarations) {
        // `var x;` again leaves `x` as it was.
        if (!declarator.init && node.kind === "var" && functionScope.vars.has(declarator.id.name)) continue;
        visit(declarator.init);
        bind(declarator.id, labelOf(declarator.init), set);
      }
    };

    const visitAssignment = (node) => {
      // `a ??= b`, `a ||= b`, `a &&= b` may not evaluate `b`.
      if (["??=", "||=", "&&="].includes(node.operator)) inBranch(() => visit(node.right));
      else visit(node.right);
      if (node.left.type === "Identifier") {
        const right = labelOf(node.right);
        assign(node.left.name, node.operator === "=" ? right : union(lookup(node.left.name), right));
      } else if (node.left.type === "ObjectPattern" || node.left.type === "ArrayPattern") {
        bind(node.left, labelOf(node.right), assign);
      } else {
        visit(node.left);
      }
    };

    const visitCall = (node) => {
      policy.callbackLabels?.(node, labelOf, setParams);
      visit(node.callee);
      // Each argument's label as JavaScript reads it: before a later argument can reassign it.
      const argumentLabels = node.arguments.map((argument) => {
        visit(argument);
        return argument.type === "SpreadElement" ? false : labelOf(argument);
      });
      const callee = node.type === "CallExpression" ? functionNamed(node.callee) : undefined;
      if (callee) passTo(callee, argumentLabels);
      if (!reporting) return;
      policy.sink(node, (expression) => {
        const index = node.arguments.indexOf(expression);
        return index === -1 ? labelOf(expression) : argumentLabels[index];
      });
    };

    // Only one arm of an `if` or `? :` runs: each starts from the labels before it, and the labels after
    // it are the join of both arms. The consequent's writes are logged, undone before the alternate and
    // joined back after it, so the cost follows the writes, not the variables in scope.
    const visitArms = (consequent, alternate) => {
      const log = new Map();
      writeLogs.push(log);
      visit(consequent);
      writeLogs.pop();
      const consequentLabels = [];
      for (const [scope, names] of log) {
        for (const [name, { had, previous }] of names) {
          consequentLabels.push([scope, name, scope.vars.get(name)]);
          if (had) scope.vars.set(name, previous);
          else scope.vars.delete(name);
        }
      }
      visit(alternate);
      for (const [scope, name, label] of consequentLabels) {
        setLabel(scope, name, union(scope.vars.get(name), label) || false);
      }
    };

    // The parts of a conditional construct that may not run, walked as a branch.
    const visitConditional = (node) => {
      switch (node.type) {
        case "IfStatement":
        case "ConditionalExpression":
          visit(node.test);
          inBranch(() => visitArms(node.consequent, node.alternate));
          return;
        case "LogicalExpression":
          visit(node.left);
          inBranch(() => visit(node.right));
          return;
        case "SwitchStatement":
          visit(node.discriminant);
          inBranch(() => {
            scopes.push(blockScope());
            node.cases.forEach(visit);
            scopes.pop();
          });
          return;
        case "ForStatement":
          scopes.push(blockScope());
          visit(node.init);
          // The order JavaScript runs them in: the body before the update.
          inBranch(() => [node.test, node.body, node.update].forEach(visit));
          scopes.pop();
          return;
        default:
          // WhileStatement, DoWhileStatement, TryStatement.
          inBranch(() => visitChildren(node));
      }
    };

    function visit(node) {
      if (!node || typeof node.type !== "string") return;
      switch (node.type) {
        case "ArrowFunctionExpression":
        case "FunctionExpression":
        case "FunctionDeclaration":
          visitFunction(node);
          return;
        case "VariableDeclaration":
          visitDeclaration(node);
          return;
        case "AssignmentExpression":
          visitAssignment(node);
          return;
        case "CatchClause":
          scopes.push(blockScope());
          bind(node.param, false, declareIn("let"));
          visit(node.body);
          scopes.pop();
          return;
        case "ForOfStatement":
        case "ForInStatement":
          visitLoop(node);
          return;
        case "CallExpression":
        case "NewExpression":
          visitCall(node);
          return;
        case "IfStatement":
        case "ConditionalExpression":
        case "LogicalExpression":
        case "SwitchStatement":
        case "ForStatement":
        case "WhileStatement":
        case "DoWhileStatement":
        case "TryStatement":
          visitConditional(node);
          return;
        default:
      }
      const scoped = BLOCK_SCOPES.has(node.type);
      if (scoped) {
        scopes.push(blockScope());
        if (node.type === "BlockStatement") hoist(node.body);
      }
      visitChildren(node);
      if (scoped) scopes.pop();
    }

    hoistVars(program.body);
    hoist(program.body);
    program.body.forEach(visit);
  };

  for (let index = 0; index < MAX_TAINT_PASSES; index += 1) {
    changed = false;
    pass();
    if (!changed) break;
  }
  reporting = true;
  pass();
}

const calleeName = (node) => {
  const callee = unwrapExpression(node.callee);
  if (callee?.type === "Identifier") return callee.name;
  return callee?.type === "MemberExpression" ? keyOf(callee) : undefined;
};

const calleeObject = (node) => {
  const callee = unwrapExpression(node.callee);
  return callee?.type === "MemberExpression" ? callee.object : undefined;
};

// A rule's `allow` option: repo-relative paths of the files that predate it.
const isAllowlisted = (context) => {
  const filename = context.filename.replaceAll("\\", "/");
  const allow = context.options[0]?.allow ?? [];
  return allow.some((entry) => filename.endsWith(`/${entry}`));
};

const ALLOW_OPTION_SCHEMA = [
  {
    type: "object",
    properties: { allow: { type: "array", items: { type: "string" }, uniqueItems: true } },
    additionalProperties: false,
  },
];

/*
 * `no-loose-schema` (ENG-7127): a zod schema open to unknown keys (`.loose()`, `.passthrough()`,
 * `z.looseObject()`, `.catchall(x)` unless `x` is `z.never()`) keeps every key the caller sent. When its
 * output reaches a Prisma write, those keys become relation writes (`workspace: { connect }`) and
 * foreign keys (`segmentId`) the caller should never set. ENG-7127's schema, the action and the write
 * sat in three files, so the rule flags the declaration itself. The `allow` option lists the files whose
 * open schemas never reach a write, each with its reason in `LOOSE_SCHEMA_ALLOWLIST` (base.mjs).
 */
const LOOSE_SCHEMA_METHODS = new Set(["loose", "passthrough"]);

const ZOD_MODULE = /^zod(?:\/|$)/;

// The identifier a call or member chain starts from: `z` in `z.object({}).catchall(…)`.
const chainRoot = (expression) => {
  let node = unwrapExpression(expression);
  while (node?.type === "CallExpression" || node?.type === "MemberExpression") {
    node = unwrapExpression(node.type === "CallExpression" ? node.callee : node.object);
  }
  return node?.type === "Identifier" ? node : undefined;
};

// The variable an identifier refers to, through the scope it is written in.
const resolveVariable = (sourceCode, identifier) => {
  for (let scope = sourceCode.getScope(identifier); scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
};

// A zod chain starts from a `ZName` schema, or from a binding that is imported from zod or initialised
// from a zod chain. Bindings resolve through their own scope, so a same-named parameter elsewhere in the
// file is not a zod schema.
const isZodChain = (expression, sourceCode, seen = new Set()) => {
  const root = chainRoot(expression);
  if (!root) return false;
  if (/^Z[A-Z]/.test(root.name)) return true;
  const variable = resolveVariable(sourceCode, root);
  if (!variable || seen.has(variable)) return false;
  seen.add(variable);
  return variable.defs.some((definition) => {
    if (definition.type === "ImportBinding") return ZOD_MODULE.test(String(definition.parent?.source?.value));
    const init = definition.type === "Variable" ? definition.node.init : null;
    return Boolean(init) && isZodChain(init, sourceCode, seen);
  });
};

// `catchall` is a common method name, so it counts only when its receiver or its argument is a zod chain.
const isOpenSchemaCall = (node, sourceCode) => {
  const name = calleeName(node);
  if (name === "looseObject") return true;
  const receiver = calleeObject(node);
  if (!receiver) return false;
  if (LOOSE_SCHEMA_METHODS.has(name)) return node.arguments.length === 0;
  if (name !== "catchall") return false;
  const rest = unwrapExpression(node.arguments[0]);
  // Only zod's `never` (`z.never()`, an imported `never`) closes the object.
  const closes =
    rest?.type === "CallExpression" && calleeName(rest) === "never" && isZodChain(rest, sourceCode);
  if (closes) return false;
  return isZodChain(receiver, sourceCode) || isZodChain(rest, sourceCode);
};

const noLooseSchema = {
  meta: {
    type: "problem",
    docs: { description: "Disallow zod schemas that keep unknown keys." },
    schema: ALLOW_OPTION_SCHEMA,
  },
  create(context) {
    if (isAllowlisted(context)) return {};
    return {
      CallExpression(node) {
        if (!isOpenSchemaCall(node, context.sourceCode)) return;
        context.report({
          node,
          message:
            "This zod schema keeps every key the caller sends; in a Prisma write they become relation writes and foreign keys (ENG-7127). Use a strict schema. If its output never reaches a write's data as columns or relations, disable this line with that reason: // oxlint-disable-next-line formbricks/no-loose-schema -- <reason>",
        });
      },
    };
  },
};

/*
 * `no-request-regexp` (ENG-7109's class): a pattern the caller sends, compiled into a regular
 * expression, can take the event loop for seconds (ReDoS); a length cap does not prevent it. Run such
 * patterns in a linear-time engine (apps/web/modules/api/lib/linear-pattern-matcher.ts) or not at all.
 * Sinks: `new RegExp(p)` / `RegExp(p)` whose result is used (a discarded one only checks the syntax),
 * and `.match(p)`, `.matchAll(p)`, `.search(p)`, which compile a string argument. `.split(p)` and
 * `.replace(p, …)` take a string as text, not as a pattern. Sources: the `parsedInput` and
 * `searchParams` of a function's first argument (server actions, v3 handlers, Next pages),
 * `.json()`/`.formData()`/`.text()` on a `req` or `request` (also `ctx.req`), and any `.searchParams`
 * read, destructured or not. Patterns loaded from storage (a survey's validation rules, the shipped
 * ENG-7109 case) are not sources here: they stay a review check (CODING_STANDARDS.md, Security).
 */
const STRING_METHODS = new Set([
  "at",
  "concat",
  "get",
  "getAll",
  "join",
  "normalize",
  "padEnd",
  "padStart",
  "repeat",
  "replace",
  "replaceAll",
  "slice",
  "split",
  "substr",
  "substring",
  "toLocaleLowerCase",
  "toLocaleUpperCase",
  "toLowerCase",
  "toString",
  "toUpperCase",
  "trim",
  "trimEnd",
  "trimStart",
  "valueOf",
]);
const ELEMENT_CALLBACKS = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "reduceRight",
  "some",
]);
const IMPLICIT_REGEXP_METHODS = new Set(["match", "matchAll", "search"]);
const TEXT_INSERTING_METHODS = new Set(["replace", "replaceAll"]);

// The arguments a string method copies into its result: `concat`'s, and `replace`'s replacement.
const insertedArguments = (node) => {
  const name = calleeName(node);
  if (name === "concat") return node.arguments;
  return TEXT_INSERTING_METHODS.has(name) ? node.arguments.slice(1, 2) : [];
};
const REQUEST_BODY_READERS = new Set(["formData", "json", "text"]);
const REQUEST_NAMES = new Set(["req", "request"]);
const REGEXP_SINK_TEXT = /RegExp|(?:\.\s*|\[\s*["'`])(?:match|matchAll|search)\b/;

// `RegExp` or `globalThis.RegExp`, not `something.RegExp`.
const isGlobalReference = (callee) => {
  const node = unwrapExpression(callee);
  if (node?.type === "Identifier") return true;
  const object = node?.type === "MemberExpression" ? unwrapExpression(node.object) : undefined;
  return object?.type === "Identifier" && object.name === "globalThis";
};

const isRequestRead = (node) => {
  const object = unwrapExpression(calleeObject(node));
  const name = calleeName(node);
  if (REQUEST_BODY_READERS.has(name)) {
    if (object?.type === "Identifier") return REQUEST_NAMES.has(object.name);
    return object?.type === "MemberExpression" && REQUEST_NAMES.has(keyOf(object));
  }
  // `x.searchParams.get()` is covered by `sourceKeys`; a bare `searchParams` (a page prop, a hook) here.
  return (
    (name === "get" || name === "getAll") && object?.type === "Identifier" && object.name === "searchParams"
  );
};

// `value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")`: a global character class holding every
// metacharacter, each match prefixed with a backslash, so the result matches only itself.
const REGEXP_METACHARACTERS = Array.from(String.raw`\^$.*+?()[]{}|`);
const ESCAPE_CLASS = /[\dA-Za-z]/;
// The literal characters a character class body matches, or null when it holds a range (`a-z`), an
// escape class (`\d`) or an unescaped `]` (which closes the class: `[a]|[^b]` is two classes).
const classMembers = (body) => {
  const members = new Set();
  for (let index = 0; index < body.length; index += 1) {
    let character = body[index];
    if (character === "\\") {
      index += 1;
      character = body[index];
      if (character === undefined || ESCAPE_CLASS.test(character)) return null;
    } else if (character === "]" || (character === "-" && index > 0 && index < body.length - 1)) {
      return null;
    }
    members.add(character);
  }
  return members;
};
// Every metacharacter, and nothing a backslash turns into syntax (`b` would become `\b`, `1` a backreference).
const isMetacharacterClass = (members) =>
  members !== null &&
  REGEXP_METACHARACTERS.every((character) => members.has(character)) &&
  [...members].every((character) => !ESCAPE_CLASS.test(character));
const isRegExpEscape = (node) => {
  if (calleeName(node) !== "replace" && calleeName(node) !== "replaceAll") return false;
  const [pattern, replacement] = node.arguments.map(unwrapExpression);
  const source = pattern?.type === "Literal" ? (pattern.regex?.pattern ?? "") : "";
  return (
    /^\[[^^].*\]$/.test(source) &&
    isMetacharacterClass(classMembers(source.slice(1, -1))) &&
    // `g` escapes every match; `y` stops at the first non-match; `v` reads `[`, `&&`, `--` as set syntax.
    /^[^vy]*g[^vy]*$/.test(pattern.regex.flags) &&
    replacement?.type === "Literal" &&
    replacement.value === String.raw`\$&`
  );
};

const noRequestRegexp = {
  meta: {
    type: "problem",
    docs: { description: "Disallow compiling a regular expression from request input." },
    schema: [],
  },
  create(context) {
    return {
      Program(program) {
        if (!REGEXP_SINK_TEXT.test(context.sourceCode.text)) return;
        walkTaint(program, {
          deep: true,
          strings: true,
          sourceKeys: new Set(["searchParams"]),
          paramLabels: () => [{ parsedInput: true, searchParams: true }],
          callLabel(node, labelOf) {
            const name = calleeName(node);
            const object = calleeObject(node);
            if (isRequestRead(node)) return true;
            if (isRegExpEscape(node)) return false;
            const firstArgument = node.arguments[0];
            if (!object) return name === "String" && labelOf(firstArgument) === true;
            const receiver = unwrapExpression(object);
            if (receiver.type === "Identifier" && receiver.name === "JSON") {
              return name === "parse" && labelOf(firstArgument) === true;
            }
            if (receiver.type === "Identifier" && receiver.name === "Object") {
              return ["entries", "values", "keys"].includes(name) && labelOf(firstArgument) === true;
            }
            // A schema's output carries the label of what it parsed, no more: parsing an object that
            // holds request input under some keys (a handler's first argument) taints those keys only.
            if (name === "parse" || name === "parseAsync") return labelOf(firstArgument);
            if (name === "safeParse" || name === "safeParseAsync") {
              const parsed = labelOf(firstArgument);
              return parsed && { data: parsed };
            }
            if (!STRING_METHODS.has(name)) return false;
            return (
              labelOf(object) === true ||
              insertedArguments(node).some((argument) => labelOf(argument.argument ?? argument) === true)
            );
          },
          callbackLabels(node, labelOf, setParams) {
            const name = calleeName(node);
            if (node.type !== "CallExpression" || !ELEMENT_CALLBACKS.has(name)) return;
            const object = calleeObject(node);
            // This policy is deep: an element of a tainted value is tainted.
            const element = object ? elementLabel(labelOf(object), true) : false;
            if (!element) return;
            // `reduce((accumulator, element) => …)` gets the element second, and with no initial value
            // the first element as the accumulator too.
            const reduces = name === "reduce" || name === "reduceRight";
            const accumulator = node.arguments.length < 2 ? element : false;
            setParams(node.arguments[0], reduces ? [accumulator, element] : [element]);
          },
          sink(node, labelOf) {
            const name = calleeName(node);
            if (name === "RegExp" && isGlobalReference(node.callee)) {
              if (node.parent?.type === "ExpressionStatement") return;
            } else if (
              node.type !== "CallExpression" ||
              !IMPLICIT_REGEXP_METHODS.has(name) ||
              !calleeObject(node) ||
              // The String methods take one argument; query-key factories and search clients often more.
              node.arguments.length !== 1
            ) {
              return;
            }
            if (labelOf(node.arguments[0]) !== true) return;
            context.report({
              node,
              message:
                "This regular expression is compiled from request input, which can block the event loop (ReDoS); a length cap does not prevent it (ENG-7109). Match it in a linear-time engine (modules/api/lib/linear-pattern-matcher.ts), escape it, or don't run it. Code that runs only in the end user's own tab may use native RegExp: disable this line with that reason.",
            });
          },
        });
      },
    };
  },
};

/*
 * `no-tsx-unit-test`: CODING_STANDARDS.md, Testing Guidelines: "Do not write component or UI unit tests
 * for `.tsx` files." Mechanically, a unit test is a `*.test.ts`: this fails a test file that needs JSX
 * (`*.test.tsx`, `*.spec.tsx`, and their `.jsx` forms). A component test written in `.ts` is still a
 * review finding. The `allow` option lists the repo-relative paths of the tests that predate the check.
 * The `renderedSurvey` option is the standard's one exception: a test in that package that renders the
 * whole survey through its fixture module, to prove the rendered survey's DOM contract.
 */
const TSX_TEST = /\.(?:test|spec)\.[jt]sx$/;

const noTsxUnitTest = {
  meta: {
    type: "problem",
    docs: { description: "Disallow component and UI unit tests in .tsx/.jsx test files." },
    schema: [
      {
        type: "object",
        properties: {
          ...ALLOW_OPTION_SCHEMA[0].properties,
          renderedSurvey: {
            type: "object",
            properties: { directory: { type: "string" }, fixture: { type: "string" } },
            required: ["directory", "fixture"],
            additionalProperties: false,
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const filename = context.filename.replaceAll("\\", "/");
    if (!TSX_TEST.test(filename) || isAllowlisted(context)) return {};
    const exception = context.options[0]?.renderedSurvey;
    const inSurveyPackage = Boolean(exception) && filename.includes(`/${exception.directory}`);
    let rendersSurvey = false;
    return {
      // A value import of the fixture module itself: not `import type`, not a look-alike path.
      ImportDeclaration(node) {
        if (!inSurveyPackage || node.importKind === "type" || node.specifiers.length === 0) return;
        const source = String(node.source.value).replace(/\.tsx?$/, "");
        if (source === exception.fixture || source.endsWith(`/${exception.fixture}`)) rendersSurvey = true;
      },
      "Program:exit"(node) {
        if (rendersSurvey) return;
        context.report({
          node,
          message:
            "Component and UI unit tests in `.tsx`/`.jsx` are not written here (CODING_STANDARDS.md, Testing Guidelines). Lift the logic into a `.ts` module and test it there; the feature journeys cover the rendering. The one exception, the rendered survey's DOM contract, is tested in packages/surveys through __fixtures__/rendered-survey.",
        });
      },
    };
  },
};

/*
 * `loggable-error`: inside a `catch`, a logger call must not carry the caught value raw. Pass
 * `loggableError(error)`, which keeps the name and frames and drops the message: a message can carry
 * prompts, file text, OAuth codes or respondent answers (CODING_STANDARDS.md, Errors).
 *
 * A logger call is `<method>(…)` with a log-level method on a receiver named `log` or `logger`, or
 * ending in `Log`/`Logger`/`_log`/`_logger`, anywhere along its chain (`logger.error`, `log.warn`,
 * `this.logger.error`, `logger.withContext({…}).info`); `dialog.error` is not one.
 *
 * The call is reported, once and over its whole span, when it carries the caught value: as an argument, as
 * `error.message` or `error.stack` (`error["message"]` too), or anywhere inside an object, array, template
 * literal, cast, conditional, `&&`/`||`, `+`, optional chain or spread argument, or serialised by
 * `String(…)`, `JSON.stringify(…)` or `.toString()` (`{ error }`, `{ err: error }`, `error as Error`,
 * `` `failed: ${error.message}` ``, `[...error]`, `String(error)`). The caught value is the catch parameter's
 * binding, from scope analysis, so a same-named variable declared inside the catch is not it; a
 * destructured parameter contributes its `message`, `stack` and rest bindings (`catch ({ message })`).
 */
const LOG_METHODS = new Set(["trace", "debug", "info", "warn", "error", "fatal"]);
// `log`, `logger`, or a camelCase or snake_case name ending in one (`authLogger`, `requestLog`,
// `audit_logger`). Not a word that merely ends in "log" (`dialog`, `catalog`, `backlog`).
const isLoggerName = (name) =>
  /^log(ger)?$/i.test(name) || /[a-z0-9](Log|Logger)$/.test(name) || /_log(ger)?$/i.test(name);

// Every name along a receiver chain: `this.logger` gives `logger`, `logger.withContext({…})` gives
// `logger` and `withContext`, `ctx.log` gives `ctx` and `log`. A computed member (`this["logger"]`) adds
// no name.
const receiverNames = (node) => {
  if (node.type === "Identifier") return [node.name];
  if (node.type === "MemberExpression") {
    const own = !node.computed && node.property.type === "Identifier" ? [node.property.name] : [];
    return [...receiverNames(node.object), ...own];
  }
  if (node.type === "CallExpression") return receiverNames(node.callee);
  return [];
};

const isLoggerCall = (node) => {
  const { callee } = node;
  if (callee.type !== "MemberExpression" || callee.computed || callee.property.type !== "Identifier") {
    return false;
  }
  return LOG_METHODS.has(callee.property.name) && receiverNames(callee.object).some(isLoggerName);
};

const loggableError = {
  meta: {
    type: "problem",
    docs: { description: "Log a caught error through loggableError, never raw." },
    schema: [],
  },
  create(context) {
    // The identifier nodes that read an enclosing catch parameter, from scope analysis: a same-named
    // binding inside the catch (`for (const error of …)`) is a different variable and is not here.
    const caughtReads = new Set();
    let openCatches = 0;
    const isCaught = (node) => node.type === "Identifier" && caughtReads.has(node);
    const propertyName = (node) => {
      if (!node.computed) return node.property.type === "Identifier" ? node.property.name : null;
      return node.property.type === "Literal" && typeof node.property.value === "string"
        ? node.property.value
        : null;
    };
    // `.stack` starts with the message, so it leaks the same text.
    const LEAKING_PROPERTIES = new Set(["message", "stack"]);
    const CAST_WRAPPERS = new Set([
      "TSAsExpression",
      "TSNonNullExpression",
      "TSSatisfiesExpression",
      "TSTypeAssertion",
      "ParenthesizedExpression",
    ]);
    const unwrap = (node) => (CAST_WRAPPERS.has(node.type) ? unwrap(node.expression) : node);
    const isSerialising = (call) => {
      const { callee } = call;
      if (callee.type === "Identifier" && callee.name === "String") return call.arguments.some(carriesCaught);
      if (callee.type !== "MemberExpression" || callee.computed) return false;
      if (callee.object.type === "Identifier" && callee.object.name === "JSON") {
        return callee.property.name === "stringify" && call.arguments.some(carriesCaught);
      }
      return callee.property.name === "toString" && carriesCaught(callee.object);
    };
    const carriesCaught = (node) => rawUses(node).length > 0;
    // The bindings of a catch parameter that hold the error or its text: the parameter itself, and from
    // `catch ({ message, stack: s, ...rest })` the `message`, `s` and `rest` bindings (`rest` keeps the
    // own `message` property). `{ name }` and other keys are not tracked.
    const bindingName = (target) => {
      const inner = target?.type === "AssignmentPattern" ? target.left : target;
      return inner?.type === "Identifier" ? inner.name : null;
    };
    const keyName = (property) => {
      if (!property.computed && property.key.type === "Identifier") return property.key.name;
      return property.key.type === "Literal" && typeof property.key.value === "string"
        ? property.key.value
        : null;
    };
    const leakingBindingNames = (param) => {
      if (param?.type === "Identifier") return new Set([param.name]);
      if (param?.type !== "ObjectPattern") return new Set();
      const names = param.properties.map((property) => {
        if (property.type === "RestElement") return bindingName(property.argument);
        return LEAKING_PROPERTIES.has(keyName(property)) ? bindingName(property.value) : null;
      });
      return new Set(names.filter(Boolean));
    };
    const rawUses = (node) => {
      if (!node) return [];
      if (isCaught(node)) return [node];
      switch (node.type) {
        case "MemberExpression":
          return isCaught(unwrap(node.object)) && LEAKING_PROPERTIES.has(propertyName(node)) ? [node] : [];
        // `error as Error`, `error!`, `error satisfies Error`, `(error)`: still the caught value.
        case "TSAsExpression":
        case "TSNonNullExpression":
        case "TSSatisfiesExpression":
        case "TSTypeAssertion":
        case "ParenthesizedExpression":
          return rawUses(node.expression);
        // `error?.message`, `rest?.stack`: optional access wraps the member access in a ChainExpression.
        case "ChainExpression":
          return rawUses(node.expression);
        // `error instanceof Error ? error : new Error(String(error))`: either branch may be logged.
        case "ConditionalExpression":
          return [...rawUses(node.consequent), ...rawUses(node.alternate)];
        // `"failed: " + error.message`: concatenation carries the text as a template literal does. A
        // comparison (`error instanceof TypeError`, `error.message === "timeout"`) yields a boolean.
        case "BinaryExpression":
          return node.operator === "+" ? [...rawUses(node.left), ...rawUses(node.right)] : [];
        case "LogicalExpression":
          return [...rawUses(node.left), ...rawUses(node.right)];
        // `String(error)`, `JSON.stringify(error)`, `error.toString()`: serialising puts the message in.
        case "CallExpression":
          return isSerialising(node) ? [node] : [];
        case "TemplateLiteral":
          return node.expressions.flatMap(rawUses);
        case "ObjectExpression":
          return node.properties.flatMap((property) =>
            property.type === "SpreadElement" ? rawUses(property.argument) : rawUses(property.value)
          );
        case "ArrayExpression":
          return node.elements.flatMap(rawUses);
        // `[...error]`, `logger.error(...args)` with a caught array: the spread value is logged.
        case "SpreadElement":
          return rawUses(node.argument);
        default:
          return [];
      }
    };

    return {
      CatchClause(node) {
        openCatches += 1;
        const names = leakingBindingNames(node.param);
        if (names.size === 0) return;
        for (const variable of context.sourceCode.getDeclaredVariables(node)) {
          if (!names.has(variable.name)) continue;
          for (const reference of variable.references) caughtReads.add(reference.identifier);
        }
      },
      "CatchClause:exit"() {
        openCatches -= 1;
      },
      CallExpression(node) {
        if (openCatches === 0 || !isLoggerCall(node)) return;
        if (node.arguments.flatMap(rawUses).length === 0) return;
        // Reported on the whole call, so the pre-commit hook fails a staged call around an unchanged
        // `error,` line as well as a staged `error` inside an unchanged call.
        context.report({
          node,
          message:
            "Log a caught error as `loggableError(error)`, catching it whole rather than destructured: its name and frames, never its message, which can carry prompts, file text, OAuth codes or respondent answers (CODING_STANDARDS.md, Errors).",
        });
      },
    };
  },
};

/*
 * A feature screen built from raw `<button>` or `<input>` looks and behaves a little differently from every
 * other screen, and the next one copies it. The options map each raw element to the shared component that
 * replaces it. A config that turns the rule on for staged lines only exempts a file through its
 * `excludeFiles`: a disable comment would be reported as unused where the rule is off.
 */
const sharedUiControl = {
  meta: {
    type: "suggestion",
    docs: { description: "Use the shared UI component instead of a raw HTML control." },
    schema: [
      {
        type: "object",
        properties: {
          components: { type: "object", additionalProperties: { type: "string" } },
          guide: { type: "string" },
        },
        required: ["components"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { components, guide } = context.options[0] ?? { components: {} };
    // `type="hidden"` and `type={"hidden"}`.
    const literalOf = (value) => (value?.type === "JSXExpressionContainer" ? value.expression : value);
    // The last `type` attribute or spread decides: a spread after `type="hidden"` can override it.
    const isHiddenInput = (node) => {
      const decisive = node.attributes.findLast(
        (attribute) => attribute.type === "JSXSpreadAttribute" || attribute.name.name === "type"
      );
      return decisive?.type === "JSXAttribute" && literalOf(decisive.value)?.value === "hidden";
    };
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier" || !Object.hasOwn(components, node.name.name)) return;
        const element = node.name.name;
        // A hidden input carries a value and draws nothing.
        if (element === "input" && isHiddenInput(node)) return;
        const message = `Use ${components[element]} instead of a raw <${element}>.`;
        context.report({ node, message: guide ? `${message} ${guide}` : message });
      },
    };
  },
};

/*
 * An inline `<svg>` is either named for assistive technology (`aria-label`, `aria-labelledby`, a `<title>`
 * child) or hidden from it (`aria-hidden`). jsx-a11y has no rule for `<svg>`, so a bare one passed lint
 * and surfaced only in SonarCloud (S1077). A spread passes: the caller decides through its props.
 */
const svgAccessibleName = {
  meta: {
    type: "problem",
    docs: { description: "Name an inline <svg> or hide it from assistive technology." },
    schema: [],
  },
  create(context) {
    // Unknown expressions can supply a name at runtime. Keep them distinct from explicit nulls.
    const computed = Symbol("computed");
    const valueOf = (node) => {
      const value = node.type === "JSXExpressionContainer" ? unwrapExpression(node.expression) : node;
      if (value.type === "Literal" || value.type === "JSXText") return value.value;
      if (
        value.type === "JSXEmptyExpression" ||
        (value.type === "Identifier" && value.name === "undefined")
      ) {
        return null;
      }
      if (value.type === "TemplateLiteral" && value.expressions.length === 0)
        return value.quasis[0].value.cooked;
      return computed;
    };
    const hasText = (node) => {
      const value = valueOf(node);
      return (
        value === computed || typeof value === "number" || (typeof value === "string" && value.trim() !== "")
      );
    };
    const attributeOf = (node, name) =>
      node.attributes.find((attribute) => attribute.type === "JSXAttribute" && attribute.name.name === name);
    // `aria-hidden`, `aria-hidden="true"` and `aria-hidden={true}` hide; a computed value may.
    const isHidden = (node) => {
      const attribute = attributeOf(node, "aria-hidden");
      if (!attribute) return false;
      if (!attribute.value) return true;
      const value = valueOf(attribute.value);
      return value === computed || value === true || value === "true";
    };
    // A valueless or empty attribute names nothing, and neither does an empty <title>.
    const isNamedBy = (node, name) => {
      const value = attributeOf(node, name)?.value;
      return value && hasText(value);
    };
    const hasTitleChild = (element) =>
      element.children.some(
        (child) =>
          child.type === "JSXElement" &&
          child.openingElement.name.name === "title" &&
          child.children.some(hasText)
      );
    return {
      JSXElement(node) {
        const opening = node.openingElement;
        if (opening.name.type !== "JSXIdentifier" || opening.name.name !== "svg") return;
        if (opening.attributes.some((attribute) => attribute.type === "JSXSpreadAttribute")) return;
        if (isHidden(opening) || isNamedBy(opening, "aria-label") || isNamedBy(opening, "aria-labelledby")) {
          return;
        }
        if (hasTitleChild(node)) return;
        context.report({
          node: opening,
          message:
            'Hide a decorative <svg> with aria-hidden="true", or name one that carries meaning with `aria-label`, `aria-labelledby` or a <title> child.',
        });
      },
    };
  },
};

/*
 * `formbricks/ui-rules` checks the mechanical lines of docs/agents/ui-components.md "Rules" that a single
 * file can show: dialog footer buttons are default size and Cancel is `secondary` (so a footer has one
 * primary button); `destructive` is the
 * confirm of a dialog, never a trigger on a page; an icon-only button explains itself with the shared
 * tooltip, not a native `title`; a toast that offers an action draws it with `actionToast`. "One primary button per
 * view" spans files, so `/code-review` checks it instead.
 */
const uiRules = {
  meta: {
    type: "suggestion",
    docs: { description: "Follow the UI rules in docs/agents/ui-components.md." },
    schema: [],
  },
  create(context) {
    const GUIDE = "See docs/agents/ui-components.md, Rules.";
    const DIALOG_FOOTERS = new Set(["DialogFooter", "AlertDialogFooter"]);
    const DIALOGS = new Set(["Dialog", "DialogContent", "AlertDialog", "AlertDialogContent", "DialogFooter"]);
    const ICON_SIZES = new Set(["icon", "icon-sm"]);
    const TOAST_METHODS = new Set(["success", "error", "loading", "custom"]);
    const attribute = (node, name) =>
      node.attributes.find((a) => a.type === "JSXAttribute" && a.name?.name === name);
    // The string a prop is given literally (`size="sm"`, `size={"sm"}`), or undefined.
    const literal = (node, name) => {
      const attr = attribute(node, name);
      const value = attr?.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr?.value;
      return value?.type === "Literal" && typeof value.value === "string" ? value.value : undefined;
    };
    const elementName = (opening) => (opening.name.type === "JSXIdentifier" ? opening.name.name : undefined);
    const insideAny = (node, names) => {
      for (let current = node.parent; current; current = current.parent) {
        if (current.type === "JSXElement" && names.has(elementName(current.openingElement))) return true;
      }
      return false;
    };
    // Walks a subtree of the AST (no `parent` back-edges) and reports whether `match` holds anywhere.
    const someNode = (root, match) => {
      const stack = [root];
      while (stack.length > 0) {
        const current = stack.pop();
        if (!current || typeof current.type !== "string") continue;
        if (match(current)) return true;
        for (const [key, value] of Object.entries(current)) {
          if (key === "parent") continue;
          if (Array.isArray(value)) stack.push(...value);
          else if (value && typeof value === "object") stack.push(value);
        }
      }
      return false;
    };
    const ACTION_ELEMENTS = new Set(["Button", "button", "Link", "a"]);
    // A toast drawn from JSX that holds its own button or link: an action actionToast should draw.
    const hasHandBuiltAction = (arg) =>
      arg &&
      ["JSXElement", "JSXFragment", "ArrowFunctionExpression", "FunctionExpression"].includes(arg.type) &&
      someNode(arg, (n) => n.type === "JSXOpeningElement" && ACTION_ELEMENTS.has(elementName(n)));
    // A button whose label is Cancel: `t("common.cancel")` or the literal word.
    const isCancelButton = (opening) =>
      someNode(
        opening.parent,
        (n) =>
          (n.type === "CallExpression" &&
            n.arguments[0]?.type === "Literal" &&
            n.arguments[0].value === "common.cancel") ||
          (n.type === "JSXText" && /^\s*cancel\s*$/i.test(n.value))
      );
    return {
      JSXOpeningElement(node) {
        if (elementName(node) !== "Button") return;
        const size = literal(node, "size");
        const variant = literal(node, "variant");
        if (insideAny(node, DIALOG_FOOTERS)) {
          if (size === "sm") {
            context.report({ node, message: `Dialog footer buttons are default size, not sm. ${GUIDE}` });
          }
          if (variant !== "secondary" && isCancelButton(node)) {
            context.report({
              node,
              message: `A dialog footer's Cancel is secondary, not ${variant ?? "the default (a second primary)"}. ${GUIDE}`,
            });
          }
        } else if (variant === "destructive" && !insideAny(node, DIALOGS)) {
          context.report({
            node,
            message: `A delete trigger on a page is secondary; destructive is the confirm step of a dialog. ${GUIDE}`,
          });
        }
        if (ICON_SIZES.has(size) && attribute(node, "title")) {
          context.report({
            node,
            message: `An icon-only button explains itself with TooltipRenderer, not a native title. ${GUIDE}`,
          });
        }
      },
      CallExpression(node) {
        const { callee } = node;
        const isToastCall =
          (callee.type === "Identifier" && callee.name === "toast") ||
          (callee.type === "MemberExpression" &&
            callee.object.type === "Identifier" &&
            callee.object.name === "toast" &&
            callee.property.type === "Identifier" &&
            TOAST_METHODS.has(callee.property.name));
        if (isToastCall && hasHandBuiltAction(node.arguments[0])) {
          context.report({
            node,
            message: `A toast is one line of text; its one action goes through actionToast (@/modules/ui/components/action-toast). ${GUIDE}`,
          });
        }
      },
    };
  },
};

export default {
  meta: { name: "formbricks" },
  rules: {
    "loggable-error": loggableError,
    "no-inline-lint-config": noInlineLintConfig,
    "no-loose-schema": noLooseSchema,
    "no-request-regexp": noRequestRegexp,
    "no-tsx-unit-test": noTsxUnitTest,
    "prefer-read-only-props": preferReadOnlyProps,
    "restricted-syntax": restrictedSyntax,
    "shared-ui-control": sharedUiControl,
    "svg-accessible-name": svgAccessibleName,
    "ui-rules": uiRules,
  },
};
