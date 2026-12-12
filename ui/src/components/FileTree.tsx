import { useMemo, useState } from 'react';
import type { FileDiff } from '../../../src/types';
import { ChevronDown, ChevronRight, FileIcon, FolderIcon, SearchIcon } from './icons';

interface Props {
  files: FileDiff[];
  activePath: string | null;
  commentCounts: Map<string, number>;
  viewed: Set<string>;
  /** New type and lint problems per file: [total, errors]. */
  problemCounts?: Map<string, [number, number]>;
  onSelect: (path: string) => void;
}

interface DirNode {
  kind: 'dir';
  /** Display name; single-child chains are joined ("src/components"). */
  name: string;
  /** Full path, used as the expand/collapse key. */
  path: string;
  children: Node[];
}
interface FileNode {
  kind: 'file';
  name: string;
  file: FileDiff;
}
type Node = DirNode | FileNode;

function buildTree(files: FileDiff[]): Node[] {
  const root: DirNode = { kind: 'dir', name: '', path: '', children: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let dir = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const path = parts.slice(0, i + 1).join('/');
      let next = dir.children.find((c): c is DirNode => c.kind === 'dir' && c.path === path);
      if (!next) {
        next = { kind: 'dir', name: parts[i] ?? '', path, children: [] };
        dir.children.push(next);
      }
      dir = next;
    }
    dir.children.push({ kind: 'file', name: parts[parts.length - 1] ?? file.path, file });
  }
  const tidy = (nodes: Node[]): Node[] => {
    for (const n of nodes) {
      if (n.kind !== 'dir') continue;
      // GitHub joins folders that only contain one folder.
      for (let only = n.children[0]; n.children.length === 1 && only?.kind === 'dir'; only = n.children[0]) {
        n.name = `${n.name}/${only.name}`;
        n.path = only.path;
        n.children = only.children;
      }
      n.children = tidy(n.children);
    }
    return nodes.sort(foldersFirst);
  };
  return tidy(root.children);
}

/** Folders before files, then by name. */
function foldersFirst(a: { kind: string; name: string }, b: { kind: string; name: string }): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
  return a.name.localeCompare(b.name);
}

/** GitHub-style file tree with a filter box, shown in the desktop sidebar. */
export function FileTree({ files, activePath, commentCounts, viewed, problemCounts, onSelect }: Props) {
  const [filter, setFilter] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const q = filter.trim().toLowerCase();
  const shown = useMemo(() => (q ? files.filter((f) => f.path.toLowerCase().includes(q)) : files), [files, q]);
  const tree = useMemo(() => buildTree(shown), [shown]);

  const toggle = (path: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const renderNodes = (nodes: Node[], depth: number) =>
    nodes.map((n) => {
      const pad = { paddingLeft: 8 + depth * 14 };
      if (n.kind === 'dir') {
        const open = q ? true : !closed.has(n.path);
        return (
          <li key={`d:${n.path}`}>
            <button type="button" className="tree-row tree-dir" style={pad} aria-expanded={open} onClick={() => toggle(n.path)}>
              <span className="tree-caret">{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
              <FolderIcon className="tree-folder" size={16} />
              <span className="tree-name">{n.name}</span>
            </button>
            {open && <ul className="tree-children">{renderNodes(n.children, depth + 1)}</ul>}
          </li>
        );
      }
      const f = n.file;
      const count = commentCounts.get(f.path) ?? 0;
      const secCount = f.security?.length ?? 0;
      const riskCount = f.risks?.length ?? 0;
      const [probCount] = problemCounts?.get(f.path) ?? [0, 0];
      return (
        <li key={`f:${f.path}`}>
          <button
            type="button"
            className={`tree-row tree-file ${activePath === f.path ? 'active' : ''} ${viewed.has(f.path) ? 'is-viewed' : ''}`}
            style={{ paddingLeft: pad.paddingLeft + 16 }}
            onClick={() => onSelect(f.path)}
            title={f.path}
          >
            <FileIcon className="tree-fileicon" size={16} />
            <span className="tree-name">{n.name}</span>
            <span className={`tree-dot ${f.status}`} role="img" aria-label={f.status} title={f.status} />
            <span className="tree-meta">
              {secCount > 0 && <span className="sec-count" title={`${secCount} security finding(s)`}>⚠ {secCount}</span>}
              {riskCount > 0 && <span className="risk-count" title={`${riskCount} AI review flag(s)`}>⚑ {riskCount}</span>}
              {probCount > 0 && <span className="chk-count" title={`${probCount} new type/lint problem(s)`}>✕ {probCount}</span>}
              {count > 0 && <span className="comment-count">💬 {count}</span>}
              {viewed.has(f.path) && (
                <span className="tree-viewed" title="Viewed" aria-label="Viewed">
                  ✓
                </span>
              )}
            </span>
          </button>
        </li>
      );
    });

  return (
    <nav className="file-tree" aria-label="Changed files">
      <div className="tree-filter-wrap">
        <SearchIcon className="tree-search" size={14} />
      <input
        type="search"
        className="tree-filter"
        placeholder="Filter changed files"
        aria-label="Filter changed files"
        value={filter}
        onChange={(e) => setFilter(e.target.value)}
      />
      </div>
      {tree.length ? <ul className="tree-root">{renderNodes(tree, 0)}</ul> : <p className="tree-empty">No matching files.</p>}
    </nav>
  );
}
