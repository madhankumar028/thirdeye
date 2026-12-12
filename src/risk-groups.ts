import type { RiskFlag, Severity } from './types.js';

// Several flags of one rule in one file are one finding the reviewer should see once: eighteen
// "design token changed" rows in a stylesheet bury everything else. Shared with the UI.

export interface Placed {
  flag: RiskFlag;
  /** The file, or "" for a flag about the whole change. */
  path: string;
}

export type FlagEntry =
  | { kind: 'one'; item: Placed }
  | {
      kind: 'group';
      rule: string;
      path: string;
      severity: Severity;
      /** In line order. */
      items: Placed[];
      /** "18 design tokens changed". */
      title: string;
      /** The advice all of them share, or null when it differs between them. */
      advice: string | null;
    };

/** This many flags of one rule in one file become one row. */
export const MIN_GROUP = 3;

const LABELS: Record<string, string> = {
  'token-changed': 'design tokens changed',
  'token-drift': 'colours that are already design tokens',
  'debug-leftover': 'debug statements left in',
  'todo-added': 'new TODO / FIXME comments',
  'lint-suppress': 'lint rules switched off',
  'ts-suppress': 'type checks switched off',
  'nested-ternary': 'nested ternaries',
  'test-skipped': 'tests skipped or focused',
  'elided-code': 'placeholder comments',
  'stub-throw': 'unfinished stubs',
};

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

function groupTitle(rule: string, items: Placed[]): string {
  const label = LABELS[rule];
  if (label) return `${items.length} ${label}`;
  return `${items[0]!.flag.title} (+${items.length - 1} more like it)`;
}

/** Collapse runs of the same rule in the same file; everything else stays a single row, in the order given. */
export function groupFlags(items: Placed[]): FlagEntry[] {
  const buckets = new Map<string, Placed[]>();
  for (const it of items) {
    const key = `${it.path}\0${it.flag.rule}`;
    const list = buckets.get(key);
    if (list) list.push(it);
    else buckets.set(key, [it]);
  }
  const out: FlagEntry[] = [];
  const done = new Set<string>();
  for (const it of items) {
    const key = `${it.path}\0${it.flag.rule}`;
    const list = buckets.get(key)!;
    if (list.length < MIN_GROUP) {
      out.push({ kind: 'one', item: it });
      continue;
    }
    if (done.has(key)) continue;
    done.add(key);
    const sorted = [...list].sort((a, b) => a.flag.line - b.flag.line);
    const advices = new Set(sorted.map((x) => x.flag.advice));
    out.push({
      kind: 'group',
      rule: it.flag.rule,
      path: it.path,
      severity: sorted.map((x) => x.flag.severity).sort((a, b) => RANK[a] - RANK[b])[0]!,
      items: sorted,
      title: groupTitle(it.flag.rule, sorted),
      advice: advices.size === 1 ? sorted[0]!.flag.advice : null,
    });
  }
  // A group can be more severe than its first member was.
  return out.sort((a, b) => RANK[severityOf(a)] - RANK[severityOf(b)]);
}

const severityOf = (e: FlagEntry): Severity => (e.kind === 'one' ? e.item.flag.severity : e.severity);
