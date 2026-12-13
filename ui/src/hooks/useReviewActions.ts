import { useState } from 'react';
import type { DiffResponse } from '../../../src/types';
import { postCheckpoint, postReview } from '../api';
import { buildAgentPrompt, type ReviewComment } from '../comments';
import { VERDICT_LABEL, type ReviewDraft } from '../components/ReviewMenu';

const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Put the verdict and summary from "Review changes" ahead of the comments. */
export function withReview(prompt: string, r: ReviewDraft, testNote = ''): string {
  const body = testNote ? `${testNote}\n${prompt}` : prompt;
  if (r.verdict === 'comment' && !r.summary) return body;
  return `Review verdict: ${VERDICT_LABEL[r.verdict]}\n${r.summary ? `${r.summary}\n` : ''}\n${body}`;
}

interface Options {
  diff: DiffResponse | null;
  comments: ReviewComment[];
  allComments: ReviewComment[];
  setComments: (update: (prev: ReviewComment[]) => ReviewComment[]) => void;
  review: ReviewDraft;
  /** What the test run found, for the agent (empty when there is nothing to say). */
  testNote: string;
  reload: () => Promise<void>;
  showAll: () => void;
}

/** "Mark reviewed" and "Send to agent", and the notice that tells the reviewer what happened. */
export function useReviewActions({ diff, comments, allComments, setComments, review, testNote, reload, showAll }: Options) {
  const [notice, setNotice] = useState<string | null>(null);

  /** Snapshot the code as reviewed; comments adopt the snapshot so their lines stay put in the next round. */
  const markReviewed = async (message?: string) => {
    try {
      const cp = await postCheckpoint();
      if (cp.stale) {
        setNotice('The code changed after this page loaded, so it was refreshed. Check the new diff, then mark it reviewed again.');
        await reload();
        return;
      }
      const effective = new Map(allComments.map((c) => [c.id, c.line]));
      setComments((prev) => prev.map((c) => ({ ...c, line: effective.get(c.id) ?? c.line, round: cp.id })));
      showAll();
      setNotice(message ?? 'Marked reviewed. After the code changes, refresh and open "Since last review".');
      await reload();
    } catch (e) {
      setNotice(`Could not mark reviewed: ${messageOf(e)}`);
    }
  };

  /** Write the review where the agent in this repository will find it, then mark the code reviewed. */
  const sendToAgent = async () => {
    if (!diff) return;
    try {
      await postReview(withReview(buildAgentPrompt(diff, comments), review, testNote));
      const n = comments.length;
      await markReviewed(
        `Saved ${n} comment${n === 1 ? '' : 's'} to .git/thirdeye-review.md. The agent has not seen them yet: in Claude Code, in this repository, run /thirdeye-review. Refresh afterwards to see what changed.`,
      );
    } catch (e) {
      setNotice(`Could not save your comments for the agent: ${messageOf(e)}`);
    }
  };

  return { notice, dismissNotice: () => setNotice(null), markReviewed, sendToAgent };
}
