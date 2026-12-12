import type { ChecksResult, DiffResponse, FileDiff, Severity, TestsResult } from './types.js';

// One plain sentence or two per changed file, built from facts thirdeye already
// has. Fixed templates, no model: it only says what the diff and the React and
// Tailwind analysis show. Pure and free of Node imports, so the UI uses it too.

const count = (n: number, word: string, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`;

export function describeFile(f: FileDiff): string {
  if (f.binary) return 'A binary file changed.';
  const out: string[] = [];

  if (f.status === 'added') out.push(`New file, ${count(f.additions, 'line')}.`);
  else if (f.status === 'deleted') out.push(`File deleted, ${count(f.deletions, 'line')} removed.`);
  else if (f.status === 'renamed') {
    const from = f.oldPath ? ` from ${f.oldPath}` : '';
    out.push(
      f.additions || f.deletions
        ? `Renamed${from}, with ${count(f.additions, 'line')} added and ${count(f.deletions, 'line')} removed.`
        : `Renamed${from}, content unchanged.`,
    );
  } else out.push(`${count(f.additions, 'line')} added, ${count(f.deletions, 'line')} removed.`);

  const components = f.frontend?.components ?? [];
  for (const c of components.slice(0, 3)) {
    if (c.status === 'added') out.push(`New component ${c.name}.`);
    else if (c.status === 'removed') out.push(`Component ${c.name} removed.`);
    else {
      const props: string[] = [];
      if (c.propsAdded.length) props.push(`new ${c.propsAdded.length === 1 ? 'prop' : 'props'} ${c.propsAdded.join(', ')}`);
      if (c.propsRemoved.length) props.push(`removed ${c.propsRemoved.length === 1 ? 'prop' : 'props'} ${c.propsRemoved.join(', ')}`);
      out.push(props.length ? `${c.name}: ${props.join('; ')}.` : `Component ${c.name} changed.`);
    }
  }
  if (components.length > 3) out.push(`${count(components.length - 3, 'more component')} changed.`);

  let added = 0;
  let removed = 0;
  for (const c of f.frontend?.classChanges ?? []) {
    added += c.added.length;
    removed += c.removed.length;
  }
  if (added || removed) out.push(`Styling: ${count(added, 'Tailwind class', 'Tailwind classes')} added, ${removed} removed.`);

  return out.join(' ');
}

export interface UiChange {
  path: string;
  name: string;
  status: 'added' | 'removed' | 'modified';
  line: number;
  side: 'old' | 'new';
  /** What thirdeye can see changed, in plain words. The meaning for a user is not in here: only the author knows it. */
  facts: string;
  propsAdded: string[];
  propsRemoved: string[];
  /** Other files that mention this component (local reviews, changed or removed components only). */
  usedIn?: number;
  /** The change is only to class names. */
  styleOnly: boolean;
}

interface Style {
  added: number;
  removed: number;
  elements: number;
  line: number;
  side: 'old' | 'new';
}

const styleFacts = (s: Style) => `restyled: ${count(s.added, 'class', 'classes')} added, ${s.removed} removed`;
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** One entry per changed React component across the diff, with a plain sentence of the facts. */
export function uiChanges(files: FileDiff[]): UiChange[] {
  const out: UiChange[] = [];
  for (const f of files) {
    const fe = f.frontend;
    if (!fe || fe.error) continue;
    const style = new Map<string, Style>();
    for (const c of fe.classChanges) {
      if (!c.component) continue;
      const s = style.get(c.component) ?? { added: 0, removed: 0, elements: 0, line: c.line, side: c.side };
      s.added += c.added.length;
      s.removed += c.removed.length;
      s.elements += 1;
      style.set(c.component, s);
    }
    const seen = new Set<string>();
    for (const c of fe.components) {
      seen.add(c.name);
      const s = style.get(c.name);
      const parts: string[] = [];
      if (c.status === 'added') {
        parts.push(c.props.length ? `new component with ${count(c.props.length, 'prop')}: ${c.props.join(', ')}` : 'new component');
      } else if (c.status === 'removed') {
        parts.push('component removed');
      } else {
        if (c.propsAdded.length) parts.push(`new ${c.propsAdded.length === 1 ? 'prop' : 'props'} ${c.propsAdded.join(', ')}`);
        if (c.propsRemoved.length) parts.push(`removed ${c.propsRemoved.length === 1 ? 'prop' : 'props'} ${c.propsRemoved.join(', ')}`);
        if (s && (s.added || s.removed)) parts.push(styleFacts(s));
        if (!parts.length) parts.push('code inside it changed');
      }
      out.push({
        path: f.path, name: c.name, status: c.status, line: c.line, side: c.status === 'removed' ? 'old' : 'new',
        facts: `${capital(parts.join('; '))}.`,
        propsAdded: c.status === 'modified' ? c.propsAdded : [], propsRemoved: c.status === 'modified' ? c.propsRemoved : [],
        ...(c.usedIn !== undefined ? { usedIn: c.usedIn } : {}), styleOnly: false,
      });
    }
    // A component whose only change is its styling does not appear in the component list.
    for (const [name, s] of style) {
      if (seen.has(name) || !(s.added || s.removed)) continue;
      out.push({ path: f.path, name, status: 'modified', line: s.line, side: s.side, facts: `${capital(styleFacts(s))}.`, propsAdded: [], propsRemoved: [], styleOnly: true });
    }
  }
  return out;
}

export interface UiCheck {
  severity: 'high' | 'medium';
  text: string;
  path: string;
  line: number;
  side: 'old' | 'new';
}

export interface UiOverview {
  headline: string;
  /** Places where a change to a component can break the code that uses it. */
  checks: UiCheck[];
  /** Existing components that changed, the ones that touch their props first. */
  changed: UiChange[];
  /** New components, grouped by the file they live in. */
  added: { path: string; names: string[] }[];
  removed: UiChange[];
}

const files = (n: number) => `${n} other ${n === 1 ? 'file' : 'files'}`;
const list = (names: string[]) => names.join(', ');

/** The change at component level: what it adds, which existing components it changes, and what could break. */
export function uiOverview(all: FileDiff[]): UiOverview {
  const changes = uiChanges(all);
  const added = changes.filter((c) => c.status === 'added');
  const removed = changes.filter((c) => c.status === 'removed');
  const changed = changes
    .filter((c) => c.status === 'modified')
    .sort((a, b) => Number(b.propsAdded.length + b.propsRemoved.length > 0) - Number(a.propsAdded.length + a.propsRemoved.length > 0) || (b.usedIn ?? 0) - (a.usedIn ?? 0));

  const groups = new Map<string, string[]>();
  for (const c of added) groups.set(c.path, [...(groups.get(c.path) ?? []), c.name]);

  const checks: UiCheck[] = [];
  for (const c of removed) {
    if (c.usedIn) checks.push({ severity: 'high', text: `${c.name} was removed but ${files(c.usedIn)} still ${c.usedIn === 1 ? 'mentions' : 'mention'} it.`, path: c.path, line: c.line, side: c.side });
  }
  for (const c of changed) {
    if (!c.usedIn) continue;
    const required = c.propsAdded.filter((p) => !p.endsWith('?'));
    if (required.length) {
      checks.push({ severity: 'medium', text: `${c.name} now requires ${required.length === 1 ? 'prop' : 'props'} ${list(required)}; ${files(c.usedIn)} use it. Check each one passes ${required.length === 1 ? 'it' : 'them'}.`, path: c.path, line: c.line, side: c.side });
    }
    if (c.propsRemoved.length) {
      checks.push({ severity: 'medium', text: `${c.name} lost ${c.propsRemoved.length === 1 ? 'prop' : 'props'} ${list(c.propsRemoved)}; ${files(c.usedIn)} use it. Check none still pass ${c.propsRemoved.length === 1 ? 'it' : 'them'}.`, path: c.path, line: c.line, side: c.side });
    }
  }
  checks.sort((a, b) => Number(b.severity === 'high') - Number(a.severity === 'high'));

  const touchProps = changed.filter((c) => c.propsAdded.length + c.propsRemoved.length > 0).length;
  const restyled = changed.filter((c) => c.styleOnly || /restyled/.test(c.facts)).length;
  const detail = [touchProps && `${touchProps} with new or removed props`, restyled && `${restyled} restyled`].filter(Boolean);
  const bits = [
    added.length && `adds ${count(added.length, 'new component')} in ${count(groups.size, 'file')}`,
    changed.length && `changes ${count(changed.length, 'existing component')}${detail.length ? ` (${detail.join(', ')})` : ''}`,
    removed.length && `removes ${count(removed.length, 'component')}`,
  ].filter(Boolean);
  const headline = bits.length ? `${capital(bits.join(', '))}.` : '';

  return { headline, checks, changed, added: [...groups].map(([path, names]) => ({ path, names })), removed };
}

// ---- the one-line verdict at the top of a review ------------------------------------------------------------

export type VerdictTone = 'attention' | 'look' | 'quiet';

export interface Verdict {
  tone: VerdictTone;
  headline: string;
  /** Short facts, most important first, e.g. "2 high flags". */
  parts: string[];
}

/** What a diff and thirdeye's own results add up to. Counts only: it never says a change is correct. */
export function reviewVerdict(diff: DiffResponse, tests: TestsResult | null, checks: ChecksResult | null): Verdict {
  const flags = [...(diff.risks ?? []), ...diff.files.flatMap((f) => f.risks ?? [])];
  const security = diff.files.flatMap((f) => f.security ?? []);
  const count = (list: { severity: Severity }[], s: Severity) => list.filter((x) => x.severity === s).length;
  const parts: string[] = [];
  let attention = false;

  const high = count(flags, 'high');
  const medium = count(flags, 'medium');
  const low = count(flags, 'low');
  if (high) parts.push(`${high} high flag${high === 1 ? '' : 's'}`);
  if (medium) parts.push(`${medium} medium flag${medium === 1 ? '' : 's'}`);
  if (low) parts.push(`${low} low flag${low === 1 ? '' : 's'}`);
  if (security.length) parts.push(`${security.length} security finding${security.length === 1 ? '' : 's'}`);
  attention = high > 0 || count(security, 'high') > 0;

  const test = testPart(tests);
  if (test) {
    parts.unshift(test.text);
    attention = attention || test.bad;
  }
  if (checks?.status === 'done' && checks.problems.length) {
    parts.push(`${checks.problems.length} new type/lint problem${checks.problems.length === 1 ? '' : 's'}`);
    attention = true;
  }

  const anything = flags.length + security.length > 0;
  if (attention) return { tone: 'attention', headline: 'Look at these first', parts };
  if (anything || parts.length) return { tone: 'look', headline: 'Worth a look', parts };
  return { tone: 'quiet', headline: 'Nothing flagged', parts: ['fixed rules only: not a proof the change is correct'] };
}

function testPart(tests: TestsResult | null): { text: string; bad: boolean } | null {
  if (!tests || tests.status === 'disabled') return null;
  if (tests.status === 'running') return { text: 'tests running', bad: false };
  const t = tests.tests;
  if (t.status === 'failed') return { text: 'tests could not run', bad: false };
  if (t.verdict === 'regression') return { text: `${t.newlyFailing.length} test${t.newlyFailing.length === 1 ? '' : 's'} newly failing`, bad: true };
  if (t.verdict === 'unnamed') return { text: 'tests newly failing', bad: true };
  if (t.verdict === 'flaky') return { text: `${t.flaky.length} flaky test${t.flaky.length === 1 ? '' : 's'}`, bad: false };
  if (t.verdict === 'already-failing') return { text: 'tests already failing on the base', bad: false };
  return { text: 'tests pass', bad: false };
}
