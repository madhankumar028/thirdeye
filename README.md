# Thirdeye

A lightweight review workbench for humans reviewing AI-generated code.
*See what the AI missed.*

Run `thirdeye` in a repository and it opens the current diff in your browser.
Leave comments on individual lines, then export them all as one prompt to
paste back into your coding agent. It works on a phone as well as a desktop.

## Usage

```sh
npx @madhankumar028/thirdeye            # working tree vs HEAD (staged, unstaged and untracked)
npx @madhankumar028/thirdeye --base main  # everything since this branch left main, plus uncommitted work
```

```
thirdeye [options] [path]

  -b, --base <ref>  Diff against the merge-base with <ref>, including uncommitted changes
  -p, --port <n>    Port (default 4317, or the next free one)
      --host <h>    Interface to bind (default 127.0.0.1; "tailscale" for your tailnet only)
  -v, --version
  -h, --help
```

### Review from your phone over Tailscale

With [Tailscale](https://tailscale.com) running on your computer and phone:

```sh
npx @madhankumar028/thirdeye --base main --host tailscale
```

thirdeye binds only to your computer's Tailscale address (100.x.y.z) and
prints the URL; open it on your phone. Nothing is exposed to the rest of your
Wi-Fi network. Thirdeye has no authentication of its own, so anyone in your
tailnet can read the diff while it runs.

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
- **Refresh**: re-runs `git diff` after your agent changes things.
- **Export prompt**: gathers every comment, grouped by file and in line order,
  with the code each comment refers to, into a prompt you can copy.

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
- `src/server.ts`: a plain `node:http` server. `GET /api/diff` returns JSON
  (shape in `src/types.ts`), and every other path serves the built UI.
- `ui/`: the React UI, built with Vite into `dist/ui`.

The only runtime dependency is `@babel/parser`. React is bundled into the UI
at build time.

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

### Later

- [ ] Bundle-size delta per change
- [ ] Design-token drift
- [ ] GitHub PR URLs through `gh`
- [ ] Single binary via `bun build --compile`
