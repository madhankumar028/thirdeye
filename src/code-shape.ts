import { children, parseSource, type AstNode } from './frontend.js';
import type { FileDiff, RiskFlag } from './types.js';

// Rules about the shape of the code a change leaves behind: files and functions that grew too big to review
// in one piece, and nested ternaries. AI assistants tend to keep adding to one file or one component.
// Fixed thresholds on a parsed syntax tree, no model. A rule only fires where the change added a line.

export const MAX_FILE_LINES = 800;
export const MAX_FUNCTION_LINES = 150;
const MAX_PARSE_BYTES = 1024 * 1024;
const MIN_ADDED_TO_BIG_FILE = 30;

const FUNCTIONS = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression', 'ObjectMethod', 'ClassMethod', 'ClassPrivateMethod']);

const startLine = (n: AstNode): number => n.loc?.start.line ?? 0;
const endLine = (n: AstNode): number => n.loc?.end.line ?? 0;
const isTernary = (n: AstNode | null | undefined): boolean => n?.type === 'ConditionalExpression';

/** Added lines of the new file, by line number, for a file that has already been scanned. */
export function shapeFlags(file: FileDiff, code: string, added: Map<number, string>): RiskFlag[] {
  if (!added.size) return [];
  const flags: RiskFlag[] = [];
  const first = Math.min(...added.keys());
  const firstAddedIn = (from: number, to: number): number | null => {
    let best: number | null = null;
    for (const n of added.keys()) if (n >= from && n <= to && (best === null || n < best)) best = n;
    return best;
  };

  const total = code.split('\n').length - (code.endsWith('\n') ? 1 : 0);
  if (total > MAX_FILE_LINES && (file.status === 'added' || file.additions >= MIN_ADDED_TO_BIG_FILE)) {
    flags.push({
      rule: 'long-file',
      title: `File is now ${total} lines long`,
      severity: 'low',
      line: first,
      snippet: file.path,
      advice: `Files over ${MAX_FILE_LINES} lines are hard to review and to change safely. Consider splitting it by responsibility (hooks, helpers, sub-components) before it grows further.`,
    });
  }

  if (code.length > MAX_PARSE_BYTES) return flags;
  let program: AstNode;
  try {
    program = parseSource(code, file.path);
  } catch {
    return flags;
  }

  const visit = (node: AstNode, hint: string | null, branchOfTernary: boolean, inLong = false): void => {
    if (FUNCTIONS.has(node.type)) {
      const name: string | null = node.id?.name ?? node.key?.name ?? hint;
      const lines = endLine(node) - startLine(node) + 1;
      const touched = firstAddedIn(startLine(node), endLine(node));
      let nowInLong = inLong;
      if (!inLong && lines >= MAX_FUNCTION_LINES && touched !== null) {
        nowInLong = true;
        flags.push({
          rule: 'long-function',
          title: `${name ? `${name} is` : 'A function is'} ${lines} lines long`,
          severity: 'low',
          line: startLine(node),
          snippet: name ?? file.path,
          advice: `Functions and components over ${MAX_FUNCTION_LINES} lines do too much to review as one unit. Consider extracting hooks, helpers or smaller components.`,
        });
      }
      // A function inside a flagged one is part of the same problem, but its ternaries are still checked.
      for (const c of children(node)) visit(c, name, false, nowInLong);
      return;
    }
    if (isTernary(node)) {
      if (!branchOfTernary && (isTernary(node.consequent) || isTernary(node.alternate))) {
        const touched = firstAddedIn(startLine(node), endLine(node));
        if (touched !== null) {
          flags.push({
            rule: 'nested-ternary',
            title: 'Nested ternary',
            severity: 'low',
            line: startLine(node) === touched || added.has(startLine(node)) ? startLine(node) : touched,
            snippet: (added.get(touched) ?? '').trim().slice(0, 200),
            advice: 'A ternary inside a ternary is hard to read. Use if/else, an early return, a lookup object, or a small helper function.',
          });
        }
      }
      visit(node.test, hint, false, inLong);
      visit(node.consequent, hint, true, inLong);
      visit(node.alternate, hint, true, inLong);
      return;
    }
    let nextHint = hint;
    if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') nextHint = node.id.name;
    for (const c of children(node)) visit(c, nextHint, false, inLong);
  };
  visit(program, null, false);
  return flags;
}
