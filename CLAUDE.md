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
- Name: **thirdeye**, final. Always call it thirdeye; do not suggest other names. Tagline idea: "see what the AI missed". The npm package is `@madhankumar028/thirdeye` and the command is `thirdeye`.

## Current state (updated 2026-12-10)

- npm: `thirdeye` returns 404, but `third-eye` exists and npm blocks names that differ only by punctuation. Package name is **`@madhankumar028/thirdeye`**; the bin is still `thirdeye`. Domain availability not checked.
- Repo: `madhankumar028/thirdeye`, default branch `main`.
- Weekends 1, 2 and 3 are built and tested (see README), plus a Weekend 4: Tailwind-aware class diff (replacements, variant groups, conflicts, arbitrary values, cva()/tv()) and OWASP Top 10 risk flags on added lines. Weekend 5 adds type and lint checks: the project's own `tsc` and ESLint run on base and change, and only new problems are shown. Weekend 3 is not yet tested on a real phone over Tailscale; that needs the owner's devices. The "send comments to agent" export was pulled forward from Later into Weekend 1. Phones (under 768px) get one page at a time (overview, then one file per page) with swipe, a bottom action bar and `--host tailscale`; tablets and desktops keep all files stacked.
- Code map: `src/cli.ts` (bin), `src/git.ts` (runs git), `src/diff-parser.ts` (unified diff → files/hunks), `src/frontend.ts` (React components, props and class diffs via `@babel/parser`), `src/tailwind.ts` (class → variant + property group), `src/security.ts` (OWASP rules on added lines; secrets masked), `src/network.ts` (Tailscale address detection), `src/github.ts` (PR refs, remotes, read-only `gh api`), `src/bundle.ts` (import cost via esbuild), `src/build-compare.ts` (opt-in `--build`), `src/trees.ts` (temp copies of base/working tree with node_modules linked), `src/checks.ts` (runs the project's tsc/ESLint on a `git archive` copy of the base and on the working tree, reports only new problems), `src/server.ts` (node:http, `/api/diff`, `/api/checks` + static UI; refuses Host headers that don't name this machine, against DNS rebinding), `src/types.ts` (shared with UI), `ui/` (React + Vite, builds to `dist/ui`; `ui/src/hooks/useSwipe.ts` for phone paging).
- Runtime dependencies: `@babel/parser` and `esbuild` (added for bundle size, approved by the owner; React is bundled at build time). Keep it that way unless there is a reason; ask first.
- Checks: `npm run typecheck`, `npm test` (unit tests), and test against a small sample git repo in the browser at desktop and phone width before calling UI work done. Simulate phone swipes with real touch events (Chrome DevTools protocol `Input.dispatchTouchEvent`), not clicks.

## Roadmap

1. **Weekend 1, core.** CLI starts a local server, reads the git diff (working tree, or branch vs base), shows split and unified views in React, supports inline comments.
2. **Weekend 2, frontend angle.** Detect changed React components, show prop changes and Tailwind class diffs.
3. **Weekend 3, mobile.** Responsive layout, swipe between files, bottom action bar, test over Tailscale.
4. **Weekend 5, bundle size (done).** Import cost per changed import via esbuild, measured subpath hints, and an opt-in `--build "<cmd>"` that builds base and change in temp copies and compares output.
5. **Weekend 6, pull requests (done).** `thirdeye <PR URL>` / `owner/repo#n` / `--pr n`, read-only via `gh api` (REST only). Inside a clone: fetch PR objects with `--no-write-fetch-head --refmap=` (no refs, no checkout) and run everything locally; elsewhere: GitHub API, no bundle size/checks/build. Posting comments back to GitHub is not built; ask the owner first.
6. **Later.** Token drift, "send comments to agent" export, GitHub PR URL support through `gh`.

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
- Never run the project's build or scripts unless the user opted in (`--build`), and then only in temp copies, never in their checkout.
- Type and lint checks are a quiet extra, not a selling point: they stay on in the app, but don't mention them on the website, in the README feature list or roadmap, or in marketing copy. Keep `--no-checks` in `thirdeye --help` (the feature runs project tools, so users must be able to find and disable it); it is documented nowhere else.
- No AI model, ever: every check is deterministic. Logic bugs are covered only as far as tools find them (type and lint errors); don't add model-based checks.
- Type and lint checks use only tools already in the project's `node_modules`; never install or download them (no `npx`), never write into the user's repo, and never run ESLint when the change edits its config.
- Security flags are deterministic rules, not AI. Each rule needs unit tests with both flagged cases and safe look-alikes; prefer missing an issue over noisy false positives. Never show a full secret value anywhere in the UI or export.

- Ask before adding anything outside the current weekend's scope.
- Keep dependencies minimal; no Monaco.
