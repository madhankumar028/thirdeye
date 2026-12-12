import { useState } from 'react';
import type { TestsCompare, TestsResult, TestVerdict } from '../../../src/types';

const HEADLINE: Record<TestVerdict, (t: TestsCompare) => string> = {
  clean: (t) => (t.change?.passed != null ? `no regressions, ${t.change.passed} passed` : 'no regressions'),
  regression: (t) => `${t.newlyFailing.length} test${t.newlyFailing.length === 1 ? '' : 's'} fail now that passed before`,
  unnamed: () => 'the tests fail now and passed before',
  flaky: (t) => `${t.flaky.length || 'a'} flaky test${t.flaky.length === 1 ? '' : 's'}, no regression`,
  'already-failing': () => 'already failing on the base, nothing new',
};

const TONE: Record<TestVerdict, 'ok' | 'bad' | 'warn'> = {
  clean: 'ok',
  regression: 'bad',
  unnamed: 'bad',
  flaky: 'warn',
  'already-failing': 'warn',
};

function Names({ title, names, details }: { title: string; names: string[]; details: Record<string, string> }) {
  if (!names.length) return null;
  return (
    <div className="tst-group">
      <h4>{title}</h4>
      <ul className="tst-names">
        {names.map((n) => (
          <li key={n}>
            <code>{n}</code>
            {details[n] && <pre className="tst-why">{details[n]}</pre>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Details({ t }: { t: TestsCompare }) {
  const verdict = t.verdict!;
  return (
    <>
      <Names title="Fail now, passed on the base" names={t.newlyFailing} details={t.details} />
      {verdict === 'unnamed' && (
        <p className="tst-note">
          thirdeye could not read individual test names from this runner's output, so it can only say the suite fails now.
          The end of the output is below.
        </p>
      )}
      <Names title="Failed once, passed on a re-run (flaky)" names={t.flaky} details={t.details} />
      <Names title="Fixed by this change" names={t.fixed} details={{}} />
      {verdict === 'already-failing' && (
        <p className="tst-note">
          The base fails these tests too, so this change did not break them.
          {t.change?.runner === 'unknown' && " thirdeye can't read test names for this runner, so it cannot tell whether the same tests fail."}
        </p>
      )}
      {t.log && (
        <details className="tst-log">
          <summary>End of the test output</summary>
          <pre>{t.log}</pre>
        </details>
      )}
    </>
  );
}

/** What the project's own tests say: the ones that fail now but passed on the base. */
export function TestsSummary({ tests }: { tests: TestsResult | null }) {
  const [userOpen, setOpen] = useState<boolean | null>(null);
  if (!tests || tests.status === 'disabled') return null;
  if (tests.status === 'running') {
    return (
      <section className="fe-summary tst-summary" aria-busy="true">
        <div className="fe-summary-head chk-running">
          <span className="chk-spinner" aria-hidden />
          <strong>Tests</strong>
          <span className="fe-counts">running {tests.command} on the base and on your changes…</span>
        </div>
      </section>
    );
  }
  const t = tests.tests;
  if (t.status === 'failed' || !t.verdict) {
    return (
      <section className="fe-summary tst-summary">
        <div className="fe-summary-head">
          <strong>Tests</strong>
          <span className="fe-counts">could not run</span>
        </div>
        <pre className="tst-fail-log">{t.detail}</pre>
      </section>
    );
  }
  const tone = TONE[t.verdict];
  const open = userOpen ?? tone !== 'ok';
  return (
    <section className={`fe-summary tst-summary tst-${tone}`}>
      <button type="button" className="fe-summary-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden>{open ? '▾' : '▸'}</span>
        <strong>Tests</strong>
        <span className={`verdict ${tone}`}>{HEADLINE[t.verdict](t)}</span>
      </button>
      {open && (
        <div className="tst-body">
          <Details t={t} />
          <p className="sec-note">
            {t.detail} Took {Math.round(t.durationMs / 1000)} s. A passing run only means the tests you have still pass:
            it says nothing about behaviour no test covers.
          </p>
        </div>
      )}
    </section>
  );
}

/** A note for the agent about test regressions, to go ahead of the review comments. Empty when there is nothing to say. */
export function testsHandoff(tests: TestsResult | null): string {
  if (tests?.status !== 'done' || tests.tests.status !== 'ok') return '';
  const t = tests.tests;
  if (t.verdict === 'regression') {
    return [
      `Test results: thirdeye ran \`${t.command}\` on a copy of the base and on a copy of the change. These tests fail now but passed before:`,
      ...t.newlyFailing.map((n) => (t.details[n] ? `- ${n}\n${t.details[n]!.replace(/^/gm, '    ')}` : `- ${n}`)),
      'Fix the code so they pass again. Only change a test if the test itself is wrong, and say so.',
      '',
    ].join('\n');
  }
  if (t.verdict === 'unnamed') {
    return [
      `Test results: thirdeye ran \`${t.command}\` on a copy of the base and on a copy of the change. The suite passed on the base and fails now (individual test names could not be read). End of the output:`,
      '```',
      t.log,
      '```',
      '',
    ].join('\n');
  }
  return '';
}
