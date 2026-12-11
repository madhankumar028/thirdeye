import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CheckProblem, DiffResponse, FileDiff, ImportCost, SecurityFinding } from '../../src/types';
import { fetchBuild, fetchChecks, fetchDiff, fetchImports } from './api';
import { usePolled } from './hooks/usePolled';
import { BundleSummary } from './components/BundlePanel';
import { PrBanner } from './components/PrBanner';
import { ChecksSummary, problemCommentBody } from './components/ChecksPanel';
import {
  anchorKey,
  buildAgentPrompt,
  newId,
  useStoredComments,
  type ReviewComment,
  type Side,
} from './comments';
import { ExportDialog } from './components/ExportDialog';
import { FileList } from './components/FileList';
import { FileView, fileDomId, type ViewMode } from './components/FileView';
import { FrontendSummary } from './components/FrontendPanel';
import { SecuritySummary, findingCommentBody } from './components/SecurityPanel';
import { BottomBar } from './components/BottomBar';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useSwipe } from './hooks/useSwipe';

interface Draft {
  path: string;
  side: Side;
  line: number;
  snippet: string;
}

const VIEW_KEY = 'thirdeye:view';

function initialView(): ViewMode {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(VIEW_KEY);
  } catch {
    /* storage blocked (sandboxed frame, private mode): use the default */
  }
  if (saved === 'unified' || saved === 'split') return saved;
  return window.matchMedia('(min-width: 1100px)').matches ? 'split' : 'unified';
}

