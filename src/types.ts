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
  /** For a changed or removed component in a local review: how many other source files mention its name. */
  usedIn?: number;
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

/**
 * Something AI-written code tends to get wrong, found by a fixed rule (no model).
 * Unlike a SecurityFinding it has no OWASP category; `line` is 0 for a flag about the whole change.
 */
export interface RiskFlag {
  rule: string;
  title: string;
  severity: Severity;
  /** Line in the new file, or 0 when the flag is about the whole diff. */
  line: number;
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
  risks?: RiskFlag[];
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

/** Which test runner's output thirdeye recognised, so it could read individual test names. */
export type TestRunner = 'tap' | 'node-spec' | 'jest' | 'vitest' | 'unknown';

/** One run of the project's tests. */
export interface TestRun {
  /** Null when the command could not start or was killed. */
  exitCode: number | null;
  timedOut: boolean;
  runner: TestRunner;
  /** Names of the tests that failed, when thirdeye could read them. */
  failed: string[];
  /** How many tests passed, when the runner says so. */
  passed: number | null;
  durationMs: number;
}

/**
 * clean: the tests pass on the change. regression: named tests fail now that did not fail on the base.
 * unnamed: the suite fails now and passed on the base, but the names could not be read.
 * flaky: it failed once and passed on a re-run. already-failing: nothing new; the base failed too.
 */
export type TestVerdict = 'clean' | 'regression' | 'unnamed' | 'flaky' | 'already-failing';

export interface TestsCompare {
  /** "failed" means thirdeye could not get a result at all (see `detail`), not that tests failed. */
  status: 'ok' | 'failed';
  command: string;
  detail: string;
  durationMs: number;
  verdict: TestVerdict | null;
  base: TestRun | null;
  change: TestRun | null;
  /** Fail on the change, passed on the base, and failed again on a re-run. */
  newlyFailing: string[];
  /** Failed on the first run of the change only. */
  flaky: string[];
  /** Failed on the base, pass on the change. */
  fixed: string[];
  /** The runner's own message for a failing test, such as the assertion, where the output has one. */
  details: Record<string, string>;
  /** The end of the change run's output, when something failed. */
  log: string;
}

export type TestsResult =
  | { status: 'disabled' }
  | { status: 'running'; startedAt: string; command: string }
  | { status: 'done'; startedAt: string; finishedAt: string; tests: TestsCompare };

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
  /** Identifies the diff text this was built from (local reviews only), to notice when the code changes. */
  fingerprint?: string;
  files: FileDiff[];
  /** Flags about the change as a whole, such as source changes without tests. */
  risks?: RiskFlag[];
  pr?: PullRequestInfo;
}

/** The code as it was when the reviewer last marked it reviewed, compared with now. */
export type SinceResponse =
  | { status: 'none' }
  | {
      status: 'ready';
      checkpointId: string;
      takenAt: string;
      /** Files that differ from the checkpoint; hunks are checkpoint -> now. */
      files: FileDiff[];
      unchangedFiles: number;
      /** Files too large or not text, left out of the comparison. */
      skipped: number;
    };

export interface CheckpointResponse {
  /** True when the working tree moved on since the UI loaded the diff: refresh and try again. */
  stale: boolean;
  id?: string;
  takenAt?: string;
  files?: number;
}

/** A note about one file, written by the AI that made the change. Shown as a claim, never as a check. */
export interface FileNote {
  /** What changed, in plain words. */
  what: string;
  why?: string;
  /** Anything the author is not sure about or did not verify. */
  unsure?: string;
  /** Notes about specific lines of the new file. */
  lines?: { line: number; note: string }[];
  /** For each React component: what a user or the business sees differently. The author's claim. */
  components?: Record<string, string>;
  /** The file was edited after the note was written, so the note may no longer fit. */
  stale: boolean;
}

export type NotesResponse =
  | { status: 'none' }
  /** The notes file is about a different change: most of its entries name files that are not in this diff. */
  | { status: 'outdated'; writtenAt: string; entries: number; covered: number }
  | { status: 'invalid'; error: string }
  | {
      status: 'ready';
      writtenAt: string;
      /** The commit the review session started on; once HEAD moves, the session is over and the notes are not shown. */
      head?: string;
      /** Set when a branch is reviewed against this ref: the session then ends with the branch, not at each commit. */
      base?: string;
      summary?: string;
      files: Record<string, FileNote>;
      /** Notes that name files not in this change. */
      unknownPaths: string[];
      /** Entries in the notes file that could not be used. */
      dropped: number;
    };
