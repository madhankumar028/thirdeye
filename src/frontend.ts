import { parse, type ParserPlugin } from '@babel/parser';
import { findConflicts, pairReplacements, parseClass } from './tailwind.js';
import type { ClassChange, ComponentChange, FrontendInsights } from './types.js';

// Babel's AST is walked generically; a loose node type keeps this independent
// of property renames between Babel versions (typeParameters → typeArguments).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = { type: string; [key: string]: any };

const FRONTEND_EXT = /\.(jsx|tsx|js|mjs|cjs)$/i;
const MAX_SOURCE = 1024 * 1024;

export function isFrontendFile(path: string): boolean {
  return FRONTEND_EXT.test(path);
}

export function parseSource(code: string, path: string): N {
  // .ts files cannot contain JSX, and the jsx plugin misreads `<T>(x) => x` there.
  const plainTs = /\.(ts|mts|cts)$/i.test(path);
  const plugins: ParserPlugin[] = plainTs ? ['typescript', 'decorators-legacy'] : ['jsx', 'decorators-legacy'];
  if (/\.tsx$/i.test(path)) plugins.push('typescript');
  return parse(code, {
    sourceType: 'unambiguous',
    plugins,
    errorRecovery: true,
  }).program as unknown as N;
}

export type AstNode = N;

function isNode(v: unknown): v is N {
  return typeof v === 'object' && v !== null && typeof (v as N).type === 'string';
}

export function children(node: N): N[] {
  const out: N[] = [];
  for (const key of Object.keys(node)) {
    if (
      key === 'loc' ||
      key === 'start' ||
      key === 'end' ||
      key === 'extra' ||
      key === 'leadingComments' ||
      key === 'trailingComments' ||
      key === 'innerComments'
    ) {
      continue;
    }
    const v = node[key];
    if (Array.isArray(v)) {
      for (const item of v) if (isNode(item)) out.push(item);
    } else if (isNode(v)) {
      out.push(v);
    }
  }
  return out;
}

function containsJsx(node: N): boolean {
  if (node.type === 'JSXElement' || node.type === 'JSXFragment') return true;
  return children(node).some(containsJsx);
}

const typeArgs = (n: N | null | undefined): N[] =>
  (n?.typeArguments ?? n?.typeParameters ?? n?.superTypeArguments ?? n?.superTypeParameters)
    ?.params ?? [];

// ---------- Props ----------

/** Local `interface X {}` and `type X = {...}` declarations, by name. */
function collectTypeDecls(program: N): Map<string, N> {
  const decls = new Map<string, N>();
  const visit = (n: N) => {
    if (n.type === 'TSInterfaceDeclaration' || n.type === 'TSTypeAliasDeclaration') {
      decls.set(n.id.name, n);
      return;
    }
    if (n.type === 'ExportNamedDeclaration' && n.declaration) visit(n.declaration);
  };
  for (const stmt of program.body as N[]) visit(stmt);
  return decls;
}

function keyName(key: N, computed: boolean): string | null {
  if (computed) return null;
  if (key.type === 'Identifier') return key.name;
  if (key.type === 'StringLiteral') return key.value;
  return null;
}

/** Prop names declared by a type, following local interfaces, aliases and `&`. */
function propsFromType(type: N | undefined, decls: Map<string, N>, seen = new Set<string>()): string[] | null {
  if (!type) return null;
  if (type.type === 'TSTypeAnnotation') return propsFromType(type.typeAnnotation, decls, seen);
  if (type.type === 'TSTypeLiteral' || type.type === 'TSInterfaceBody') {
    const members: N[] = type.members ?? type.body ?? [];
    const out: string[] = [];
    for (const m of members) {
      if (m.type !== 'TSPropertySignature' && m.type !== 'TSMethodSignature') continue;
      const name = keyName(m.key, m.computed);
      if (name) out.push(m.optional ? `${name}?` : name);
    }
    return out;
  }
  if (type.type === 'TSIntersectionType') {
    const parts = (type.types as N[]).map((t) => propsFromType(t, decls, seen)).filter((p) => p !== null);
    return parts.length ? parts.flat() : null;
  }
  if (type.type === 'TSTypeReference' && type.typeName?.type === 'Identifier') {
    const name: string = type.typeName.name;
    if (seen.has(name)) return null;
    seen.add(name);
    const decl = decls.get(name);
    if (!decl) return null;
    if (decl.type === 'TSTypeAliasDeclaration') return propsFromType(decl.typeAnnotation, decls, seen);
    const own = propsFromType(decl.body, decls, seen) ?? [];
    const inherited = ((decl.extends ?? []) as N[]).flatMap((h) => {
      const ref: N = { type: 'TSTypeReference', typeName: h.expression };
      return propsFromType(ref, decls, seen) ?? [];
    });
    return [...inherited, ...own];
  }
  return null;
}

