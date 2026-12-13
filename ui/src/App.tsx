import { useCallback, useEffect, useMemo, useState } from 'react';
import type { DiffResponse } from '../../src/types';
import { fetchDiff } from './api';
import { buildAgentPrompt, type ReviewComment } from './comments';
import { Banners } from './components/Banners';
import { BottomBar } from './components/BottomBar';
import { ExportDialog } from './components/ExportDialog';
import { PhoneOverview } from './components/PhoneOverview';
import type { ReviewDraft } from './components/ReviewMenu';
import { ReviewBody } from './components/ReviewBody';
import { ReviewSummaries } from './components/ReviewSummaries';
import { Sidebar } from './components/Sidebar';
import { StaleToast } from './components/StaleToast';
import { TopBar } from './components/TopBar';
import { VerdictStrip } from './components/VerdictStrip';
import { useFileRenderer } from './hooks/useFileRenderer';
import { useDiffWatch } from './hooks/useDiffWatch';
import { useFindingComments } from './hooks/useFindingComments';
import { useFolding } from './hooks/useFolding';
import { useMediaQuery } from './hooks/useMediaQuery';
import { useNavigation } from './hooks/useNavigation';
import { useReviewActions, withReview } from './hooks/useReviewActions';
import { useReviewComments } from './hooks/useReviewComments';
import { useReviewResults } from './hooks/useReviewResults';
import { useViewMode } from './hooks/useViewMode';
import { testsHandoff } from './components/TestsPanel';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function useDiff() {
  const [diff, setDiff] = useState<DiffResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setDiff(await fetchDiff());
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  return { diff, error, loading, load };
}

function diffTotals(diff: DiffResponse | null) {
  let additions = 0;
  let deletions = 0;
  for (const f of diff?.files ?? []) {
    additions += f.additions;
    deletions += f.deletions;
  }
  return { additions, deletions };
}

export function App() {
  const { diff, error, loading, load } = useDiff();
  const changedOnDisk = useDiffWatch(diff);
  const [view, setView] = useViewMode();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [review, setReview] = useState<ReviewDraft>({ verdict: 'comment', summary: '' });
  const [mode, setMode] = useState<'all' | 'since'>('all');
  const compact = useMediaQuery('(max-width: 767px)');

  const folding = useFolding(diff);
  const results = useReviewResults(diff);
  const { since, notesReady } = results;
  const showSince = mode === 'since' && since !== null && !compact;

  const testNote = testsHandoff(results.tests);
  const rc = useReviewComments(diff, since, results.sinceByPath);
  const found = useFindingComments(diff, rc.comments, rc.setComments);
  const nav = useNavigation({ diff, compact, exportOpen, reveal: folding.reveal, closeDrawer: () => setDrawerOpen(false) });
  const actions = useReviewActions({
    diff,
    comments: rc.comments,
    allComments: rc.allComments,
    setComments: rc.setComments,
    review,
    testNote,
    reload: load,
    showAll: () => setMode('all'),
  });

  const totals = useMemo(() => diffTotals(diff), [diff]);

  const jumpToComment = (c: ReviewComment) => {
    setMode(c.touched ? 'since' : 'all');
    nav.jumpTo(c.path, c.side, c.line);
  };

  const summaries = diff && <ReviewSummaries diff={diff} results={results} found={found} onJump={nav.jumpTo} />;
  const renderFile = useFileRenderer({ view, folding, results, rc, found, nav });

  return (
    <div className={`app ${drawerOpen ? 'drawer-open' : ''} ${compact ? 'compact' : ''}`}>
      <TopBar
        diff={diff}
        compact={compact}
        totals={totals}
        view={view}
        onView={setView}
        loading={loading}
        onRefresh={() => void load()}
        drawerOpen={drawerOpen}
        onToggleDrawer={() => setDrawerOpen((o) => !o)}
        commentCount={rc.comments.length}
        onSend={() => void actions.sendToAgent()}
        onExport={() => setExportOpen(true)}
        review={review}
        onReview={(r) => {
          setReview(r);
          setExportOpen(true);
          void actions.markReviewed();
        }}
      />

      <Sidebar
        diff={diff}
        compact={compact}
        pageIndex={nav.pageIndex}
        activePath={nav.activePath}
        sinceFiles={showSince && since ? since.files : null}
        commentCounts={rc.commentCounts}
        problemCounts={results.problemCounts}
        viewed={folding.viewed}
        onSelect={nav.selectFile}
      />
      <div className="scrim" onClick={() => setDrawerOpen(false)} />

      <main className="main" ref={nav.mainRef}>
        {changedOnDisk && <StaleToast onRefresh={() => void load()} />}
        <Banners diff={diff} compact={compact} notice={actions.notice} onDismiss={actions.dismissNotice} error={error} orphaned={rc.orphaned} />
        {compact ? (
          <div ref={nav.pageRef} key={nav.pagePath ?? '\u0000overview'} className={`page ${nav.slideFrom ? `slide-from-${nav.slideFrom}` : ''}`}>
            {nav.currentFile && renderFile(nav.currentFile)}
            {!nav.currentFile && diff && diff.files.length > 0 && (
              <PhoneOverview
                diff={diff}
                totals={totals}
                commentTotal={rc.comments.length}
                commentCounts={rc.commentCounts}
                problemCounts={results.problemCounts}
                onSelect={nav.selectFile}
                verdict={<VerdictStrip diff={diff} results={results} />}
              >
                {summaries}
              </PhoneOverview>
            )}
          </div>
        ) : (
          diff && (
            <ReviewBody
              diff={diff}
              totals={totals}
              viewedCount={folding.viewedCount}
              onCollapseAll={folding.collapseAll}
              onExpandAll={folding.expandAll}
              results={results}
              showSince={showSince}
              onMode={setMode}
              onMarkReviewed={() => void actions.markReviewed()}
              allComments={rc.allComments}
              commentTotal={rc.comments.length}
              onJumpToComment={jumpToComment}
              onToggleResolved={rc.handlers.toggleResolved}
              sinceHandlers={rc.sinceHandlers}
              summaries={summaries}
              renderFile={renderFile}
            />
          )
        )}
      </main>

      {compact && diff && diff.files.length > 0 && (
        <BottomBar
          index={nav.pageIndex}
          total={nav.pages.length}
          label={nav.currentFile ? (nav.currentFile.path.split('/').pop() ?? nav.currentFile.path) : 'Overview'}
          commentCount={rc.comments.length}
          onPrev={nav.prevPage}
          onNext={nav.nextPage}
          onFiles={() => setDrawerOpen(true)}
          onExport={() => setExportOpen(true)}
        />
      )}

      {exportOpen && diff && (
        <ExportDialog
          prompt={withReview(buildAgentPrompt(diff, rc.comments), review, testNote)}
          count={rc.comments.length}
          onClose={() => setExportOpen(false)}
          onClearAll={() => {
            rc.setComments([]);
            setExportOpen(false);
          }}
        />
      )}
    </div>
  );
}
