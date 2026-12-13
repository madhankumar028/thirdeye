# Thirdeye: project context for Claude Code

## What we are building

**Thirdeye** is a lightweight, fast review workbench for humans reviewing AI-generated code. It is a side project, not a startup.

Why: AI now writes a lot of code, and many developers also use AI to review it, so the human check gets thin. Thirdeye makes the human's own review faster and more reliable. AI can assist inside the tool (summaries, risk flags), but the human stays the decider.

Inspiration: px0.ai (open source, MIT, single Go binary, browser-based review workbench by Arpit Bhayani). Do not copy it. Differentiate.

## Two angles (both chosen)

1. **Frontend-first review (main angle).** Beyond line diffs, show:
   - changed React components and added/removed props
   - Tailwind class diffs (added/removed classes per element)
   - later: bundle-size delta (reuse ideas from RouteWeight) and design-token drift (reuse ideas from TokenGuard)
2. **Mobile-first UI (bonus).** Responsive layout that works well on a phone over Tailscale: swipe between files, bottom action bar, large tap targets.

Possible later: "send comments to agent" export, which turns inline comments into a structured prompt for Claude Code or Codex.

## Decisions already made

- Language: TypeScript end to end.
- Backend: Node or Bun, shelling out to `git` (and `gh` later for PR URLs). Prefer a plain HTTP server with no heavy framework.
- Single binary later via `bun build --compile`. Use `npx` for trying it first.
- UI: React + Vite. Avoid Monaco (too heavy; the goal is low memory). Use a lightweight diff rendering approach.
- Parsing components and props: `ts-morph` or Babel.
- Scope for v1: local repos only. GitHub PR URLs come later.
- Positioning (decided 2026-12-09): thirdeye is the review layer for frontend code that AI assistants (Cursor, Gemini Code Assist, Claude Code) write. It does not compete with them as an editor or code generator. Don't propose features that turn it into one; stick to the roadmap below.
- Scope (decided 2026-12-12): for now thirdeye serves one person: the developer who had an AI assistant write code and reviews it before committing. Features are judged by whether they help that person review their own AI-assisted work, ideally from inside the session where the code was generated. Reviewing a teammate's pull request is not the focus: PR mode stays as built and working, but gets no new work until the owner says otherwise. Don't propose PR-review features, team workflows or posting to GitHub.
- Name: **thirdeye**, final. Always call it thirdeye; do not suggest other names. Tagline idea: "see what the AI missed". The npm package is `@madhankumar028/thirdeye` and the command is `thirdeye`.

## Current state (updated 2026-12-12)