export function App() {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<ViewMode>(initialView);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  // Phones show one page at a time: the overview (null) or a single file.
  const compact = useMediaQuery('(max-width: 767px)');
  const [pagePath, setPagePath] = useState<string | null>(null);
  const [slideFrom, setSlideFrom] = useState<'left' | 'right' | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const storageKey = diff ? `thirdeye:comments:${diff.repoRoot}:${diff.base}` : null;
  const [comments, setComments] = useStoredComments(storageKey);

  // Sticky file headers sit below the top bar, whose height changes as it wraps.
  const topbarRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = topbarRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() =>
      document.documentElement.style.setProperty('--topbar-h', `${el.offsetHeight}px`),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDiff(await fetchDiff());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Background results for this diff: type/lint checks, import costs, and the opt-in build comparison.
  const diffStamp = diff?.generatedAt;
  const checks = usePolled(fetchChecks, diffStamp);
  const imports = usePolled(fetchImports, diffStamp);
  const build = usePolled(fetchBuild, diffStamp, 3000);

  const importsByPath = useMemo(() => {
    const map = new Map<string, ImportCost[]>();
    if (imports?.status === 'done') {
      for (const c of imports.imports) {
        for (const file of new Set(c.sites.map((s) => s.file))) map.set(file, [...(map.get(file) ?? []), c]);
      }
    }
    return map;
  }, [imports]);

  const problemsByPath = useMemo(() => {
    const map = new Map<string, CheckProblem[]>();
    if (checks?.status === 'done') {
      for (const p of checks.problems) map.set(p.file, [...(map.get(p.file) ?? []), p]);
    }
    return map;
  }, [checks]);
  const problemCounts = useMemo(() => {
    const map = new Map<string, [number, number]>();
    for (const [path, list] of problemsByPath) {
      map.set(path, [list.length, list.filter((p) => p.severity === 'error').length]);
    }
    return map;
  }, [problemsByPath]);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      /* storage blocked: the choice lasts for this visit only */
    }
  }, [view]);

  const commentsByAnchor = useMemo(() => {
    const map = new Map<string, ReviewComment[]>();
    for (const c of comments) {
      const k = anchorKey(c.path, c.side, c.line);
      map.set(k, [...(map.get(k) ?? []), c]);
    }
    return map;
  }, [comments]);

  const commentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) map.set(c.path, (map.get(c.path) ?? 0) + 1);
    return map;
  }, [comments]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of diff?.files ?? []) {
      additions += f.additions;
      deletions += f.deletions;
    }
    return { additions, deletions };
  }, [diff]);

  // Comments whose file is no longer in the diff are still exported, so nothing is lost.
  const orphaned = useMemo(() => {
    const paths = new Set(diff?.files.map((f) => f.path));
    return comments.filter((c) => !paths.has(c.path)).length;
  }, [comments, diff]);

  const pages: (string | null)[] = useMemo(() => [null, ...(diff?.files.map((f) => f.path) ?? [])], [diff]);
  // A refresh can drop the file on screen; fall back to the overview.
  const pageIndex = Math.max(0, pages.indexOf(pagePath));
  const currentFile = compact && pageIndex > 0 ? diff?.files[pageIndex - 1] : undefined;

  const goToPage = (index: number, from: 'left' | 'right' | null = null) => {
    const target = pages[Math.min(Math.max(index, 0), pages.length - 1)] ?? null;
    setSlideFrom(from);
    setPagePath(target);
    if (target) setActivePath(target);
    window.scrollTo(0, 0);
  };
  const prevPage = () => goToPage(pageIndex - 1, 'left');
  const nextPage = () => goToPage(pageIndex + 1, 'right');

  useSwipe(mainRef, pageRef, {
    enabled: compact,
    canPrev: pageIndex > 0,
    canNext: pageIndex < pages.length - 1,
    onPrev: prevPage,
    onNext: nextPage,
  });

  // Arrow keys page through files on phones with keyboards (and when testing).
  useEffect(() => {
    if (!compact) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('textarea, input') || exportOpen) return;
      if (e.key === 'ArrowLeft' && pageIndex > 0) prevPage();
      if (e.key === 'ArrowRight' && pageIndex < pages.length - 1) nextPage();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const selectFile = (path: string | null) => {
    setDrawerOpen(false);
    if (compact) {
      const i = pages.indexOf(path);
      goToPage(i, i > pageIndex ? 'right' : i < pageIndex ? 'left' : null);
      return;
    }
    if (!path) return;
    setActivePath(path);
    setCollapsed((prev) => {
      if (!prev.has(path)) return prev;
      const next = new Set(prev);
      next.delete(path);
      return next;
    });
    requestAnimationFrame(() =>
      document.getElementById(fileDomId(path))?.scrollIntoView({ block: 'start' }),
    );
  };

  /** Scroll to a line of a file and flash it; falls back to the file header. */
  const jumpTo = (path: string, side: Side, line: number) => {
    selectFile(path);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const section = document.getElementById(fileDomId(path));
        const row = section?.querySelector<HTMLElement>(`tr[data-anchors~="${side}:${line}"]`);
        if (!row) return;
        row.scrollIntoView({ block: 'center' });
        row.classList.remove('flash');
        void row.offsetWidth; // restart the animation
        row.classList.add('flash');
      }),
    );
  };

  const toggleCollapsed = (path: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const handlers = {
    commentsByAnchor,
    draftKey: draft ? anchorKey(draft.path, draft.side, draft.line) : null,
    openDraft: (path: string, side: Side, line: number, snippet: string) =>
      setDraft({ path, side, line, snippet }),
    cancelDraft: () => setDraft(null),
    saveDraft: (body: string) => {
      if (!draft) return;
      setComments((prev) => [
        ...prev,
        { id: newId(), ...draft, body, createdAt: new Date().toISOString() },
      ]);
      setDraft(null);
    },
    updateComment: (id: string, body: string) =>
      setComments((prev) => prev.map((c) => (c.id === id ? { ...c, body } : c))),
    deleteComment: (id: string) => setComments((prev) => prev.filter((c) => c.id !== id)),
  };

  // A security finding becomes an ordinary line comment, so it reaches the agent prompt.
  const hasFindingComment = (path: string, f: SecurityFinding) =>
    comments.some((c) => c.path === path && c.side === 'new' && c.line === f.line && c.body === findingCommentBody(f));
  const commentOnFinding = (path: string, f: SecurityFinding) => {
    if (hasFindingComment(path, f)) return;
    setComments((prev) => [
      ...prev,
      {
        id: newId(),
        path,
        side: 'new',
        line: f.line,
        snippet: f.snippet, // already masked for secrets
        body: findingCommentBody(f),
        createdAt: new Date().toISOString(),
      },
    ]);
  };
  const securityProps = { onJump: jumpTo, onComment: commentOnFinding, hasComment: hasFindingComment };

  // Likewise for a new type or lint problem.
  const hasProblemComment = (p: CheckProblem) =>
    comments.some((c) => c.path === p.file && c.side === 'new' && c.line === p.line && c.body === problemCommentBody(p));
  const commentOnProblem = (p: CheckProblem) => {
    if (hasProblemComment(p)) return;
    const line = diff?.files
      .find((f) => f.path === p.file)
      ?.hunks.flatMap((h) => h.lines)
      .find((l) => l.newNo === p.line && l.type !== 'del');
    setComments((prev) => [
      ...prev,
      {
        id: newId(),
        path: p.file,
        side: 'new',
        line: p.line,
        snippet: line?.content ?? '',
        body: problemCommentBody(p),
        createdAt: new Date().toISOString(),
      },
    ]);
  };
  const checksProps = { checks, onJump: jumpTo, onComment: commentOnProblem, hasComment: hasProblemComment };

  const banners = (
    <>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {orphaned > 0 && (
        <div className="banner">
          {orphaned} comment{orphaned === 1 ? ' is' : 's are'} on files no longer in this diff.
          They are still included in the exported prompt.
        </div>
      )}
      {diff?.pr && <PrBanner pr={diff.pr} />}
      {diff && !diff.files.length && (
        <div className="empty-state">
          <h2>No changes</h2>
          <p>
            {diff.pr
              ? `Pull request #${diff.pr.number} has no file changes.`
              : diff.base === 'working tree'
                ? 'The working tree matches HEAD. Make some changes, or run thirdeye --base main.'
                : `Nothing differs from ${diff.base}.`}
          </p>
        </div>
      )}
    </>
  );

  const renderFile = (f: FileDiff) => (
    <FileView
      key={f.path}
      file={f}
      view={view}
      collapsed={collapsed.has(f.path)}
      onToggle={() => toggleCollapsed(f.path)}
      commentCount={commentCounts.get(f.path) ?? 0}
      onJump={jumpTo}
      onCommentFinding={commentOnFinding}
      hasFindingComment={hasFindingComment}
      problems={problemsByPath.get(f.path) ?? []}
      imports={importsByPath.get(f.path) ?? (f.oldPath ? importsByPath.get(f.oldPath) : undefined) ?? []}
      onCommentProblem={commentOnProblem}
      hasProblemComment={hasProblemComment}
      {...handlers}
    />
  );

  const viewToggle = (
    <div className="segmented" role="group" aria-label="Diff view">
      <button type="button" aria-pressed={view === 'unified'} onClick={() => setView('unified')}>
        Unified
      </button>
      <button type="button" aria-pressed={view === 'split'} onClick={() => setView('split')}>
        Split
      </button>
    </div>
  );

  const refreshButton = (
    <button
      type="button"
      className="btn"
      onClick={() => void load()}
      disabled={loading}
      title="Re-run git diff"
      aria-label="Refresh diff"
    >
      <span aria-hidden>↻</span>
      <span className="label-long">{loading ? ' Loading…' : ' Refresh'}</span>
    </button>
  );

  return (
    <div className={`app ${drawerOpen ? 'drawer-open' : ''} ${compact ? 'compact' : ''}`}>
      <header className="topbar" ref={topbarRef}>
        <div className="title">
          <span className="logo" aria-hidden>
            ◉
          </span>
          <strong className="brand">Thirdeye</strong>
          {diff && (
            <span className="repo">
              {diff.repoName}
              {diff.pr ? (
                <a
                  className="base pr-link"
                  href={diff.pr.url}
                  target="_blank"
                  rel="noreferrer"
                  title={`${diff.pr.title} (opens on GitHub)`}
                >
                  #{diff.pr.number}
                </a>
              ) : (
                <span className="base">{diff.base === 'working tree' ? 'working tree' : `vs ${diff.base}`}</span>
              )}
            </span>
          )}
        </div>
        {compact ? (
          <div className="actions">
            {viewToggle}
            {refreshButton}
          </div>
        ) : (
          <>
            <div className="totals">
              <span className="adds">+{totals.additions}</span>
              <span className="dels">−{totals.deletions}</span>
            </div>
            <div className="actions">
              <button
                type="button"
                className="btn files-toggle"
                aria-expanded={drawerOpen}
                aria-controls="sidebar"
                onClick={() => setDrawerOpen((o) => !o)}
              >
                Files{diff ? ` (${diff.files.length})` : ''}
              </button>
              {viewToggle}
              {refreshButton}
              <button
                type="button"
                className="btn primary"
                disabled={!comments.length}
                onClick={() => setExportOpen(true)}
              >
                Export<span className="label-long"> prompt</span>
                {comments.length ? ` (${comments.length})` : ''}
              </button>
            </div>
          </>
        )}
      </header>

      <aside id="sidebar" className="sidebar">
        {diff && compact && (
          <button
            type="button"
            className={`file-item overview-item ${pageIndex === 0 ? 'active' : ''}`}
            onClick={() => selectFile(null)}
          >
            Overview
          </button>
        )}
        {diff && (
          <FileList
            files={diff.files}
            activePath={compact && pageIndex === 0 ? null : activePath}
            commentCounts={commentCounts}
            problemCounts={problemCounts}
            onSelect={selectFile}
          />
        )}
      </aside>
      <div className="scrim" onClick={() => setDrawerOpen(false)} />

      <main className="main" ref={mainRef}>
        {banners}
        {compact ? (
          <div
            ref={pageRef}
            key={pagePath ?? '\u0000overview'}
            className={`page ${slideFrom ? `slide-from-${slideFrom}` : ''}`}
          >
            {currentFile ? (
              renderFile(currentFile)
            ) : (
              diff &&
              diff.files.length > 0 && (
                <div className="overview">
                  <div className="overview-stats">
                    <span>
                      <strong>{diff.files.length}</strong> files
                    </span>
                    <span className="adds">+{totals.additions}</span>
                    <span className="dels">−{totals.deletions}</span>
                    <span>
                      <strong>{comments.length}</strong> comments
                    </span>
                  </div>
                  <SecuritySummary files={diff.files} {...securityProps} />
                  <BundleSummary imports={imports} build={build} onJump={jumpTo} />
                  <ChecksSummary {...checksProps} />
                  <FrontendSummary files={diff.files} onJump={jumpTo} />
                  <section className="overview-files">
                    <h3>Files</h3>
                    <FileList
                      files={diff.files}
                      activePath={null}
                      commentCounts={commentCounts}
                      problemCounts={problemCounts}
                      onSelect={selectFile}
                    />
                  </section>
                  <p className="tip">
                    Swipe left and right to move between files. Tap a line number to comment.
                  </p>
                </div>
              )
            )}
          </div>
        ) : (
          <>
            {diff && <SecuritySummary files={diff.files} {...securityProps} />}
            {diff && <BundleSummary imports={imports} build={build} onJump={jumpTo} />}
            {diff && <ChecksSummary {...checksProps} />}
            {diff && <FrontendSummary files={diff.files} onJump={jumpTo} />}
            {diff && diff.files.length > 0 && !comments.length && (
              <p className="tip">Tip: tap a line number to leave a comment on that line.</p>
            )}
            {diff?.files.map(renderFile)}
          </>
        )}
      </main>

      {compact && diff && diff.files.length > 0 && (
        <BottomBar
          index={pageIndex}
          total={pages.length}
          label={currentFile ? (currentFile.path.split('/').pop() ?? currentFile.path) : 'Overview'}
          commentCount={comments.length}
          onPrev={prevPage}
          onNext={nextPage}
          onFiles={() => setDrawerOpen(true)}
          onExport={() => setExportOpen(true)}
        />
      )}

      {exportOpen && diff && (
        <ExportDialog
          prompt={buildAgentPrompt(diff, comments)}
          count={comments.length}
          onClose={() => setExportOpen(false)}
          onClearAll={() => {
            setComments([]);
            setExportOpen(false);
          }}
        />
      )}
    </div>
  );
}
