import { useState } from 'react';
import { parseClass } from '../../../src/tailwind';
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

interface VariantGroup {
  variant: string;
  replaced: { from: string; to: string }[];
  added: string[];
  removed: string[];
}

/** Bucket a change's classes by breakpoint/state prefix ("" first). */
function byVariant(c: ClassChange): VariantGroup[] {
  const groups = new Map<string, VariantGroup>();
  const get = (cls: string) => {
    const v = parseClass(cls).variant;
    if (!groups.has(v)) groups.set(v, { variant: v, replaced: [], added: [], removed: [] });
    return groups.get(v)!;
  };
  for (const r of c.replaced) get(r.to).replaced.push(r);
  for (const a of c.added) get(a).added.push(a);
  for (const r of c.removed) get(r).removed.push(r);
  return [...groups.values()].sort((a, b) => (a.variant === '' ? -1 : b.variant === '' ? 1 : a.variant.localeCompare(b.variant)));
}

const strip = (cls: string, variant: string) => (variant && cls.startsWith(variant) ? cls.slice(variant.length) : cls);

function ClassRow({ c, path, onJump }: { c: ClassChange; path: string; onJump: JumpTo }) {
  const groups = byVariant(c);
  const labelled = groups.length > 1 || groups[0]?.variant !== '';
  return (
    <li className="fe-row fe-class-row">
      <button type="button" className="fe-jump" onClick={() => onJump(path, c.side, c.line)}>
        <code className="fe-name">{c.variant ? c.element : `<${c.element}>`}</code>
        {c.variant && <code className="fe-variant">{c.variant}</code>}
        {c.component && <span className="fe-path">in {c.component}</span>}
        <span className="fe-line">
          {c.kind === 'added' ? 'new · ' : c.kind === 'removed' ? 'removed · was ' : ''}L{c.line}
        </span>
      </button>
      <div className="fe-groups">
        {groups.map((g) => (
          <div key={g.variant} className="fe-group">
            {labelled && <span className="fe-vlabel">{g.variant ? g.variant.slice(0, -1) : 'base'}</span>}
            <span className="chips">
              {g.replaced.map((r) => (
                <code key={`~${r.to}`} className="chip swap" title={`${r.from} → ${r.to}`}>
                  {strip(r.from, g.variant)} → {strip(r.to, g.variant)}
                </code>
              ))}
              {g.added.map((a) => (
                <code key={`+${a}`} className="chip add" title="added">
                  +{labelled ? strip(a, g.variant) : a}
                </code>
              ))}
              {g.removed.map((r) => (
                <code key={`-${r}`} className="chip del" title="removed">
                  −{labelled ? strip(r, g.variant) : r}
                </code>
              ))}
            </span>
          </div>
        ))}
        {c.conflicts.map((g) => (
          <p key={g.join(' ')} className="fe-warn">
            Conflict: <code>{g.join(' ')}</code> set the same property; only one wins.
          </p>
        ))}
        {c.arbitrary.length > 0 && (
          <p className="fe-warn">
            Arbitrary value{c.arbitrary.length === 1 ? '' : 's'}: <code>{c.arbitrary.join(' ')}</code>. Is there a
            design token for {c.arbitrary.length === 1 ? 'it' : 'these'}?
          </p>
        )}
      </div>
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
  const warnCount = withInsights.reduce(
    (n, f) => n + f.frontend!.classChanges.reduce((m, c) => m + c.conflicts.length + (c.arbitrary.length ? 1 : 0), 0),
    0,
  );
  const propCount = components.reduce((n, { c }) => n + (c.status === 'modified' ? c.propsAdded.length + c.propsRemoved.length : 0), 0);
  if (!components.length && !classCount) return null;

  const counts = [
    components.length && `${components.length} component${components.length === 1 ? '' : 's'}`,
    propCount && `${propCount} prop change${propCount === 1 ? '' : 's'}`,
    classCount && `${classCount} element${classCount === 1 ? '' : 's'} with class changes`,
    warnCount && `${warnCount} class warning${warnCount === 1 ? '' : 's'}`,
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
