import { useState } from 'react';
import type { BuildCompare, BuildResult, ImportCost, ImportsResult, Size } from '../../../src/types';
import type { JumpTo } from './FrontendPanel';

export function formatBytes(n: number): string {
  const a = Math.abs(n);
  if (a < 1024) return `${n} B`;
  return `${(n / 1024).toFixed(a < 10 * 1024 ? 1 : 0)} KB`;
}

function signed(n: number): string {
  if (n > 0) return `+${formatBytes(n)}`;
  return n < 0 ? `−${formatBytes(-n)}` : '±0 B';
}

function deltaClass(n: number): string {
  if (n > 0) return 'bd-up';
  return n < 0 ? 'bd-down' : 'bd-flat';
}

/** Counted in the headline: measurable, loaded up front, and not already imported elsewhere. */
export const countsTowardTotal = (c: ImportCost) => !c.error && !c.lazy && c.usedElsewhere === 0;

const STATUS: Record<ImportCost['status'], string> = { added: 'New', removed: 'Removed', changed: 'Changed' };

function names(list: string[]): string {
  if (!list.length) return 'side effects only';
  if (list.includes('*')) return 'whole module';
  return `{ ${list.join(', ')} }`;
}

function ImportRow({ c, paths, onJump }: { c: ImportCost; paths?: string[]; onJump: JumpTo }) {
  const sites = paths ? c.sites.filter((s) => paths.includes(s.file)) : c.sites;
  const size = (s: Size | null) => (s ? formatBytes(s.gzip) : '—');
  return (
    <li className="bd-row">
      <div className="bd-head">
        <code className="bd-spec">{c.specifier}</code>
        <span className={`bd-chip bd-${c.status}`}>{STATUS[c.status]}</span>
        {c.lazy && (
          <span className="bd-chip bd-lazy" title="Loaded with import(), so not part of the initial bundle">
            Lazy
          </span>
        )}
        <span className={`bd-delta ${c.error ? 'bd-flat' : deltaClass(c.delta)}`}>{c.error ? 'n/a' : signed(c.delta)}</span>
      </div>
      <p className="bd-meta">
        {c.status === 'changed'
          ? `${names(c.namesBefore)} → ${names(c.namesAfter)}`
          : names(c.status === 'removed' ? c.namesBefore : c.namesAfter)}
        {!c.error && (
          <span className="bd-sizes">
            {' '}
            · {size(c.before)} → {size(c.after)} gzipped
          </span>
        )}
      </p>
      {c.usedElsewhere > 0 && !c.error && (
        <p className="bd-note">
          Also imported by {c.usedElsewhere} other file{c.usedElsewhere === 1 ? '' : 's'}, so it's likely in your
          bundle already and the real change is smaller.
        </p>
      )}
      {c.hint && <p className="bd-hint">{c.hint}</p>}
      {c.error && <p className="bd-note">{c.error}</p>}
      {sites.length > 0 && (
        <div className="bd-sites">
          {sites.map((s) => (
            <button
              key={`${s.side}:${s.file}:${s.line}`}
              type="button"
              className="fe-jump bd-site"
              onClick={() => onJump(s.file, s.side, s.line)}
            >
              {paths ? 'L' : `${s.file}:`}
              {s.line}
              {s.side === 'old' ? ' (removed)' : ''}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

export function FileBundlePanel({ paths, imports, onJump }: { paths: string[]; imports: ImportCost[]; onJump: JumpTo }) {
  return (
    <div className="fe-panel bd-panel">
      <section>
        <h4>Bundle size</h4>
        <ul>
          {imports.map((c) => (
            <ImportRow key={c.specifier} c={c} paths={paths} onJump={onJump} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function BuildSection({ build }: { build: BuildCompare }) {
  if (build.status === 'failed') {
    return (
      <div className="bd-build">
        <h4>Build comparison</h4>
        <p className="bd-note">Couldn't compare builds.</p>
        <pre className="bd-log">{build.detail}</pre>
      </div>
    );
  }
  const changed = build.files.filter((f) => (f.after?.gzip ?? 0) !== (f.before?.gzip ?? 0));
  const shown = changed.slice(0, 12);
  const row = (label: string, [b, a]: [Size, Size]) =>
    b.gzip || a.gzip ? (
      <tr>
        <th scope="row">{label}</th>
        <td>{formatBytes(b.gzip)}</td>
        <td>{formatBytes(a.gzip)}</td>
        <td className={deltaClass(a.gzip - b.gzip)}>{signed(a.gzip - b.gzip)}</td>
      </tr>
    ) : null;
  return (
    <div className="bd-build">
      <h4>Build comparison</h4>
      <table className="bd-table">
        <thead>
          <tr>
            <th scope="col">gzipped</th>
            <th scope="col">Base</th>
            <th scope="col">Change</th>
            <th scope="col">Δ</th>
          </tr>
        </thead>
        <tbody>
          {build.totals && row('JavaScript', build.totals.js)}
          {build.totals && row('CSS', build.totals.css)}
        </tbody>
      </table>
      {shown.length > 0 && (
        <table className="bd-table bd-files">
          <thead>
            <tr>
              <th scope="col">Output file</th>
              <th scope="col">Base</th>
              <th scope="col">Change</th>
              <th scope="col">Δ</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((f) => {
              const d = (f.after?.gzip ?? 0) - (f.before?.gzip ?? 0);
              return (
                <tr key={f.name}>
                  <th scope="row">
                    <code>{f.name}</code>
                    {f.count > 1 && <span className="bd-count"> ×{f.count}</span>}
                  </th>
                  <td>{f.before ? formatBytes(f.before.gzip) : 'new'}</td>
                  <td>{f.after ? formatBytes(f.after.gzip) : 'gone'}</td>
                  <td className={deltaClass(d)}>{signed(d)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <p className="sec-note bd-foot">
        {changed.length > shown.length && `${changed.length - shown.length} more changed files not shown. `}
        {build.files.length > changed.length &&
          `${build.files.length - changed.length} output file${build.files.length - changed.length === 1 ? '' : 's'} unchanged. `}
        {build.detail} Took {Math.round(build.durationMs / 1000)} s.
      </p>
    </div>
  );
}

interface SummaryProps {
  imports: ImportsResult | null;
  build: BuildResult | null;
  onJump: JumpTo;
}

export function BundleSummary({ imports, build, onJump }: SummaryProps) {
  const [userOpen, setOpen] = useState<boolean | null>(null);
  const list = imports?.status === 'done' ? imports.imports : [];
  const building = build?.status === 'running';
  const hasBuild = build?.status === 'done';
  if (!imports) return null;
  if (imports.status === 'done' && !list.length && !imports.error && !building && !hasBuild) return null;

  const initial = list.filter(countsTowardTotal).reduce((s, c) => s + c.delta, 0);
  const lazy = list.filter((c) => !c.error && c.lazy && c.usedElsewhere === 0).reduce((s, c) => s + c.delta, 0);
  const failed = imports.status === 'done' && !!imports.error && !list.length;
  let counts: string;
  if (imports.status === 'running') counts = 'measuring imports…';
  else if (failed) counts = 'not measured';
  else counts = [`${signed(initial)} initial`, lazy ? `${signed(lazy)} lazy` : ''].filter(Boolean).join(' · ');
  const open = userOpen ?? false; // cards start collapsed; the header carries the counts

  return (
    <section className="fe-summary bd-summary" aria-busy={imports.status === 'running' || building}>
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <strong>Bundle size</strong>
        <span className={`fe-counts ${imports.status === 'done' && !failed ? deltaClass(initial) : ''}`}>{counts}</span>
      </button>
      {open && (
        <>
          {imports.status === 'done' && imports.error && <p className="bd-note bd-pad">{imports.error}</p>}
          {list.length > 0 && (
            <ul>
              {list.map((c) => (
                <ImportRow key={c.specifier} c={c} onJump={onJump} />
              ))}
            </ul>
          )}
          {building && (
            <p className="bd-building">
              <span className="chk-spinner" aria-hidden /> Building base and change with <code>{build.command}</code>. This
              can take a few minutes.
            </p>
          )}
          {hasBuild && <BuildSection build={build.build} />}
          {!failed && (
            <p className="sec-note">
              Each import the change adds, removes or changes, bundled on its own: minified, tree-shaken and gzipped,
              with peer dependencies left out. The headline counts imports loaded up front that no other file already
              uses.
            </p>
          )}
        </>
      )}
    </section>
  );
}