- npm: `thirdeye` returns 404, but `third-eye` exists and npm blocks names that differ only by punctuation. Package name is **`@madhankumar028/thirdeye`**; the bin is still `thirdeye`. Domain availability not checked.
- Repo: `madhankumar028/thirdeye`, default branch `main`.
- Weekends 1, 2 and 3 are built and tested (see README), plus a Weekend 4: Tailwind-aware class diff (replacements, variant groups, conflicts, arbitrary values, cva()/tv()) and OWASP Top 10 risk flags on added lines. Desktop UI follows GitHub's Files changed look (Primer colours, file tree, Viewed, Review changes menu that stays local). AI review flags (`ai-risks.ts`) and the since-last-review loop (Mark reviewed, Since last review tab, comments that follow their code, Resolve) are built; the since view is desktop only. Weekend 5 adds type and lint checks: the project's own `tsc` and ESLint run on base and change, and only new problems are shown. Weekend 3 is not yet tested on a real phone over Tailscale; that needs the owner's devices. The "send comments to agent" export was pulled forward from Later into Weekend 1. Phones (under 768px) get one page at a time (overview, then one file per page) with swipe, a bottom action bar and `--host tailscale`; tablets and desktops keep all files stacked.
- Code map: `src/cli.ts` (bin), `src/git.ts` (runs git), `src/diff-parser.ts` (unified diff → files/hunks), `src/frontend.ts` (React components, props and class diffs via `@babel/parser`), `src/tailwind.ts` (class → variant + property group), `src/security.ts` (OWASP rules on added lines; secrets masked), `src/ai-risks.ts` (fixed rules for AI-code mistakes: invented packages, dropped or skipped tests, placeholder comments, silenced checks; flags only, no model), `src/tokens.ts` (design-token drift, called from `ai-risks.ts`; the loader `loadTokens` is in `git.ts`), `src/code-shape.ts` (called from `ai-risks.ts`: files over 800 lines, functions or components over 150 lines and nested ternaries, found on a Babel syntax tree and only where the change added a line), `src/since.ts` + `src/line-map.ts` ("since last review": in-memory snapshot of the changed files, compared with now; `mapLine` carries comment lines through the changes and is shared with the UI), `src/handoff.ts` ("Send to agent": writes the review prompt to `.git/thirdeye-review.md`; `.claude/commands/thirdeye-review.md` is the Claude Code command that writes the notes, opens thirdeye and reads the review back), `src/notes.ts` + `src/summarize.ts` (change notes: reads the plain-language notes the AI that wrote the code leaves in `.git/thirdeye-notes.json`, flags stale ones, and shows none once HEAD is no longer the commit in the notes' `head` (the review session ended); `describeFile` makes a fixed-template sentence per file; `uiOverview` makes the component-level "What changed in the UI" summary and its checks from `usedIn` counts that `git.ts` adds with `git grep`; both shared with the UI), `src/network.ts` (Tailscale address detection), `src/github.ts` (PR refs, remotes, read-only `gh api`), `src/bundle.ts` (import cost via esbuild), `src/build-compare.ts` (opt-in `--build`), `src/test-compare.ts` + `src/test-output.ts` (opt-in `--test`: runs the project's tests on base and change in temp copies, reads failed test names from node:test/Jest/Vitest output, re-runs a new failure once to spot flaky tests, reports only tests that newly fail; `/api/tests`), `src/run-command.ts` (the one place that spawns a user-chosen command), `src/trees.ts` (temp copies of base/working tree with node_modules linked), `src/checks.ts` (runs the project's tsc/ESLint on a `git archive` copy of the base and on the working tree, reports only new problems), `src/server.ts` (node:http, `/api/diff`, `/api/checks`, `/api/since`, `/api/notes`, `POST /api/checkpoint` and `POST /api/review` (both need the `X-Thirdeye` header) + static UI; refuses Host headers that don't name this machine, against DNS rebinding), `src/types.ts` (shared with UI), `ui/` (React + Vite, builds to `dist/ui`; `ui/src/hooks/useSwipe.ts` for phone paging).
- Runtime dependencies: `@babel/parser` and `esbuild` (added for bundle size, approved by the owner; React is bundled at build time). Keep it that way unless there is a reason; ask first.
- Checks: `npm run typecheck`, `npm test` (unit tests), and test against a small sample git repo in the browser at desktop and phone width before calling UI work done. Simulate phone swipes with real touch events (Chrome DevTools protocol `Input.dispatchTouchEvent`), not clicks.

## Roadmap

1. **Weekend 1, core.** CLI starts a local server, reads the git diff (working tree, or branch vs base), shows split and unified views in React, supports inline comments.
2. **Weekend 2, frontend angle.** Detect changed React components, show prop changes and Tailwind class diffs.
3. **Weekend 3, mobile.** Responsive layout, swipe between files, bottom action bar, test over Tailscale.
4. **Weekend 5, bundle size (done).** Import cost per changed import via esbuild, measured subpath hints, and an opt-in `--build "<cmd>"` that builds base and change in temp copies and compares output.
5. **Weekend 6, pull requests (done, frozen: see the 2026-12-12 scope decision).** `thirdeye <PR URL>` / `owner/repo#n` / `--pr n`, read-only via `gh api` (REST only). Inside a clone: fetch PR objects with `--no-write-fetch-head --refmap=` (no refs, no checkout) and run everything locally; elsewhere: GitHub API, no bundle size/checks/build. Posting comments back to GitHub is not built; ask the owner first.
6. **Weekend 7, review inside the agent session (built).** Change notes: the AI that wrote the code explains each file in plain words, thirdeye displays them (done). A `/thirdeye-review` Claude Code command that writes the notes and opens thirdeye, and a "Send to agent" button that hands the comments back through `.git/thirdeye-review.md` (built; not yet tried end to end in a real session).
7. **Weekend 8, token drift (built).** `src/tokens.ts`: colour tokens read from the project's CSS custom properties and `tailwind.config` colours (local reviews only); flags `token-drift` (a hand-written colour that is or nearly is a token) and `token-changed` (a token's value changed or it was removed). Colours only; no spacing, fonts or model.
8. **Later.** Nothing planned. Candidates: spacing/font tokens, "expand context between hunks".

