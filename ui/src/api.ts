import type { BuildResult, CheckpointResponse, ChecksResult, DiffResponse, ImportsResult, NotesResponse, SinceResponse, TestsResult } from '../../src/types';

export async function fetchDiff(): Promise<DiffResponse> {
  const res = await fetch('/api/diff', { cache: 'no-store' });
  const body = (await res.json()) as DiffResponse | { error: string };
  if (!res.ok || 'error' in body) {
    throw new Error('error' in body ? body.error : `Request failed (${res.status})`);
  }
  return body;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path, { cache: 'no-store' });
  const body = (await res.json()) as T | { error: string };
  if (!res.ok || (typeof body === 'object' && body !== null && 'error' in body && !('status' in body))) {
    throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return body as T;
}

export const fetchChecks = () => getJson<ChecksResult>('/api/checks');
export const fetchImports = () => getJson<ImportsResult>('/api/imports');
export const fetchBuild = () => getJson<BuildResult>('/api/build');
export const fetchTests = () => getJson<TestsResult>('/api/tests');
export const fetchSince = () => getJson<SinceResponse>('/api/since');
/** Hand the review to an agent working in this repository, through a file inside .git. */
export async function postReview(prompt: string): Promise<{ path: string; bytes: number }> {
  const res = await fetch('/api/review', {
    method: 'POST',
    headers: { 'x-thirdeye': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ prompt }),
  });
  const body = (await res.json()) as { path: string; bytes: number } | { error: string };
  if (!res.ok || 'error' in body) throw new Error('error' in body ? body.error : `Request failed (${res.status})`);
  return body;
}
/** The print of the code on disk now, or null when this review cannot change under you (a pull request). */
export async function fetchFingerprint(): Promise<string | null> {
  const body = await getJson<{ fingerprint: string | null }>('/api/fingerprint');
  return body.fingerprint;
}
export const fetchNotes = () => getJson<NotesResponse>('/api/notes');

/** Snapshot the code as reviewed. The custom header is what the server requires of a POST. */
export async function postCheckpoint(): Promise<CheckpointResponse> {
  const res = await fetch('/api/checkpoint', { method: 'POST', headers: { 'x-thirdeye': '1' } });
  const body = (await res.json()) as CheckpointResponse | { error: string };
  if (!res.ok || 'error' in body) throw new Error('error' in body ? body.error : `Request failed (${res.status})`);
  return body;
}
