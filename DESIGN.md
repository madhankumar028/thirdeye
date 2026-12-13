# thirdeye design system

This documents what the UI already does (`ui/src/styles.css`), so new screens follow it
instead of inventing their own sizes and colours. It is not a redesign.

## Decision: the GitHub "Files changed" look

thirdeye's review screen deliberately looks like GitHub's Files changed page: Primer
colours, a file tree on the left, GitHub-style boxes, a green "Review changes" button.
People review code there every day, so nothing has to be learned. Do not give thirdeye
its own visual identity without the owner asking for one.

thirdeye is an operate-type app UI (a tool you finish a task in), not a marketing page:
calm surfaces, dense but readable, utility wording, cards only where a card is the
interaction.

## Colour

Every colour is a CSS variable in `:root`, with a dark set under
`@media (prefers-color-scheme: dark)`. Never write a colour value in a component:
add or reuse a variable. (thirdeye's own token-drift flag checks this.)

| Role | Variable | Light | Dark |
|---|---|---|---|
| Page | `--bg` | #ffffff | #0d1117 |
| Soft surface (card header, hover base) | `--bg-soft` | #f6f8fa | #151b23 |
| Hover | `--bg-hover` | #eaeef2 | #262c36 |
| Border | `--border` | #d1d9e0 | #3d444d |
| Text | `--text` | #1f2328 | #f0f6fc |
| Secondary text | `--muted` | #59636e | #9198a1 |
| Links, focus, selection | `--accent` | #0969da | #4493f8 |
| Main action (Review changes) | `--primary` | #1f883d | #238636 |
| Added code | `--add-bg`, `--add-fg` | #e6ffec, #1a7f37 | translucent green, #3fb950 |
| Removed code, errors | `--del-bg`, `--del-fg`, `--danger` | #ffebe9, #d1242f | translucent red, #f85149 |

Severity colours (flags, security, verdict): high = red (`--del-fg`), medium = amber
`#b26a00`, low = grey (`--muted`). Amber is the one colour not yet a variable.

**Rule: colour means severity or state, never "which card".** Every summary card has the
same neutral surface (`--bg` body, `--bg-soft` header, `--border`). Colour appears on the
severity badge, the counts and the verdict strip. A coloured left stripe is allowed only
on the failing-tests card.

## Type

- Interface font: the system stack (`-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Noto Sans', Helvetica, Arial, sans-serif`), as GitHub does.
- Code: `--mono` (`ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, ...`).
- Body text: 14px / 1.5. Card and row text: 13px. Secondary and meta text: 12px.
- Page title 24-26px; section headings 15-17px.
- **Floor: 12px.** Nothing smaller.

Known debt (not yet at the floor): about a dozen rules use 10px, 11px or 11.5px
(badges, counts, tree meta). Fix them when touching those rules; do not add new ones.

## Shape and spacing

- Radius: 6px for boxes, buttons and inputs (the default); 999px for pills and badges; 8px
  for toasts and the verdict strip. Do not mix other radii.
- Boxes: 1px `--border`, no shadow. The one shadow is the floating "code changed" note.
- Spacing: multiples of 4px; 16px between cards; 8-12px inside rows.

## Interaction

- **Touch targets: at least 44x44px** under `(pointer: coarse)` and at phone width
  (under 768px) for the primary controls: bottom bar, Comment, Send, file rows. Pad the
  hit area; do not enlarge the visuals.
- **Focus:** keep the browser's focus ring unless you replace it with a visible one
  (2px `--accent`, 2px offset). Never `outline: none` without a replacement.
- **Disabled controls say why** (inline text plus `title` and `aria-describedby`), because
  there is no hover on a phone.
- **Nothing moves under the reader.** Messages that appear later (the "code changed" note)
  are fixed in a corner, not inserted into the page.
- Motion: none beyond the phone page slide, and it respects `prefers-reduced-motion`.

## Page order (a review)

1. thirdeye's verdict strip: counts only, never "looks correct".
2. The AI's own note, always labelled as the author's claim, not a check.
3. thirdeye's own findings: flags, security, tests, checks, bundle, UI changes.
4. The files.

Three or more flags of one rule in one file are shown as one expandable row.

## Layout

- Desktop and tablet (768px and up): file tree left, all files stacked.
- Phone (under 768px): one page at a time (overview, then one file), swipe or arrow keys
  to move, a bottom action bar.
- Dark mode follows the system.
