import type { BuildResult, ChecksResult, DiffResponse, ImportsResult } from '../../src/types';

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
