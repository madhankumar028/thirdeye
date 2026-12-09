import { useState } from 'react';
import type { ClassChange, ComponentChange, FileDiff, FrontendInsights } from '../../../src/types';

export type JumpTo = (path: string, side: 'old' | 'new', line: number) => void;

const STATUS_LABEL: Record<ComponentChange['status'], string> = {
  added: 'New',
  removed: 'Removed',
  modified: 'Changed',
};

function Chips({ added, removed }: { added: string[]; removed: string[] }) {
  if (!added.length && !removed.length) return null;
  return (
    <span className="chips">
      {added.map((p) => (
        <code key={`+${p}`} className="chip add" title="added">
          +{p}
        </code>
      ))}
      {removed.map((p) => (
        <code key={`-${p}`} className="chip del" title="removed">
          −{p}
        </code>
      ))}
    </span>
  );
}

function ComponentRow({ c, path, onJump, showPath }: { c: ComponentChange; path: string; onJump: JumpTo; showPath?: boolean }) {
  const side = c.status === 'removed' ? 'old' : 'new';
  return (
    <li className="fe-row">
      <span className={`fe-status ${c.status}`}>{STATUS_LABEL[c.status]}</span>
      <button type="button" className="fe-jump" onClick={() => onJump(path, side, c.line)}>
        <code className="fe-name">&lt;{c.name}&gt;</code>
        {showPath && <span className="fe-path">{path}</span>}
        <span className="fe-line">{side === 'old' ? 'was ' : ''}L{c.line}</span>
      </button>
      {c.status === 'modified' ? (
        <Chips added={c.propsAdded} removed={c.propsRemoved} />
      ) : (
        c.props.length > 0 && (
          <span className="chips muted">
            {c.props.map((p) => (
              <code key={p} className="chip">
                {p}
              </code>
            ))}
          </span>
        )
      )}
    </li>
  );
}

function ClassRow({ c, path, onJump }: { c: ClassChange; path: string; onJump: JumpTo }) {
  return (
    <li className="fe-row">
      <button type="button" className="fe-jump" onClick={() => onJump(path, c.side, c.line)}>
        <code className="fe-name">&lt;{c.element}&gt;</code>
        {c.component && <span className="fe-path">in {c.component}</span>}
        <span className="fe-line">
          {c.kind === 'added' ? 'new · ' : c.kind === 'removed' ? 'removed · was ' : ''}L{c.line}
        </span>
      </button>
      <Chips added={c.added} removed={c.removed} />
    </li>
  );
}

/** React components, props and class changes for one file, shown above its diff. */
export function FileFrontendPanel({ path, insights, onJump }: { path: string; insights: FrontendInsights; onJump: JumpTo }) {
  if (insights.error) {
    return <p className="fe-panel fe-error">React analysis skipped: {insights.error}</p>;
  }
  return (
    <div className="fe-panel">
      {insights.components.length > 0 && (
        <section>
          <h4>Components</h4>
          <ul>
            {insights.components.map((c) => (
              <ComponentRow key={`${c.status}${c.name}`} c={c} path={path} onJump={onJump} />
            ))}
          </ul>
        </section>
      )}
      {insights.classChanges.length > 0 && (
        <section>
          <h4>Classes</h4>
          <ul>
            {insights.classChanges.map((c, i) => (
              <ClassRow key={i} c={c} path={path} onJump={onJump} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Every changed React component across the diff, at the top of the review. */
export function FrontendSummary({ files, onJump }: { files: FileDiff[]; onJump: JumpTo }) {
  const [open, setOpen] = useState(true);
  const withInsights = files.filter((f) => f.frontend && !f.frontend.error);
  const components = withInsights.flatMap((f) => f.frontend!.components.map((c) => ({ c, path: f.path })));
  const classCount = withInsights.reduce((n, f) => n + f.frontend!.classChanges.length, 0);
  const propCount = components.reduce((n, { c }) => n + (c.status === 'modified' ? c.propsAdded.length + c.propsRemoved.length : 0), 0);
  if (!components.length && !classCount) return null;

  const counts = [
    components.length && `${components.length} component${components.length === 1 ? '' : 's'}`,
    propCount && `${propCount} prop change${propCount === 1 ? '' : 's'}`,
    classCount && `${classCount} element${classCount === 1 ? '' : 's'} with class changes`,
  ].filter(Boolean);

  return (
    <section className="fe-summary">
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <strong>React changes</strong>
        <span className="fe-counts">{counts.join(' · ')}</span>
      </button>
      {open && components.length > 0 && (
        <ul>
          {components.map(({ c, path }) => (
            <ComponentRow key={`${path}${c.status}${c.name}`} c={c} path={path} onJump={onJump} showPath />
          ))}
        </ul>
      )}
    </section>
  );
}
