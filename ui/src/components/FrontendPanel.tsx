import { useMemo, useState } from 'react';
import { parseClass } from '../../../src/tailwind';
import { uiOverview } from '../../../src/summarize';
import type { ClassChange, ComponentChange, FileDiff, FrontendInsights, NotesResponse } from '../../../src/types';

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
  return [...groups.values()].sort(baseFirst);
}

/** The unprefixed classes first, then each breakpoint or state by name. */
function baseFirst(a: VariantGroup, b: VariantGroup): number {
  if (a.variant === b.variant) return 0;
  if (a.variant === '') return -1;
  if (b.variant === '') return 1;
  return a.variant.localeCompare(b.variant);
}

const KIND_PREFIX: Record<ClassChange['kind'], string> = { added: 'new · ', removed: 'removed · was ', changed: '' };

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
          {KIND_PREFIX[c.kind]}L{c.line}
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
  // Folded by default: the summary at the top says what changed, this is every prop and class for anyone who wants it.
  const [open, setOpen] = useState(false);
  if (insights.error) {
    return <p className="fe-panel fe-error">React analysis skipped: {insights.error}</p>;
  }
  const elements = insights.classChanges.length;
  const parts = [
    insights.components.length && `${insights.components.length} component${insights.components.length === 1 ? '' : 's'}`,
    elements && `${elements} element${elements === 1 ? '' : 's'} with class changes`,
  ].filter(Boolean);
  return (
    <div className="fe-panel fe-folded">
      <button type="button" className="agent-row" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>{open ? '\u25be' : '\u25b8'}</span>
        <span className="note-label">Component and style details</span>
        <span className="agent-preview">{parts.join(' · ')}</span>
      </button>
      {open && <FileFrontendDetails path={path} insights={insights} onJump={onJump} />}
    </div>
  );
}

function FileFrontendDetails({ path, insights, onJump }: { path: string; insights: FrontendInsights; onJump: JumpTo }) {
  return (
    <div>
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

const SHOWN = 6;
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/**
 * The UI change at component level: one sentence on its shape, what could break, the existing components that
 * changed (with how far each reaches), and new components grouped by file. thirdeye's facts come first; what a
 * change means for users is the author's claim from the notes, labelled as such.
 */
export function FrontendSummary({ files, notes, onJump }: { files: FileDiff[]; notes: NotesResponse | null; onJump: JumpTo }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const ov = useMemo(() => uiOverview(files), [files]);
  if (!ov.headline) return null;

  const ready = notes?.status === 'ready' ? notes : null;
  const meaningOf = (path: string, name: string) => ready?.files[path]?.components?.[name];
  const shown = all ? ov.changed : ov.changed.slice(0, SHOWN);
  const anyMeaning = ov.changed.some((c) => meaningOf(c.path, c.name)) || ov.added.some((g) => ready?.files[g.path]);

  return (
    <section className="fe-summary ui-summary">
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>{open ? '\u25be' : '\u25b8'}</span>
        <strong>What changed in the UI</strong>
      </button>
      {open && (
        <div className="ui-body">
          <p className="ui-headline">{ov.headline}</p>

          {ov.checks.length > 0 && (
            <div className="ui-block">
              <h4>Worth checking</h4>
              <ul className="ui-checks">
                {ov.checks.map((c) => (
                  <li key={c.text}>
                    <span className={`sev ${c.severity === 'high' ? 'high' : 'medium'}`}>{c.severity === 'high' ? 'High' : 'Medium'}</span>
                    <button type="button" className="fe-jump" onClick={() => onJump(c.path, c.side, c.line)}>
                      {c.text}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {ov.changed.length > 0 && (
            <div className="ui-block">
              <h4>Existing components that changed</h4>
              <ul className="ui-list">
                {shown.map((c) => {
                  const meaning = meaningOf(c.path, c.name);
                  return (
                    <li key={`${c.path}${c.name}`} className="ui-row">
                      <div className="ui-line">
                        <button type="button" className="fe-jump" onClick={() => onJump(c.path, c.side, c.line)}>
                          <code className="fe-name">&lt;{c.name}&gt;</code>
                          <span className="fe-path">{basename(c.path)}</span>
                        </button>
                        {c.usedIn !== undefined && (
                          <span className="ui-reach">{c.usedIn === 0 ? 'not used elsewhere' : `used in ${c.usedIn} other file${c.usedIn === 1 ? '' : 's'}`}</span>
                        )}
                      </div>
                      <p className="ui-facts">{c.facts}</p>
                      {meaning && (
                        <p className="ui-meaning">
                          <span className="note-label">What the AI says it means</span> {meaning}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
              {ov.changed.length > SHOWN && (
                <button type="button" className="btn small ui-more" onClick={() => setAll((a) => !a)}>
                  {all ? 'Show fewer' : `Show ${ov.changed.length - SHOWN} more`}
                </button>
              )}
            </div>
          )}

          {ov.added.length > 0 && (
            <div className="ui-block">
              <h4>New components</h4>
              <ul className="ui-list">
                {ov.added.map((g) => {
                  const what = ready?.files[g.path]?.what;
                  return (
                    <li key={g.path} className="ui-row">
                      <div className="ui-line">
                        <span className="fe-status added">{g.names.length} new</span>
                        <span className="fe-path">{basename(g.path)}</span>
                        <span className="ui-names">
                          {g.names.slice(0, 5).join(', ')}
                          {g.names.length > 5 ? ` and ${g.names.length - 5} more` : ''}
                        </span>
                      </div>
                      {what && (
                        <p className="ui-meaning">
                          <span className="note-label">What the AI says about this file</span> {what}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}

          {ov.removed.length > 0 && (
            <div className="ui-block">
              <h4>Removed</h4>
              <p className="ui-facts">{ov.removed.map((c) => c.name).join(', ')}</p>
            </div>
          )}

          <p className="sec-note">
            {anyMeaning
              ? 'Everything above is what thirdeye found in the code, except the purple lines: those are the AI\'s claims about what a change means for users, which thirdeye cannot know.'
              : 'This is what thirdeye can see in the code. What a change means for users or the business needs the author\'s notes.'}
            {' '}"Used in" counts other files that mention the component's name, not a full call analysis.
          </p>
        </div>
      )}
    </section>
  );
}