function propsFromPattern(param: N | undefined): string[] {
  if (!param) return [];
  if (param.type === 'AssignmentPattern') return propsFromPattern(param.left);
  if (param.type !== 'ObjectPattern') return [];
  const out: string[] = [];
  for (const p of param.properties as N[]) {
    if (p.type === 'RestElement' && p.argument.type === 'Identifier') out.push(`...${p.argument.name}`);
    else if (p.type === 'ObjectProperty') {
      const name = keyName(p.key, p.computed);
      if (name) out.push(name);
    }
  }
  return out;
}

/** Merge names from the props type and the destructuring, the type's `?` winning. */
function mergeProps(fromType: string[] | null, fromPattern: string[]): string[] {
  const byBase = new Map<string, string>();
  for (const p of fromType ?? []) byBase.set(p.replace(/\?$/, ''), p);
  for (const p of fromPattern) if (!byBase.has(p)) byBase.set(p, p);
  return [...byBase.values()];
}

// ---------- Components ----------

interface Component {
  name: string;
  line: number;
  props: string[];
  /** Source text, compared to tell whether the component changed. */
  text: string;
  node: N;
}

const WRAPPERS = new Set(['memo', 'forwardRef', 'observer']);

export function calleeName(callee: N): string | null {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed) return callee.property.name;
  return null;
}

/** Unwrap memo(...)/forwardRef<R, P>(...) to the inner function and its props type. */
function unwrapFunction(init: N | undefined): { fn: N; propsType?: N } | null {
  if (!init) return null;
  if (init.type === 'ArrowFunctionExpression' || init.type === 'FunctionExpression') return { fn: init };
  if (init.type === 'CallExpression' && WRAPPERS.has(calleeName(init.callee) ?? '')) {
    const inner = unwrapFunction(init.arguments[0]);
    if (!inner) return null;
    const args = typeArgs(init);
    const propsType = calleeName(init.callee) === 'forwardRef' ? args[1] : args[0];
    return { fn: inner.fn, propsType: inner.propsType ?? propsType };
  }
  return null;
}

const isComponentName = (name: string | undefined): name is string => !!name && /^[A-Z]/.test(name);

