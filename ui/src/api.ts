import type { ChecksResult, DiffResponse } from '../../src/types';

export async function fetchDiff(): Promise<DiffResponse> {
  const res = await fetch('/api/diff', { cache: 'no-store' });
  const body = (await res.json()) as DiffResponse | { error: string };
  if (!res.ok || 'error' in body) {
    throw new Error('error' in body ? body.error : `Request failed (${res.status})`);
  }
  return body;
}

export async function fetchChecks(): Promise<ChecksResult> {
  const res = await fetch('/api/checks', { cache: 'no-store' });
  const body = (await res.json()) as ChecksResult | { error: string };
  if (!res.ok || 'error' in body) {
    throw new Error('error' in body ? body.error : `Request failed (${res.status})`);
  }
  return body;
}