## Competitive notes (checked Dec 2026, so verify again)

- **px0.ai:** review workbench + speed-first IDE for AI code. Dashboard across repos and PRs, merge-base diffs, inline comments, agent threads, remote inspection over one HTTP port. General purpose, not React-aware.
- **Orca:** desktop app that runs multiple agents in isolated git worktrees. Has diff annotation and a mobile companion for monitoring. Orchestration-focused.
- **cmux:** native macOS terminal (Ghostty-based) for coding agents, with notifications and an in-app browser. Orchestration, not review.
- **codereviewr (npm):** described as a local code review tool for humans reviewing AI-generated changes. Very close to this idea, so read what it does before building and note where Thirdeye differs.
  - Checked 2026-12-09 (npm metadata only): v1.0.1, last published 2026-03-29. "Point it at a git repo (or a directory of repos), browse diffs in your browser, leave inline comments, and generate structured markdown feedback you can paste back into your agent session." That matches Thirdeye's Weekend 1 almost exactly, so the difference has to come from Weekend 2 (React components, props, Tailwind classes) and the mobile experience.
- **AgentTester:** runs one prompt across several agents in worktrees and compares diffs.
- **Linear Mobile Diffs, pseudocoder, Cursor mobile:** phone-based review exists, so mobile-first alone is not a moat. The frontend-aware review is the main difference.

## About the owner (for tone and fit)

Staff frontend engineer, 10+ years. Strong in React, TypeScript, Next.js and design systems. Prolific indie maker. Prior related projects: RouteWeight (per-route bundle-size diffs), TokenGuard (design-token drift on PRs), DevLog (editor activity journal). Publishes on LinkedIn, Dev.to and Medium, so a build-in-public angle is welcome. Keep answers short and direct.

## Working rules

- thirdeye never writes to GitHub, and never moves the user's refs, HEAD or working tree (PR fetches write objects only). Tests in `src/github.test.ts` assert this with a fake `gh` (`THIRDEYE_GH`).
- Never run the project's build, tests or scripts unless the user opted in (`--build` or `--test`), and then only in temp copies, never in their checkout. The command comes only from the user's command line; the server never takes one over HTTP.
- Type and lint checks are a quiet extra, not a selling point: they stay on in the app, but don't mention them on the website, in the README feature list or roadmap, or in marketing copy. Keep `--no-checks` in `thirdeye --help` (the feature runs project tools, so users must be able to find and disable it); it is documented nowhere else.
- No AI model, ever: every check is deterministic. Logic bugs are covered only as far as tools find them (type and lint errors); don't add model-based checks.
- Type and lint checks use only tools already in the project's `node_modules`; never install or download them (no `npx`), never write into the user's repo, and never run ESLint when the change edits its config.
- Change notes are written by the AI that made the change (an agent such as Claude Code), outside thirdeye, into `.git/thirdeye-notes.json`. thirdeye only reads and displays them, always labelled as the author's claim and never as a check; it adds no model and never writes that file. Flags and the diff stay above and independent of any note.
- The only file thirdeye writes into a repository is `.git/thirdeye-review.md`, and only when the user clicks "Send to agent" in a local review (never for a PR). It sits inside `.git`: never the working tree, never a ref or HEAD. The write needs the `X-Thirdeye` header and a known Host, takes only text up to 512 KB, and goes to that one fixed path.
- Security flags are deterministic rules, not AI. Each rule needs unit tests with both flagged cases and safe look-alikes; prefer missing an issue over noisy false positives. Never show a full secret value anywhere in the UI or export.

- Ask before adding anything outside the current weekend's scope.
- Keep dependencies minimal; no Monaco.
