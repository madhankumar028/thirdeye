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

export interface ComponentChange {
  name: string;
  status: 'added' | 'removed' | 'modified';
  /** Start line: in the new file, or in the old file for removed components. */
  line: number;
  /** Props after the change (before, for removed components). "?" marks optional. */
  props: string[];
  propsAdded: string[];
  propsRemoved: string[];
}

export interface ClassChange {
  /** Enclosing component, or null at module level. */
  component: string | null;
  /** JSX tag, e.g. "button" or "Card.Header", or the variable holding a cva()/tv() definition. */
  element: string;
  /** For cva()/tv() definitions: "base", "size=sm", "compound #1". */
  variant?: string;
  kind: 'changed' | 'added' | 'removed';
  /** Element start line: in the new file, or in the old file for removed elements. */
  line: number;
  side: 'old' | 'new';
  added: string[];
  removed: string[];
  /** Same utility, new value, same breakpoint/state: "md:p-4" → "md:p-6". */
  replaced: { from: string; to: string }[];
  /** Classes that set the same property under the same variant and always apply together. */
  conflicts: string[][];
  /** Newly added arbitrary values such as "p-[13px]", candidates for a design token. */
  arbitrary: string[];
}

export type Severity = 'high' | 'medium' | 'low';

/** A likely security problem on an added line, mapped to the OWASP Top 10 (2021). */
export interface SecurityFinding {
  rule: string;
  title: string;
  /** e.g. "A03:2021 Injection" */
  owasp: string;
  severity: Severity;
  /** Line in the new file. */
  line: number;
  /** The offending code, with any secret value masked. */
  snippet: string;
  advice: string;
}

/** React-aware view of a changed .jsx/.tsx/.js file. */
export interface FrontendInsights {
  components: ComponentChange[];
  classChanges: ClassChange[];
  /** Set when either version could not be parsed; the line diff still works. */
  error?: string;
}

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
  frontend?: FrontendInsights;
  security?: SecurityFinding[];
}

export type CheckTool = 'typescript' | 'eslint';

/** A type or lint problem that the change introduced (absent from the base). */
export interface CheckProblem {
  tool: CheckTool;
  /** Repo-relative path of the file, in its new location. */
  file: string;
  line: number;
  column: number;
  /** "TS2322" or an ESLint rule id such as "react-hooks/exhaustive-deps". */
  code: string;
  message: string;
  severity: 'error' | 'warning';
  /** True when the line is shown in the diff, so the UI can jump to it. */
  inDiff: boolean;
}

export interface ToolRun {
  tool: CheckTool;
  status: 'ok' | 'skipped' | 'failed';
  /** What ran, or why it was skipped or failed. */
  detail: string;
  durationMs: number;
  newCount: number;
}

export type ChecksResult =
  | { status: 'disabled' }
  | { status: 'running'; startedAt: string }
  | { status: 'done'; startedAt: string; finishedAt: string; tools: ToolRun[]; problems: CheckProblem[] };

/** Minified and gzipped size in bytes. */
export interface Size {
  min: number;
  gzip: number;
}

/** Where a changed file imports a module. */
export interface ImportSite {
  file: string;
  line: number;
  side: 'old' | 'new';
}

/**
 * The cost of one module the change imports differently: what the changed
 * files pull in from it before and after, each bundled on its own.
 */
export interface ImportCost {
  /** The import path, e.g. "lodash", "date-fns/locale" or "@scope/pkg". */
  specifier: string;
  status: 'added' | 'removed' | 'changed';
  /** Only loaded through import(), so not part of the initial bundle. */
  lazy: boolean;
  namesBefore: string[];
  namesAfter: string[];
  before: Size | null;
  after: Size | null;
  /** after.gzip - before.gzip, in bytes. */
  delta: number;
  sites: ImportSite[];
  /** Unchanged files that also import this module; then it is probably in the bundle already. */
  usedElsewhere: number;
  /** A cheaper way to import the same thing, e.g. a per-function subpath. */
  hint?: string;
  /** Why it couldn't be measured, e.g. a Node-only package. */
  error?: string;
}

/** One output file (or group of hashed chunks with the same name) in a build comparison. */
export interface BuildFile {
  name: string;
  /** How many output files were grouped under this name. */
  count: number;
  before: Size | null;
  after: Size | null;
}

export interface BuildCompare {
  status: 'ok' | 'failed';
  command: string;
  outDir: string;
  /** What went wrong, or the tail of the build log. */
  detail: string;
  durationMs: number;
  totals: { js: [Size, Size]; css: [Size, Size] } | null;
  files: BuildFile[];
}

export type ImportsResult =
  | { status: 'running'; startedAt: string }
  | { status: 'done'; startedAt: string; finishedAt: string; imports: ImportCost[]; error?: string };

export type BuildResult =
  | { status: 'disabled' }
  | { status: 'running'; startedAt: string; command: string }
  | { status: 'done'; startedAt: string; finishedAt: string; build: BuildCompare };

/** Set when reviewing a GitHub pull request. */
export interface PullRequestInfo {
  number: number;
  title: string;
  url: string;
  author: string;
  state: 'open' | 'closed' | 'merged';
  draft: boolean;
  baseRef: string;
  headRef: string;
  headSha: string;
  /** "owner/repo" */
  repo: string;
  /** "local": fetched into a local clone; "api": read through the GitHub API (no packages, so no bundle size or checks). */
  mode: 'local' | 'api';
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
  pr?: PullRequestInfo;
}