function extractComponents(program: N, code: string): Component[] {
  const decls = collectTypeDecls(program);
  const out: Component[] = [];

  const fromFunction = (name: string, node: N, fn: N, extraType?: N) => {
    if (!containsJsx(fn.body)) return;
    const param: N | undefined = fn.params[0];
    const fromType = propsFromType(extraType ?? param?.typeAnnotation, decls);
    out.push({
      name,
      line: node.loc.start.line,
      props: mergeProps(fromType, propsFromPattern(param)),
      text: code.slice(node.start, node.end),
      node,
    });
  };

  const fromClass = (name: string, node: N, cls: N = node) => {
    const sup = cls.superClass && calleeName(cls.superClass);
    if (sup !== 'Component' && sup !== 'PureComponent') return;
    out.push({
      name,
      line: node.loc.start.line,
      props: propsFromType(typeArgs(cls)[0], decls) ?? [],
      text: code.slice(node.start, node.end),
      node,
    });
  };

  const visitDecl = (n: N, defaultName?: string) => {
    if (n.type === 'FunctionDeclaration') {
      const name = n.id?.name ?? defaultName;
      if (isComponentName(name)) fromFunction(name, n, n);
    } else if (n.type === 'ClassDeclaration') {
      const name = n.id?.name ?? defaultName;
      if (isComponentName(name)) fromClass(name, n);
    } else if (n.type === 'VariableDeclaration') {
      for (const d of n.declarations as N[]) {
        if (d.id.type !== 'Identifier' || !isComponentName(d.id.name)) continue;
        if (d.init?.type === 'ClassExpression') {
          fromClass(d.id.name, d, d.init);
          continue;
        }
        const unwrapped = unwrapFunction(d.init);
        if (!unwrapped) continue;
        // const X: React.FC<Props> = (...) => ...
        const fcType = typeArgs(d.id.typeAnnotation?.typeAnnotation)[0];
        fromFunction(d.id.name, d, unwrapped.fn, unwrapped.propsType ?? fcType);
      }
    } else if (
      (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') &&
      defaultName
    ) {
      fromFunction(defaultName, n, n);
    } else if (n.type === 'CallExpression' && defaultName) {
      const unwrapped = unwrapFunction(n);
      if (unwrapped) fromFunction(defaultName, n, unwrapped.fn, unwrapped.propsType);
    }
  };

  for (const stmt of program.body as N[]) {
    if (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) visitDecl(stmt.declaration);
    else if (stmt.type === 'ExportDefaultDeclaration') visitDecl(stmt.declaration, 'default export');
    else visitDecl(stmt);
  }
  return out;
}

// ---------- Classes ----------

interface ElementClasses {
  component: string | null;
  element: string;
  variant?: string;
  line: number;
  classes: string[];
  /** Classes that always apply (not behind a condition): the only ones checked for conflicts. */
  always: string[];
}

function jsxName(n: N): string {
  if (n.type === 'JSXIdentifier') return n.name;
  if (n.type === 'JSXMemberExpression') return `${jsxName(n.object)}.${jsxName(n.property)}`;
  if (n.type === 'JSXNamespacedName') return `${n.namespace.name}:${n.name.name}`;
  return '?';
}

const splitClasses = (s: string) => s.split(/\s+/).filter(Boolean);

/** Helpers whose arguments, including object keys, are class names. */
const CLASS_JOINERS = new Set(['cn', 'clsx', 'cx', 'classnames', 'classNames', 'twMerge', 'twJoin', 'tw']);
const VARIANT_FACTORIES = new Set(['cva', 'tv']);

interface Collected {
  all: string[];
  always: string[];
}

function addTokens(out: Collected, tokens: string[], conditional: boolean) {
  out.all.push(...tokens);
  if (!conditional) out.always.push(...tokens);
}

function templateTokens(n: N): string[] {
  // Drop tokens glued to an interpolation (`bg-${tone}-500`): they are partial.
  const quasis = n.quasis as N[];
  const out: string[] = [];
  quasis.forEach((q, i) => {
    const raw: string = q.value.cooked ?? q.value.raw;
    const words = raw.split(/\s+/).filter(Boolean);
    const gluedStart = i > 0 && !/^\s/.test(raw);
    const gluedEnd = i < quasis.length - 1 && !/\s$/.test(raw);
    words.forEach((w, j) => {
      if ((j === 0 && gluedStart) || (j === words.length - 1 && gluedEnd)) return;
      out.push(w);
    });
  });
  return out;
}

/**
 * Class tokens from a className value: strings, the static parts of template
 * literals, both branches of conditionals, and the arguments of joiners such
 * as cn()/clsx(), including object keys ({ 'font-bold': isActive }).
 * Calls to anything else (e.g. a cva() result: button({ size })) add nothing.
 */
function collectClasses(n: N | null | undefined, out: Collected, conditional = false, inJoiner = false): void {
  if (!n) return;
  switch (n.type) {
    case 'StringLiteral':
      addTokens(out, splitClasses(n.value), conditional);
      break;
    case 'JSXExpressionContainer':
      collectClasses(n.expression, out, conditional, inJoiner);
      break;
    case 'TemplateLiteral':
      addTokens(out, templateTokens(n), conditional);
      break;
    case 'ConditionalExpression':
      collectClasses(n.consequent, out, true, inJoiner);
      collectClasses(n.alternate, out, true, inJoiner);
      break;
    case 'LogicalExpression':
      // `a && 'x'` / `a || 'x'`: the right side is conditional.
      collectClasses(n.left, out, conditional, inJoiner);
      collectClasses(n.right, out, true, inJoiner);
      break;
    case 'CallExpression': {
      const name = calleeName(n.callee);
      if (name && CLASS_JOINERS.has(name)) {
        for (const a of n.arguments as N[]) collectClasses(a, out, conditional, true);
      }
      break;
    }
    case 'ArrayExpression':
      if (inJoiner) for (const e of n.elements as (N | null)[]) collectClasses(e, out, conditional, true);
      break;
    case 'ObjectExpression':
      if (!inJoiner) break;
      for (const p of n.properties as N[]) {
        if (p.type !== 'ObjectProperty') continue;
        const name = keyName(p.key, p.computed);
        if (name) addTokens(out, splitClasses(name), true);
        else if (p.key.type === 'TemplateLiteral') addTokens(out, templateTokens(p.key), true);
      }
      break;
    case 'TSAsExpression':
    case 'TSSatisfiesExpression':
    case 'TSNonNullExpression':
    case 'ParenthesizedExpression':
      collectClasses(n.expression, out, conditional, inJoiner);
      break;
    default:
      break;
  }
}

function classesOf(n: N | null | undefined, inJoiner = false): Collected {
  const out: Collected = { all: [], always: [] };
  collectClasses(n, out, false, inJoiner);
  return { all: [...new Set(out.all)], always: [...new Set(out.always)] };
}

/** Each base / variant option / compound variant of a cva()/tv() call, as its own entry. */
function variantEntries(call: N, name: string): ElementClasses[] {
  const out: ElementClasses[] = [];
  const line = (n: N) => n.loc.start.line;
  const push = (variant: string, node: N | null | undefined, at: N) => {
    const c = classesOf(node, true);
    out.push({ component: null, element: name, variant, line: line(at), classes: c.all, always: c.always });
  };
  const [base, config] = call.arguments as N[];
  if (base && base.type !== 'ObjectExpression') push('base', base, base);
  const cfg = base?.type === 'ObjectExpression' ? base : config;
  if (cfg?.type !== 'ObjectExpression') return out;
  for (const prop of cfg.properties as N[]) {
    if (prop.type !== 'ObjectProperty') continue;
    const key = keyName(prop.key, prop.computed);
    if ((key === 'base' || key === 'class' || key === 'className') && base?.type === 'ObjectExpression') {
      push('base', prop.value, prop);
    } else if (key === 'variants' && prop.value.type === 'ObjectExpression') {
      for (const v of prop.value.properties as N[]) {
        const vName = v.type === 'ObjectProperty' ? keyName(v.key, v.computed) : null;
        if (!vName || v.value.type !== 'ObjectExpression') continue;
        for (const o of v.value.properties as N[]) {
          const oName = o.type === 'ObjectProperty' ? keyName(o.key, o.computed) : null;
          if (!oName) continue;
          // tv() allows { slotName: '...' } objects per option; read every string in it.
          const value = o.value.type === 'ObjectExpression'
            ? { type: 'ArrayExpression', elements: (o.value.properties as N[]).map((x) => x.value) }
            : o.value;
          push(`${vName}=${oName}`, value, o);
        }
      }
    } else if (key === 'compoundVariants' && prop.value.type === 'ArrayExpression') {
      (prop.value.elements as N[]).forEach((el, i) => {
        if (el?.type !== 'ObjectExpression') return;
        const cls = (el.properties as N[]).find(
          (x) => x.type === 'ObjectProperty' && ['class', 'className'].includes(keyName(x.key, x.computed) ?? ''),
        );
        if (cls) push(`compound #${i + 1}`, cls.value, el);
      });
    }
  }
  return out;
}

function extractElements(program: N, components: Component[]): ElementClasses[] {
  const owner = new Map<N, string>(components.map((c) => [c.node, c.name]));
  const out: ElementClasses[] = [];
  const walk = (n: N, component: string | null) => {
    const name = owner.get(n) ?? component;
    if (n.type === 'JSXOpeningElement') {
      const attr = (n.attributes as N[]).find(
        (a) =>
          a.type === 'JSXAttribute' &&
          (a.name.name === 'className' || a.name.name === 'class'),
      );
      const c = classesOf(attr?.value);
      out.push({
        component: name,
        element: jsxName(n.name),
        line: n.loc.start.line,
        classes: c.all,
        always: c.always,
      });
    }
    // const buttonVariants = cva('...', { variants: ... })
    if (
      n.type === 'VariableDeclarator' &&
      n.id.type === 'Identifier' &&
      n.init?.type === 'CallExpression' &&
      VARIANT_FACTORIES.has(calleeName(n.init.callee) ?? '')
    ) {
      out.push(...variantEntries(n.init, n.id.name));
    }
    for (const c of children(n)) walk(c, name);
  };
  walk(program, null);
  return out;
}

/** Longest common subsequence of two lists by key: matched index pairs. */
function lcsPairs<T>(a: T[], b: T[], key: (t: T) => string): [number, number][] {
  const m = a.length;
  const n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] =
        key(a[i]!) === key(b[j]!) ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (key(a[i]!) === key(b[j]!)) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

function makeChange(
  e: ElementClasses,
  kind: ClassChange['kind'],
  side: 'old' | 'new',
  added: string[],
  removed: string[],
  before: ElementClasses | null,
): ClassChange {
  const paired = kind === 'changed' ? pairReplacements(added, removed) : { replaced: [], added, removed };
  const newClasses = side === 'new' ? new Set(paired.added.concat(paired.replaced.map((r) => r.to))) : new Set<string>();
  // Report a conflict only if this change introduced one.
  const oldConflicts = new Set((before ? findConflicts(before.always) : []).map((g) => [...g].sort().join(' ')));
  const conflicts = side === 'new'
    ? findConflicts(e.always).filter((g) => g.some((c) => newClasses.has(c)) && !oldConflicts.has([...g].sort().join(' ')))
    : [];
  return {
    component: e.component,
    element: e.element,
    ...(e.variant ? { variant: e.variant } : {}),
    kind,
    line: e.line,
    side,
    added: paired.added,
    removed: paired.removed,
    replaced: paired.replaced,
    conflicts,
    arbitrary: e.classes.filter((c) => newClasses.has(c) && parseClass(c).arbitrary),
  };
}

function diffClasses(oldEls: ElementClasses[], newEls: ElementClasses[]): ClassChange[] {
  const groupKey = (e: ElementClasses) => (e.variant !== undefined ? `cva:${e.element}` : `jsx:${e.component ?? ''}`);
  const groups = new Set([...oldEls, ...newEls].map(groupKey));
  const changes: ClassChange[] = [];
  for (const g of groups) {
    const a = oldEls.filter((e) => groupKey(e) === g);
    const b = newEls.filter((e) => groupKey(e) === g);
    // JSX elements match in order by tag; cva entries by variant name.
    const pairs = g.startsWith('cva:')
      ? b.flatMap((e, j) => {
          const i = a.findIndex((x) => x.variant === e.variant);
          return i >= 0 ? [[i, j] as [number, number]] : [];
        })
      : lcsPairs(a, b, (e) => e.element);
    const matchedA = new Set(pairs.map(([i]) => i));
    const matchedB = new Set(pairs.map(([, j]) => j));
    for (const [i, j] of pairs) {
      const before = new Set(a[i]!.classes);
      const after = new Set(b[j]!.classes);
      const added = [...after].filter((c) => !before.has(c));
      const removed = [...before].filter((c) => !after.has(c));
      if (added.length || removed.length) changes.push(makeChange(b[j]!, 'changed', 'new', added, removed, a[i]!));
    }
    b.forEach((e, j) => {
      if (!matchedB.has(j) && e.classes.length) changes.push(makeChange(e, 'added', 'new', e.classes, [], null));
    });
    a.forEach((e, i) => {
      if (!matchedA.has(i) && e.classes.length) changes.push(makeChange(e, 'removed', 'old', [], e.classes, null));
    });
  }
  return changes.sort(byPosition);
}

/** New-side changes first, then by line. */
function byPosition(x: ClassChange, y: ClassChange): number {
  if (x.side === y.side) return x.line - y.line;
  return x.side === 'new' ? -1 : 1;
}

function diffComponents(before: Component[], after: Component[]): ComponentChange[] {
  const oldByName = new Map(before.map((c) => [c.name, c]));
  const newNames = new Set(after.map((c) => c.name));
  const out: ComponentChange[] = [];
  for (const c of after) {
    const prev = oldByName.get(c.name);
    if (!prev) {
      out.push({ name: c.name, status: 'added', line: c.line, props: c.props, propsAdded: c.props, propsRemoved: [] });
      continue;
    }
    const propsAdded = c.props.filter((p) => !prev.props.includes(p));
    const propsRemoved = prev.props.filter((p) => !c.props.includes(p));
    if (prev.text !== c.text || propsAdded.length || propsRemoved.length) {
      out.push({ name: c.name, status: 'modified', line: c.line, props: c.props, propsAdded, propsRemoved });
    }
  }
  for (const c of before) {
    if (!newNames.has(c.name)) {
      out.push({ name: c.name, status: 'removed', line: c.line, props: c.props, propsAdded: [], propsRemoved: c.props });
    }
  }
  return out;
}

/**
 * Compare two versions of a source file (null when the file does not exist on
 * that side). Returns null when there is nothing React- or class-related to show.
 */
export function analyzeFrontend(
  path: string,
  oldCode: string | null,
  newCode: string | null,
): FrontendInsights | null {
  if (!isFrontendFile(path)) return null;
  if ((oldCode?.length ?? 0) > MAX_SOURCE || (newCode?.length ?? 0) > MAX_SOURCE) {
    return { components: [], classChanges: [], error: 'File too large to analyse.' };
  }
  let before: { components: Component[]; elements: ElementClasses[] };
  let after: { components: Component[]; elements: ElementClasses[] };
  const analyse = (code: string | null) => {
    if (code === null) return { components: [], elements: [] };
    const program = parseSource(code, path);
    const components = extractComponents(program, code);
    return { components, elements: extractElements(program, components) };
  };
  try {
    before = analyse(oldCode);
    after = analyse(newCode);
  } catch (err) {
    return {
      components: [],
      classChanges: [],
      error: `Could not parse: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const components = diffComponents(before.components, after.components);
  const classChanges = diffClasses(before.elements, after.elements);
  if (!components.length && !classChanges.length) return null;
  return { components, classChanges };
}
