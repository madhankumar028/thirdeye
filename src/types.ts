// Shared between the server (which produces it) and the UI (which renders it).

export type LineType = 'context' | 'add' | 'del';

export interface DiffLine {
  type: LineType;
  content: string;
  /** Line number in the old file (absent for added lines). */
  oldNo?: number;
  /** Line number in the new file (absent for deleted lines). */
  newNo?: number;
  /** True when git reported "\ No newline at end of file" after this line. */
  noNewline?: boolean;
}

export interface Hunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Function/section context git prints after the @@ range, if any. */
  section: string;
  lines: DiffLine[];
}

export type FileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export interface FileDiff {
  /** Display path: the new path, or the old path for deletions. */
  path: string;
  oldPath: string | null;
  newPath: string | null;
  status: FileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: Hunk[];
}

export interface DiffResponse {
  repoName: string;
  repoRoot: string;
  /** "working tree" or the base ref given with --base. */
  base: string;
  /** Resolved commit the diff is taken against ("" before the first commit). */
  baseCommit: string;
  generatedAt: string;
  files: FileDiff[];
}
