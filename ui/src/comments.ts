import { useEffect, useState } from 'react';
import type { DiffLine, DiffResponse } from '../../src/types';

export type Side = 'old' | 'new';

export interface ReviewComment {
  id: string;
  path: string;
  side: Side;
  line: number;
  /** The code on that line when the comment was written. */
  snippet: string;
  body: string;
  createdAt: string;
  /** Id of the "mark reviewed" snapshot this comment was part of; its line is relative to that snapshot. */
  round?: string;
  /** Set by the reviewer once the code under the comment is dealt with; left out of the exported prompt. */
  resolved?: boolean;
  /** Derived, never stored: the code on this line changed since the snapshot. */
  touched?: boolean;
}

/** A diff line is anchored on the new file unless it only exists in the old one. */
export function anchorOf(line: DiffLine): { side: Side; line: number } {
  return line.type === 'del'
    ? { side: 'old', line: line.oldNo ?? 0 }
    : { side: 'new', line: line.newNo ?? 0 };
}

export function anchorKey(path: string, side: Side, line: number): string {
  return `${path}\u0000${side}\u0000${line}`;
}

export function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Comments persist in localStorage per repository and base, so a reload keeps them. */
export function useStoredComments(storageKey: string | null) {
  const [comments, setComments] = useState<ReviewComment[]>([]);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);

  useEffect(() => {
    if (!storageKey) return;
    try {
      const raw = localStorage.getItem(storageKey);
      setComments(raw ? (JSON.parse(raw) as ReviewComment[]) : []);
    } catch {
      setComments([]);
    }
    setLoadedKey(storageKey);
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey || loadedKey !== storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(comments));
    } catch {
      /* storage full or unavailable: keep comments in memory only */
    }
  }, [comments, storageKey, loadedKey]);

  return [comments, setComments] as const;
}

/** Render every comment as one prompt a coding agent can act on. */
function describeScope(diff: DiffResponse): string {
  if (diff.pr) return `pull request #${diff.pr.number} ("${diff.pr.title}", \`${diff.pr.headRef}\` into \`${diff.pr.baseRef}\`)`;
  if (diff.base === 'working tree') return 'the uncommitted changes in the working tree';
  return `the changes on this branch compared with \`${diff.base}\``;
}

export function buildAgentPrompt(diff: DiffResponse, comments: ReviewComment[]): string {
  const fileOrder = new Map(diff.files.map((f, i) => [f.path, i]));
  const sorted = [...comments].sort(
    (a, b) =>
      (fileOrder.get(a.path) ?? 1e9) - (fileOrder.get(b.path) ?? 1e9) ||
      a.path.localeCompare(b.path) ||
      a.line - b.line ||
      (a.side === 'old' ? -1 : 1),
  );

  const scope = describeScope(diff);

  const out: string[] = [
    `I reviewed ${scope} in the \`${diff.repoName}\` repository. ` +
      `Please address each review comment below.`,
    '',
    'Line numbers refer to the current version of each file, except where a ' +
      'comment is marked "removed line", which refers to a line this change deleted.',
    '',
  ];

  let currentPath: string | null = null;
  let n = 0;
  for (const c of sorted) {
    if (c.path !== currentPath) {
      currentPath = c.path;
      out.push(`## ${c.path}`, '');
    }
    n++;
    const where = c.side === 'old' ? `Removed line ${c.line}` : `Line ${c.line}`;
    out.push(`${n}. ${where}:`);
    const fence = c.snippet.includes('```') ? '~~~' : '```';
    out.push(`   ${fence}`, `   ${c.snippet}`, `   ${fence}`);
    for (const l of c.body.trim().split('\n')) out.push(`   ${l}`);
    out.push('');
  }

  out.push(
    'When you are done, reply with a short note per comment number saying what you changed, ' +
      'or why you did not change anything.',
  );
  return out.join('\n');
}
