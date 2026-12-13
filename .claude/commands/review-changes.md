---
description: Explain your uncommitted changes in plain words and open them in thirdeye for review, or read the comments the reviewer sent back
allowed-tools: Bash(git status:*), Bash(git diff:*), Bash(git rev-parse:*), Bash(date:*), Bash(ls:*), Bash(rm -f:*), Bash(thirdeye:*), Bash(node:*), Read, Write
---

You wrote or changed code in this repository. The person who asked for it will now review it with thirdeye
(a review workbench) before committing. thirdeye adds no AI of its own, so **you** explain the changes.
This command handles both halves of the loop. Work out which half applies, then follow only that half.

## Step 0: clean up after a commit

Get the two file locations: `NOTES=$(git rev-parse --git-path thirdeye-notes.json)` and
`REVIEW=$(git rev-parse --git-path thirdeye-review.md)`. Run `git status --short -uall`. If it prints nothing, the work was committed: delete `$NOTES` and `$REVIEW`
(`rm -f`, only those two files, which are the old notes and comments for work that is now in a commit), tell the
reviewer there is nothing to review, and stop. Do not read the old comments.

## Which half?

Using `NOTES` and `REVIEW` from Step 0, run `ls -t "$REVIEW" "$NOTES"` (it lists the newest
file first, and complains about a missing one, which is fine).

- If `$REVIEW` is listed **first** (it exists and is newer than the notes, or the notes do not exist): the reviewer
  has sent comments you have not handled yet. Do **Part 2**.
- Otherwise: do **Part 1**.

## Part 1: explain the changes and open thirdeye

1. Find every change: `git status --short -uall` and `git diff --stat`. This includes new, untracked files.
   If there are no changes, say so and stop.
2. Read the changes (`git diff`, and the new files). Do not describe code you have not read.
3. Write `$NOTES` in exactly this shape (nothing else in the file):

   ```json
   {
     "version": 1,
     "writtenAt": "<UTC time from `date -u +%Y-%m-%dT%H:%M:%SZ`, taken right before you write the file>",
     "summary": "Two or three plain sentences: what this change does as a whole.",
     "files": {
       "path/relative/to/repo/root.ts": {
         "what": "One or two plain sentences: what changed in this file.",
         "why": "One sentence: why.",
         "unsure": "Anything you did not test, did not check, or are unsure about. Leave this out only if there is truly nothing.",
         "lines": [{ "line": 42, "note": "Only for a spot a reviewer should look at closely." }],
         "components": { "ComponentName": "React files only: what a user or the business sees differently because of this change." }
       }
     }
   }
   ```

   Rules for the notes:
   - **One entry for every changed file**, including new files. A missing entry is shown to the reviewer as "no note".
   - **Only files that are changed right now.** The file replaces the old one completely: never keep entries for files
     from an earlier change. thirdeye hides notes that are mostly about files outside the current change.
   - Write for someone who is not an expert in this part of the code: everyday words, no jargon, no code in the
     sentences, no markdown or HTML. Say what it does for the user or the developer, not how it is built.
   - Be honest. Say "not tested" when you did not run it. Never claim tests pass unless you ran them in this session.
     Put doubts, shortcuts and anything you guessed in `unsure`. A reviewer relies on this to know where to look.
   - `lines` are line numbers in the **new** version of the file. Use them sparingly.
   - For React files, add `components`: one entry per changed component, keyed by the component's name. Say what a
     user (or the business) sees or can do differently, in everyday words ("shoppers can now retry a failed payment"),
     not how it is built ("added a retry prop"). thirdeye already shows the code facts, so do not repeat them. If a
     change has no visible effect (a refactor), say that plainly.
   - Finish all your edits **before** writing the file: a note is marked "out of date" if its file is edited afterwards.
4. Start thirdeye in the background (use Bash with `run_in_background`), from the repository root:
   - `thirdeye` if it is installed. If the command is not found, do not try to download it: tell the reviewer to install it from https://github.com/madhankumar028/thirdeye (the README's Install section), then stop.
   - If this repository *is* thirdeye (it has `src/cli.ts`), run `node dist/cli.js` instead (build first with `npm run build` if `dist/` is missing).
   - thirdeye needs Node 20.19 or newer.
   Read its output for the address (it prints `open: http://127.0.0.1:<port>/`).
5. Tell the reviewer, briefly:
   - the address to open (if a built-in browser pane is available in this app, open it there);
   - to read the notes and flags, leave comments on lines, then click **Send to agent**;
   - to come back and run `/review-changes` again.
   Then stop. Do not keep working until they come back.

## Part 2: act on the reviewer's comments

1. Read `$REVIEW`. It lists numbered comments by file and line (line numbers are in the current
   version of each file, unless a comment says "removed line"). Its first line may carry a verdict
   (Comment, Approve or Request changes) and a summary: read that first.
2. Address each comment in order. If you disagree with one or cannot do it, do not silently skip it: say why.
3. Re-run whatever checks this project has (typecheck, tests) and report the real result, including failures.
4. Rewrite `$NOTES` for **all** files that are now changed (same format and rules as Part 1,
   fresh `writtenAt`, written after your last edit), and mention in each affected file's `what` or `unsure` what
   you changed because of the review.
5. Reply with a short note per comment number: what you changed, or why you did not. Then tell the reviewer to
   click **Refresh** in thirdeye and open the **Since last review** tab, which shows only what you just changed.
   If thirdeye is no longer running, start it again as in Part 1 step 4.

Never run `git commit`, `git push` or anything that changes git history in this command. The reviewer decides when to commit.
