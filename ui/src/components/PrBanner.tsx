import type { PullRequestInfo } from '../../../src/types';

const STATE: Record<PullRequestInfo['state'], string> = { open: 'Open', closed: 'Closed', merged: 'Merged' };

/** Which pull request is under review, and a link to it on GitHub. */
export function PrBanner({ pr }: { pr: PullRequestInfo }) {
  return (
    <div className="pr-banner">
      <div className="pr-title">
        <span className={`pr-state pr-${pr.draft && pr.state === 'open' ? 'draft' : pr.state}`}>
          {pr.draft && pr.state === 'open' ? 'Draft' : STATE[pr.state]}
        </span>
        <a href={pr.url} target="_blank" rel="noreferrer">
          <strong>{pr.title}</strong> <span className="pr-num">#{pr.number}</span>
        </a>
      </div>
      <p className="pr-meta">
        <code>{pr.headRef}</code> into <code>{pr.baseRef}</code>
        {pr.author && <> by {pr.author}</>} · {pr.repo} · read-only
      </p>
      {pr.mode === 'api' && (
        <p className="pr-meta">
          Read through the GitHub API. Run thirdeye inside a clone of {pr.repo} to also see bundle size.
        </p>
      )}
    </div>
  );
}
