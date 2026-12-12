import { useMemo } from 'react';
import type { CheckProblem, DiffResponse, ImportCost } from '../../../src/types';
import { fetchBuild, fetchChecks, fetchImports, fetchNotes, fetchSince, fetchTests } from '../api';
import { usePolled } from './usePolled';

/** Everything computed in the background for this diff, and the per-file lookups the screen needs. */
export function useReviewResults(diff: DiffResponse | null) {
  const stamp = diff?.generatedAt;
  const checks = usePolled(fetchChecks, stamp);
  const imports = usePolled(fetchImports, stamp);
  const build = usePolled(fetchBuild, stamp, 3000);
  const tests = usePolled(fetchTests, stamp, 3000);
  // The AI's own notes on the change, if it wrote any.
  const notes = usePolled(fetchNotes, stamp);
  const notesReady = notes?.status === 'ready' ? notes : null;
  // What changed since the reviewer last marked the code reviewed.
  const sinceResult = usePolled(fetchSince, stamp);
  const since = sinceResult?.status === 'ready' ? sinceResult : null;

  const sinceByPath = useMemo(() => new Map((since?.files ?? []).map((f) => [f.path, f])), [since]);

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

  return { checks, imports, build, tests, notes, notesReady, since, sinceByPath, importsByPath, problemsByPath, problemCounts };
}

export type ReviewResults = ReturnType<typeof useReviewResults>;
