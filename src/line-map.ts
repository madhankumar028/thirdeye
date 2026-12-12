import type { FileDiff } from './types.js';

export interface MappedLine {
  /** The line's number after the change. */
  line: number;
  /** True when the change replaced or removed this very line. */
  touched: boolean;
}

/**
 * Where a line of the old file ended up after `change`, a diff from that old
 * file to the new one. Lines the change did not touch move by the size of the
 * hunks above them; a touched line maps to the nearest line that replaced it.
 * Pure and free of Node imports: the UI uses it too.
 */
export function mapLine(change: FileDiff | undefined, oldLine: number): MappedLine {
  if (!change) return { line: oldLine, touched: false };
  if (change.status === 'deleted') return { line: oldLine, touched: true };
  let delta = 0;
  for (const h of change.hunks) {
    // An insertion-only hunk reports the line it follows, so it starts one later.
    const start = h.oldLines === 0 ? h.oldStart + 1 : h.oldStart;
    const end = start + h.oldLines - 1;
    if (oldLine < start) break;
    if (oldLine <= end) {
      const at = h.lines.findIndex((l) => l.oldNo === oldLine);
      const hit = h.lines[at];
      if (hit && hit.type === 'context' && hit.newNo !== undefined) return { line: hit.newNo, touched: false };
      // Removed or replaced: point at the first surviving line after it, else the hunk start.
      const next = h.lines.slice(at + 1).find((l) => l.newNo !== undefined);
      return { line: next?.newNo ?? Math.max(1, h.newStart), touched: true };
    }
    delta += h.newLines - h.oldLines;
  }
  return { line: oldLine + delta, touched: false };
}
