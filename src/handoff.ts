import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { git } from './git.js';

// "Send to agent": the review prompt goes to a file inside .git, where an agent
// working in the same repository (Claude Code's /thirdeye-review) can read it
// without the reviewer copying and pasting. This is the only file thirdeye
// writes into a repository. It is one fixed path inside .git: never the working
// tree, never a ref.

export const REVIEW_FILE = 'thirdeye-review.md';
export const MAX_REVIEW_BYTES = 512 * 1024;

export class HandoffError extends Error {}

export async function reviewPath(root: string): Promise<string> {
  const rel = (await git(root, ['rev-parse', '--git-path', REVIEW_FILE]).catch(() => '')).trim();
  if (!rel) throw new HandoffError('Could not find this repository\'s .git directory.');
  return isAbsolute(rel) ? rel : join(root, rel);
}

/** Write the prompt where the agent looks for it. Returns the path and size. */
export async function writeReview(root: string, prompt: unknown, now: Date = new Date()): Promise<{ path: string; bytes: number }> {
  if (typeof prompt !== 'string' || !prompt.trim()) throw new HandoffError('There is no review to send.');
  const text = `<!-- thirdeye review, written ${now.toISOString()} -->\n${prompt.trim()}\n`;
  const bytes = Buffer.byteLength(text);
  if (bytes > MAX_REVIEW_BYTES) throw new HandoffError('The review is larger than 512 KB.');
  const path = await reviewPath(root);
  await writeFile(path, text, 'utf8');
  return { path, bytes };
}
