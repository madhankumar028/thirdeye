# Thirdeye

A lightweight review workbench for humans reviewing AI-generated code.
*See what the AI missed.*

Built for one job: you had an AI assistant write code, and you want to review it
properly before you commit. Run `thirdeye` in the repository and it opens your
uncommitted changes in the browser, with a plain-language summary of every file,
flags for the mistakes AI code tends to make, and inline comments. Send the comments
back to your coding agent, then review only what it changed. It works on a phone as
well as a desktop. (Reading someone else's pull request also works, but it is not the focus.)

## Install

Install it from source (Node 20.19+ or 22.12+, and git):

```sh
git clone https://github.com/madhankumar028/thirdeye.git
cd thirdeye
npm ci
npm run build
npm install -g .
```

That puts the `thirdeye` command on your PATH. To update later, run `git pull`,
`npm ci` and `npm run build` in the clone.

## Usage

```sh
thirdeye                 # working tree vs HEAD (staged, unstaged and untracked)
thirdeye --base main     # everything since this branch left main, plus uncommitted work
thirdeye https://github.com/acme/shop/pull/42   # a pull request, read-only
```

```
thirdeye [options] [path]
thirdeye [options] <pull request>       # URL, or owner/repo#42

      --pr <n>      Pull request <n> of this clone's GitHub repository
  -b, --base <ref>  Diff against the merge-base with <ref>, including uncommitted changes
  -p, --port <n>    Port (default 4317, or the next free one)
      --host <h>    Interface to bind (default 127.0.0.1; "tailscale" for your tailnet only)
      --build <cmd> Also build base and change (in temporary copies) and compare output sizes
      --build-dir <dir>  Build output folder (default: .next/static, dist, build or out)
      --test <cmd>  Also run your tests on base and change (in temporary copies) and show the tests that now fail
  -v, --version
  -h, --help
```

### Review a pull request

```sh
thirdeye https://github.com/acme/shop/pull/42   # or: thirdeye acme/shop#42
thirdeye --pr 42                                # inside a clone of acme/shop
```

Reviews a GitHub pull request without checking it out. It needs the
[GitHub CLI](https://cli.github.com), signed in with `gh auth login`, and only
reads from GitHub: nothing is posted back.

- **Inside a clone of the repository**, thirdeye fetches the PR's commits
  (objects only: no checkout, no new branches, your work in progress is
  untouched) and everything works, including bundle size and `--build`, using
  the packages installed in your clone.
- **Anywhere else**, it reads the PR through the GitHub API: the diff, React
  and Tailwind changes and security flags. Bundle size needs a clone.

The diff matches GitHub's "Files changed" tab, and **Refresh** picks up new
commits pushed to the PR. The exported prompt names the PR and its branches.

### Review from your phone over Tailscale

With [Tailscale](https://tailscale.com) running on your computer and phone:

```sh
thirdeye --base main --host tailscale
```

thirdeye binds only to your computer's Tailscale address (100.x.y.z) and
prints the URL; open it on your phone. Nothing is exposed to the rest of your
Wi-Fi network. Thirdeye has no authentication of its own, so anyone in your
tailnet can read the diff while it runs.

thirdeye only answers requests addressed to this machine: `localhost`, an IP
address, or the machine's own name (including `.local` and Tailscale MagicDNS
`.ts.net` names). This blocks DNS-rebinding attacks, where a website you visit
points its own domain at 127.0.0.1 to read your diff. A request through a
custom domain or reverse proxy gets a 403.

`--host 0.0.0.0` listens on every interface and lists each address it can be
reached on. Only use it on a network you trust.

### In the browser

- **Files**: the sidebar (a drawer on tablets) lists changed files with
  their status and line counts.
- **On a phone** (under 768px wide), thirdeye shows one page at a time: an
  overview with the React summary and file list, then one file per page.
  Swipe left and right to move between files, or use the bottom bar:
  ‹ previous · current file (tap for the file list) · Export · next ›.
  Arrow keys work too. Tap targets are at least 24px for diff lines and 44px
  for buttons.
- **Unified / Split**: toggle the view. Wide screens default to split and
  narrow screens to unified. Your choice is remembered.
- **Comment**: click or tap a line number. Press ⌘/Ctrl+Enter to save and Esc
  to cancel. Comments are kept in the browser's localStorage, per repository
  and base, so a refresh doesn't lose them.
- **React changes**: for changed `.jsx`, `.tsx` and `.js` files, a summary at
  the top lists each React component that was added, removed or changed, with
  the props added and removed. Each file also gets a panel listing the
  elements whose classes changed (for example `+rounded-lg −rounded-md`).
  Class lists are read from string literals, template literals and helpers
  such as `cn()`/`clsx()`, including object keys like `{ 'opacity-50': disabled }`.
  Click any entry to jump to that line.
- **Tailwind-aware classes**: a changed value at the same breakpoint or state
  shows as one change (`md:p-4 → md:p-6`). Changes are grouped by prefix
  (`base`, `md`, `hover`…). Classes that set the same property and always
  apply together (`p-4 p-6`) are flagged as a conflict. Newly added arbitrary
  values (`max-w-[642px]`) are flagged as possible design-token drift.
  `cva()`/`tv()` definitions are diffed per variant
  (`buttonVariants · size=sm: text-xs → text-sm`).
- **Security**: rule-based checks on the lines a change adds, for common
  OWASP Top 10 (2021) problems: XSS sinks (`dangerouslySetInnerHTML` without a
  sanitiser, `innerHTML`, `v-html`, `javascript:` URLs), `eval`, SQL and shell
  commands built from strings, hardcoded secrets and committed `.env` files,
  secrets in `NEXT_PUBLIC_`/`VITE_` variables, wildcard CORS, disabled TLS
  checks, tokens in `localStorage`, open redirects, weak hashes and more.
  Each finding shows a severity, its OWASP category and a suggested fix, and
  **Comment** turns it into a review comment for the agent prompt. Secret
  values are masked. These are heuristics to focus a human review, not a full
  security audit.
- **Bundle size**: every npm import the change adds, removes or changes is
  bundled on its own with esbuild (minified, tree-shaken, gzipped, peer
  dependencies left out) before and after, so you see what it costs:
  "lodash { debounce } +26 KB". When a package offers a much smaller
  per-function file, thirdeye measures it and says so ("Import lodash/debounce
  instead: 1.6 KB"). `import()` is shown as lazy, and imports that other files
  already use are flagged as probably free. This takes seconds and never runs
  your build.
- **Build comparison** (opt-in): `--build "npm run build"` builds the base and
  the change in temporary copies of the repo (your checkout is never touched),
  then compares the output: total JS and CSS gzipped, and each output file,
  with build hashes stripped so files match up. This runs your build scripts,
  which the change may have edited, so it is off unless you ask for it.
- **Design-token drift**: when your project defines colours once (CSS custom
  properties such as `--color-brand`, or the `colors` in `tailwind.config`), thirdeye
  flags added code that writes one of them by hand (`#3b82f6`, `rgb(...)`,
  `bg-[#3b82f6]`) or is a hair off (`#3b82f8`), and flags a token whose value changed
  or that was removed. White, black, transparent, `var()` fallbacks, tests and
  comments are ignored, and a colour that matches nothing is never flagged. Colours
  only for now (not spacing or fonts), and read from your files: nothing runs.
- **Test comparison** (opt-in): `--test "npm test"` runs your tests on the base
  and on your changes, each in a temporary copy (your checkout is never touched),
  and lists the tests that fail now but passed before, with the assertion message
  where the runner prints one. A test that fails once and passes on a re-run is
  called flaky, and tests that already failed on the base are not blamed on the
  change. Test names are read from `node:test` output (verified), and from Jest
  and Vitest output (written from their documented formats, not yet run against
  the real tools); for any other runner thirdeye can only say the suite went from
  passing to failing. This runs your test scripts, so it is off unless you ask for
  it. It finds a regression only if one of your tests covers it: a passing run
  says nothing about behaviour no test checks.
- **Refresh**: re-runs `git diff` after your agent changes things.
- **Export prompt**: gathers every comment, grouped by file and in line order,
  with the code each comment refers to, into a prompt you can copy.

## Review inside Claude Code

Copy `.claude/commands/thirdeye-review.md` from this repository into your project's `.claude/commands/`
(or into `~/.claude/commands/` to have it everywhere). Then, after Claude Code has written code for you:

1. Run `/thirdeye-review`. Claude writes the change notes (below), starts thirdeye and gives you the address.
2. Read the notes and flags, leave comments on lines, then click **Send to agent**. Your comments are written to
   `.git/thirdeye-review.md` (inside `.git`, so never committed) and the code is marked as reviewed.
3. Run `/thirdeye-review` again. Claude reads your comments, fixes what you asked, and rewrites the notes.
4. Click **Refresh** in thirdeye and open **Since last review** to see only what changed. Resolve the comments that
   were dealt with, and repeat until you are happy. Commit when you decide to; the command never commits for you.

"Send to agent" is the only thing thirdeye writes into your repository: that one file, inside `.git`, when you click it.
It is not available for pull requests.

## Change notes

An AI assistant that has just written the code can leave plain-language notes for the person who reviews it. thirdeye reads them from `.git/thirdeye-notes.json` (inside `.git`, so they are never committed) and shows each one above its file, labelled as the author's claim. thirdeye itself adds no model; it only displays the file, and flags a note as out of date when its file was edited afterwards. A review is one session, opened with `/thirdeye-review`: the notes record the commit they were written on, and thirdeye stops showing them as soon as you commit. `/thirdeye-review` replaces the file each time, and deletes it (and the comments file) when the changes are committed or you say you are done. To clean up on every commit even without the command, add this one-line `.git/hooks/post-commit` yourself (thirdeye never installs hooks): `rm -f "$(git rev-parse --git-path thirdeye-notes.json)" "$(git rev-parse --git-path thirdeye-review.md)"`.

```json
{
  "version": 1,
  "writtenAt": "2026-12-12T10:00:00Z",
  "summary": "Adds a retry to the checkout request.",
  "files": {
    "src/checkout.ts": {
      "what": "Retries a failed payment request up to three times.",
      "why": "The payment API times out now and then.",
      "unsure": "Not tried against a slow network.",
      "lines": [{ "line": 42, "note": "The delay doubles after each try." }],
      "components": { "CheckoutButton": "Shoppers see a spinner instead of a frozen button while the payment retries." }
    }
  }
}
```

`components` is optional and matters most for React: for each changed component, one sentence on what a user
or the business sees differently. thirdeye's "What changed in the UI" card lists every changed component with the
facts it can see (new prop, restyled, removed), and shows your sentence under it as the AI's claim. thirdeye cannot
know what a change means for users, so without a `components` line only the facts are shown.

Every changed file also gets a one-line summary that thirdeye builds itself from the diff. Files without a note are marked, so a skipped file stands out. Notes apply to working-tree reviews, not pull requests.

## How it works

- `src/cli.ts`: the `thirdeye` bin. It parses arguments and starts the server.
- `src/git.ts`: runs `git diff` with normalising flags (no colour, no external
  diff, fixed `a/` and `b/` prefixes, rename detection) and adds untracked
  files as new files.
- `src/diff-parser.ts`: turns unified diff text into files, hunks and lines
  with old/new line numbers. It handles renames, binary files, quoted paths
  and "no newline at end of file".
- `src/frontend.ts`: parses the old and new version of each changed JS/JSX/TSX
  file with `@babel/parser`, finds React components (function, arrow, `memo`,
  `forwardRef` and class components) and their props (from destructuring and
  local `interface`/`type` declarations), then matches JSX elements between
  the versions to diff their classes.
- `src/network.ts`: finds the Tailscale address (100.64.0.0/10) for
  `--host tailscale`.
- `src/tailwind.ts`: maps a Tailwind class to its variant and the CSS
  property it sets, for replacements and conflicts.
- `src/security.ts`: the OWASP rules, run on added lines. Secrets are masked,
  and `dangerouslySetInnerHTML` is checked on the parsed code.
- `src/bundle.ts`: import cost. Finds package imports in the old and new
  version of each changed file and bundles each with esbuild.
- `src/build-compare.ts`: the opt-in `--build` comparison.
- `src/github.ts`: pull request references, remotes, and read-only `gh api`
  calls.
- `src/trees.ts`: temporary copies of the base commit (`git archive`) and of
  the working tree, with `node_modules` linked in, so project tools never run
  inside your checkout.
- `src/server.ts`: a plain `node:http` server. `GET /api/diff` returns JSON
  (shape in `src/types.ts`); `/api/imports` and `/api/build` return results
  that take longer, computed in the background for the current diff; every
  other path serves the built UI.
- `ui/`: the React UI, built with Vite into `dist/ui`.

Runtime dependencies are `@babel/parser` and `esbuild`. React is bundled into
the UI at build time.

## Development

```sh
npm install
npm run build           # server (tsc) and UI (vite) into dist/
node dist/cli.js --base main /path/to/some/repo

npm test                # unit tests: diff parser, React analysis, Tailscale address detection
npm run typecheck

# Live UI development: run the API on :4317 and Vite with hot reload, proxying /api
npm run dev:server -- /path/to/repo   # terminal 1
npm run dev:ui                        # terminal 2
```

Requires Node 20.19+ (or 22.12+) and git.

## Roadmap

Thirdeye's main angle is frontend-aware review: React components, props and
Tailwind classes, not just lines. It also aims to be pleasant to use on a phone.

### Weekend 1: core ✅

- [x] `thirdeye` CLI starts a local server
- [x] Reads the git diff: working tree, or branch vs base (`--base`)
- [x] Split and unified views in React
- [x] Inline comments on lines
- [x] Export all comments as a prompt for a coding agent (pulled forward from Later)
- [x] Works at phone width (drawer file list, compact toolbar)

### Weekend 2: frontend angle ✅

- [x] Detect changed React components
- [x] Show added and removed props
- [x] Tailwind class diffs (added and removed classes per element)

### Weekend 3: mobile

- [x] One file per page on phones, with an overview page
- [x] Swipe between files
- [x] Bottom action bar, large tap targets
- [x] `--host tailscale`: bind to the Tailscale address only
- [ ] Test on a real phone over Tailscale

### Weekend 4: Tailwind depth and security ✅

- [x] `cva()`/`tv()` variants diffed per option
- [x] Tailwind-aware class diff: replacements, breakpoint/state groups, conflicts, arbitrary values
- [x] OWASP Top 10 risk flags on added lines, with one-tap "Comment"

### Weekend 5: bundle size ✅

- [x] Import cost for every import a change adds, removes or changes
- [x] Smaller-subpath suggestions, measured (no hardcoded package list)
- [x] Opt-in `--build` comparison of real build output, base vs change

### Weekend 8: design-token drift ✅

- [x] Hand-written colours that are, or nearly are, a project token
- [x] Tokens whose value changed or that were removed

### Weekend 6: pull requests ✅

- [x] `thirdeye <PR URL>`: read-only review through `gh`
- [x] Inside a clone: fetch objects only, full features; elsewhere: GitHub API
- [ ] Optional: post comments back to the PR as a review (needs a decision: it writes to GitHub as you)

### Later

- [ ] Design-token drift
- [ ] Single binary via `bun build --compile` (esbuild's native binary needs handling)

## Website

`site/` holds the landing page (`index.html`) and a self-contained live demo
(`demo.html`, the real UI loaded with a saved diff). Both are static files:
open `site/index.html` in a browser or host the folder anywhere.

`.github/workflows/pages.yml` deploys `site/` to GitHub Pages on every push to
`main` that touches it. One-time setup: Settings → Pages → Source: GitHub
Actions. (Pages on a private repo needs a paid GitHub plan; on a free plan,
make the repo public or host `site/` on Netlify, Vercel or Cloudflare Pages.)

## License

[MIT](LICENSE)
