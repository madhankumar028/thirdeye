import type { DiffLine, FileDiff, Hunk } from './types.js';

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Undo git's C-style quoting of paths with special characters ("a/x\ty"). */
export function unquotePath(raw: string): string {
  if (!raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const simple: Record<string, number> = {
    n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11,
  };
  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (ch !== '\\') {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      continue;
    }
    const next = body[i + 1] ?? '';
    if (/[0-7]/.test(next)) {
      const oct = body.slice(i + 1, i + 4);
      bytes.push(parseInt(oct, 8));
      i += 3;
    } else {
      bytes.push(simple[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Strip the a/ or b/ prefix from a ---/+++ path; null for /dev/null. */
function stripPrefix(raw: string): string | null {
  // git appends a tab after paths containing spaces in ---/+++ lines.
  const path = unquotePath(raw.replace(/\t.*$/, ''));
  if (path === '/dev/null') return null;
  return path.replace(/^[ab]\//, '');
}

/** Best-effort paths from `diff --git a/x b/y` when ---/+++ lines are absent. */
function pathsFromGitHeader(rest: string): [string, string] | null {
  const quoted = rest.match(/^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/);
  if (quoted) {
    return [stripPrefix(quoted[1]!) ?? '', stripPrefix(quoted[2]!) ?? ''];
  }
  // Unquoted: a/<p> b/<p>. For unchanged names both halves are equal.
  const half = (rest.length - 1) / 2;
  if (Number.isInteger(half) && rest.slice(2, half) === rest.slice(half + 3)) {
    const p = rest.slice(2, half);
    return [p, p];
  }
  const m = rest.match(/^a\/(.+) b\/(.+)$/);
  return m ? [m[1]!, m[2]!] : null;
}

/** Parse `git diff` unified output into files and hunks. */
export function parseUnifiedDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let file: FileDiff | null = null;
  let hunk: Hunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  let oldLeft = 0;
  let newLeft = 0;

  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();

  const finishFile = () => {
    if (!file) return;
    if (!file.path) file.path = file.newPath ?? file.oldPath ?? '';
    files.push(file);
  };

  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      finishFile();
      const paths = pathsFromGitHeader(line.slice('diff --git '.length));
      file = {
        path: paths?.[1] ?? '',
        oldPath: paths?.[0] ?? null,
        newPath: paths?.[1] ?? null,
        status: 'modified',
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      hunk = null;
      continue;
    }
    if (!file) continue;

    // Inside a hunk, consume body lines until its line counts are used up.
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const marker = line[0];
      const content = line.slice(1);
      let entry: DiffLine | null = null;
      if (marker === ' ' || line === '') {
        entry = { type: 'context', content, oldNo: oldNo++, newNo: newNo++ };
        oldLeft--;
        newLeft--;
      } else if (marker === '-') {
        entry = { type: 'del', content, oldNo: oldNo++ };
        oldLeft--;
        file.deletions++;
      } else if (marker === '+') {
        entry = { type: 'add', content, newNo: newNo++ };
        newLeft--;
        file.additions++;
      } else if (marker === '\\') {
        const last = hunk.lines.at(-1);
        if (last) last.noNewline = true;
        continue;
      }
      if (entry) {
        hunk.lines.push(entry);
        continue;
      }
    }
    if (line.startsWith('\\') && hunk) {
      const last = hunk.lines.at(-1);
      if (last) last.noNewline = true;
      continue;
    }

    const h = line.match(HUNK_RE);
    if (h) {
      const oldStart = Number(h[1]);
      const newStart = Number(h[3]);
      const oldLines = h[2] === undefined ? 1 : Number(h[2]);
      const newLines = h[4] === undefined ? 1 : Number(h[4]);
      hunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        section: h[5] ?? '',
        lines: [],
      };
      file.hunks.push(hunk);
      oldNo = oldStart;
      newNo = newStart;
      oldLeft = oldLines;
      newLeft = newLines;
      continue;
    }

    // Extended header lines between `diff --git` and the first hunk.
    if (line.startsWith('new file mode')) file.status = 'added';
    else if (line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (line.startsWith('rename from ')) {
      file.oldPath = unquotePath(line.slice('rename from '.length));
      file.status = 'renamed';
    } else if (line.startsWith('rename to ')) {
      file.newPath = unquotePath(line.slice('rename to '.length));
      file.path = file.newPath;
      file.status = 'renamed';
    } else if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      file.binary = true;
    } else if (line.startsWith('--- ')) {
      file.oldPath = stripPrefix(line.slice(4));
    } else if (line.startsWith('+++ ')) {
      file.newPath = stripPrefix(line.slice(4));
    }
  }
  finishFile();

  for (const f of files) {
    if (f.status === 'added') f.oldPath = null;
    if (f.status === 'deleted') f.newPath = null;
    f.path = f.newPath ?? f.oldPath ?? f.path;
  }
  return files;
}
