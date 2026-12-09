// Just enough Tailwind knowledge to tell when two classes set the same CSS
// property: `md:p-4` → `md:p-6` is one change, and `p-2 p-4` is a conflict.

export interface ParsedClass {
  raw: string;
  /** Breakpoint/state prefix, e.g. "md:hover:" ("" for none). */
  variant: string;
  /** The utility without variant, "!" or leading "-", e.g. "p-4". */
  utility: string;
  /** Property group: classes in the same group and variant override each other. */
  group: string | null;
  arbitrary: boolean;
}

/** Split on ":" outside [] and (), so `[&>*]:p-2` and `bg-[url(a:b)]` stay whole. */
function splitVariants(cls: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of cls) {
    if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ':' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else cur += ch;
  }
  parts.push(cur);
  return parts;
}

const COLOR_NAME =
  /^(inherit|current|transparent|black|white|(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})(\/\d+|\/\[[^\]]+\])?$/;
const ARBITRARY_COLOR = /^\[(#|rgb|hsl|oklch|oklab|color:|var\(--color)/;
const SIZE_WORD = /^(xs|sm|base|md|lg|xl|\dxl|none|full|inner|DEFAULT)$/;

function isColor(value: string): boolean {
  return COLOR_NAME.test(value) || ARBITRARY_COLOR.test(value);
}

// Standalone keywords → group.
const KEYWORDS: Record<string, string> = {};
const kw = (group: string, words: string) => {
  for (const w of words.split(' ')) KEYWORDS[w] = group;
};
kw('display', 'block inline-block inline flex inline-flex grid inline-grid table table-row table-cell contents flow-root list-item hidden');
kw('position', 'static fixed absolute relative sticky');
kw('visibility', 'visible invisible collapse');
kw('font-style', 'italic not-italic');
kw('text-transform', 'uppercase lowercase capitalize normal-case');
kw('text-decoration', 'underline overline line-through no-underline');
kw('text-overflow', 'truncate text-ellipsis text-clip');
kw('isolation', 'isolate isolation-auto');

// Prefix families whose value decides the property: [prefix, test(value) → group suffix].
type Rule = [string, (v: string) => string];
const byValue: Rule[] = [
  ['text', (v) => (isColor(v) ? 'color' : /^(left|center|right|justify|start|end)$/.test(v) ? 'align' : /^(wrap|nowrap|balance|pretty)$/.test(v) ? 'wrap' : v.startsWith('[') ? 'size' : SIZE_WORD.test(v) ? 'size' : 'other')],
  ['font', (v) => (/^(thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\])$/.test(v) ? 'weight' : 'family')],
  ['bg', (v) => (isColor(v) ? 'color' : /^(fixed|local|scroll)$/.test(v) ? 'attachment' : /^(auto|cover|contain)$/.test(v) ? 'size' : /^(repeat|no-repeat|repeat-x|repeat-y|repeat-round|repeat-space)$/.test(v) ? 'repeat' : /^(bottom|center|left|left-bottom|left-top|right|right-bottom|right-top|top)$/.test(v) ? 'position' : /^(none|gradient-to-|linear-|radial|conic)/.test(v) ? 'image' : 'other')],
  ['border', (v) => (isColor(v) ? 'color' : /^(solid|dashed|dotted|double|hidden|none)$/.test(v) ? 'style' : /^(\d+|\[\d+px\])$/.test(v) ? 'width' : /^(collapse|separate)$/.test(v) ? 'collapse' : 'other')],
  ['ring', (v) => (isColor(v) ? 'color' : /^(\d+|inset|\[\d+px\])$/.test(v) ? 'width' : 'other')],
  ['outline', (v) => (isColor(v) ? 'color' : /^\d+$/.test(v) ? 'width' : 'style')],
  ['shadow', (v) => (isColor(v) ? 'color' : 'size')],
  ['decoration', (v) => (isColor(v) ? 'color' : /^\d+$/.test(v) ? 'thickness' : 'style')],
  ['divide', (v) => (isColor(v) ? 'color' : 'width')],
  ['stroke', (v) => (isColor(v) ? 'color' : 'width')],
  ['flex', (v) => (/^(row|row-reverse|col|col-reverse)$/.test(v) ? 'direction' : /^(wrap|wrap-reverse|nowrap)$/.test(v) ? 'wrap' : 'grow-shrink')],
];

// Prefixes where any value sets the same property (longest first when matching).
const SIMPLE = [
  'p', 'px', 'py', 'pt', 'pr', 'pb', 'pl', 'ps', 'pe',
  'm', 'mx', 'my', 'mt', 'mr', 'mb', 'ml', 'ms', 'me',
  'gap', 'gap-x', 'gap-y', 'space-x', 'space-y',
  'w', 'h', 'size', 'min-w', 'min-h', 'max-w', 'max-h',
  'inset', 'inset-x', 'inset-y', 'top', 'right', 'bottom', 'left', 'start', 'end', 'z',
  'rounded', 'rounded-t', 'rounded-r', 'rounded-b', 'rounded-l', 'rounded-tl', 'rounded-tr', 'rounded-br', 'rounded-bl', 'rounded-s', 'rounded-e',
  'border-t', 'border-r', 'border-b', 'border-l', 'border-x', 'border-y',
  'leading', 'tracking', 'opacity', 'order', 'basis', 'grow', 'shrink',
  'items', 'justify', 'content', 'self', 'place-items', 'place-content', 'place-self', 'justify-items', 'justify-self',
  'grid-cols', 'grid-rows', 'col-span', 'row-span', 'col-start', 'col-end', 'row-start', 'row-end', 'grid-flow', 'auto-cols', 'auto-rows',
  'overflow', 'overflow-x', 'overflow-y', 'overscroll', 'object', 'aspect', 'columns',
  'cursor', 'pointer-events', 'select', 'resize', 'whitespace', 'break', 'align', 'list',
  'duration', 'delay', 'ease', 'transition', 'animate', 'scale', 'scale-x', 'scale-y', 'rotate', 'translate-x', 'translate-y', 'skew-x', 'skew-y', 'origin',
  'blur', 'brightness', 'contrast', 'grayscale', 'invert', 'saturate', 'sepia', 'drop-shadow', 'backdrop-blur',
  'fill', 'line-clamp', 'indent', 'underline-offset', 'ring-offset', 'outline-offset', 'from', 'via', 'to', 'accent', 'caret',
].sort((a, b) => b.length - a.length);

function groupOf(utility: string): string | null {
  if (KEYWORDS[utility]) return KEYWORDS[utility]!;
  // Bare forms: "border", "rounded", "shadow", "ring", "grow", "transition".
  if (/^(border|rounded|shadow|ring|outline|grow|shrink|transition|flex|grid)$/.test(utility)) {
    if (utility === 'border') return 'border-width';
    if (utility === 'flex' || utility === 'grid') return 'display';
    if (utility === 'outline') return 'outline-style';
    return utility === 'rounded' ? 'rounded' : `${utility}${utility === 'shadow' || utility === 'ring' ? '-size' : ''}`;
  }
  for (const prefix of SIMPLE) {
    if (utility.startsWith(`${prefix}-`)) {
      // "border-t-red-500" is a colour, not a width.
      if (prefix.startsWith('border-') && isColor(utility.slice(prefix.length + 1))) return `${prefix}-color`;
      return prefix;
    }
  }
  for (const [prefix, test] of byValue) {
    if (utility.startsWith(`${prefix}-`)) {
      const value = utility.slice(prefix.length + 1);
      const kind = test(value);
      return kind === 'other' ? null : `${prefix}-${kind}`;
    }
  }
  return null;
}

export function parseClass(raw: string): ParsedClass {
  const parts = splitVariants(raw);
  let utility = parts.pop() ?? raw;
  const variant = parts.length ? `${parts.join(':')}:` : '';
  utility = utility.replace(/^!/, '').replace(/!$/, '').replace(/^-/, '');
  return {
    raw,
    variant,
    utility,
    group: groupOf(utility),
    arbitrary: /\[[^\]]+\]/.test(utility) && !utility.startsWith('['),
  };
}

/** Pair removed and added classes that set the same property under the same variant. */
export function pairReplacements(added: string[], removed: string[]) {
  const replaced: { from: string; to: string }[] = [];
  const left = [...removed];
  const unpairedAdded: string[] = [];
  for (const a of added) {
    const pa = parseClass(a);
    const i = pa.group
      ? left.findIndex((r) => {
          const pr = parseClass(r);
          return pr.group === pa.group && pr.variant === pa.variant;
        })
      : -1;
    if (i >= 0) {
      replaced.push({ from: left[i]!, to: a });
      left.splice(i, 1);
    } else unpairedAdded.push(a);
  }
  return { replaced, added: unpairedAdded, removed: left };
}

/** Groups of classes that override each other (same property and variant). */
export function findConflicts(classes: string[]): string[][] {
  const byKey = new Map<string, string[]>();
  for (const c of classes) {
    const p = parseClass(c);
    if (!p.group) continue;
    const key = `${p.variant}|${p.group}`;
    byKey.set(key, [...(byKey.get(key) ?? []), c]);
  }
  return [...byKey.values()].filter((list) => new Set(list).size > 1);
}
