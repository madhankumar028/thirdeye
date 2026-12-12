import { useMemo, useState } from 'react';
import type { DiffResponse, SinceResponse } from '../../../src/types';
import { mapLine } from '../../../src/line-map';
import { anchorKey, newId, useStoredComments, type ReviewComment, type Side } from '../comments';

export interface Draft {
  path: string;
  side: Side;
  line: number;
  snippet: string;
}

type Since = Extract<SinceResponse, { status: 'ready' }>;

function groupByAnchor(list: ReviewComment[], newSideOnly = false) {
  const map = new Map<string, ReviewComment[]>();
  for (const c of list) {
    if (newSideOnly && c.side !== 'new') continue;
    const k = anchorKey(c.path, c.side, c.line);
    map.set(k, [...(map.get(k) ?? []), c]);
  }
  return map;
}

/** The review's comments: stored per diff, carried through "since last review" changes, and edited from the diff. */
export function useReviewComments(diff: DiffResponse | null, since: Since | null, sinceByPath: Map<string, Since['files'][number]>) {
  const storageKey = diff ? `thirdeye:comments:${diff.repoRoot}:${diff.base}` : null;
  const [storedComments, setComments] = useStoredComments(storageKey);
  const [draft, setDraft] = useState<Draft | null>(null);

  // Comments from the last round follow their code: the line is mapped through what changed since.
  const allComments = useMemo<ReviewComment[]>(
    () =>
      storedComments.map((c) => {
        if (!since || c.round !== since.checkpointId || c.side !== 'new') return c;
        const m = mapLine(sinceByPath.get(c.path), c.line);
        return { ...c, line: m.line, touched: m.touched };
      }),
    [storedComments, since, sinceByPath],
  );
  // Resolved comments stay visible but are not counted or exported.
  const comments = useMemo(() => allComments.filter((c) => !c.resolved), [allComments]);

  const commentsByAnchor = useMemo(() => groupByAnchor(comments), [comments]);
  // In the since view only new-side comments line up with the lines on screen.
  const sinceAnchors = useMemo(() => groupByAnchor(allComments, true), [allComments]);

  const commentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) map.set(c.path, (map.get(c.path) ?? 0) + 1);
    return map;
  }, [comments]);

  // Comments whose file is no longer in the diff are still exported, so nothing is lost.
  const orphaned = useMemo(() => {
    const paths = new Set(diff?.files.map((f) => f.path));
    return comments.filter((c) => !paths.has(c.path)).length;
  }, [comments, diff]);

  const handlers = {
    commentsByAnchor,
    draftKey: draft ? anchorKey(draft.path, draft.side, draft.line) : null,
    openDraft: (path: string, side: Side, line: number, snippet: string) => setDraft({ path, side, line, snippet }),
    cancelDraft: () => setDraft(null),
    saveDraft: (body: string) => {
      if (!draft) return;
      setComments((prev) => [...prev, { id: newId(), ...draft, body, createdAt: new Date().toISOString() }]);
      setDraft(null);
    },
    updateComment: (id: string, body: string) => setComments((prev) => prev.map((c) => (c.id === id ? { ...c, body } : c))),
    deleteComment: (id: string) => setComments((prev) => prev.filter((c) => c.id !== id)),
    toggleResolved: (id: string) =>
      setComments((prev) => prev.map((c) => (c.id === id ? { ...c, resolved: !c.resolved } : c))),
  };

  return { allComments, comments, setComments, commentCounts, orphaned, handlers, sinceHandlers: { ...handlers, commentsByAnchor: sinceAnchors } };
}

export type CommentsHandlers = ReturnType<typeof useReviewComments>['handlers'];
