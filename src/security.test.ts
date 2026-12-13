import assert from 'node:assert/strict';
import { test } from 'node:test';
import { maskSecrets, scanSecurity } from './security.js';
import type { FileDiff } from './types.js';

/** A file whose diff adds exactly these lines (numbered from 1). */
function added(path: string, lines: string[], status: FileDiff['status'] = 'modified'): FileDiff {
  return {
    path,
    oldPath: status === 'added' ? null : path,
    newPath: path,
    status,
    binary: false,
    additions: lines.length,
    deletions: 0,
    hunks: [
      {
        header: '',
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: lines.length,
        section: '',
        lines: lines.map((content, i) => ({ type: 'add' as const, content, newNo: i + 1 })),
      },
    ],
  };
}

const rules = (path: string, lines: string[], code: string | null = null) =>
  scanSecurity(added(path, lines), code ?? lines.join('\n')).map((f) => f.rule);

const flags = (path: string, line: string) => rules(path, [line]);

test('flags injection sinks and leaves safe look-alikes alone', () => {
  const cases: [string, string, string | null][] = [
    ['a.ts', 'el.innerHTML = userInput;', 'dom-xss-sink'],
    ['a.ts', "el.innerHTML = '';", null],
    ['a.ts', 'el.insertAdjacentHTML("beforeend", html);', 'dom-xss-sink'],
    ['a.ts', 'if (el.innerHTML === x) {}', null],
    ['a.vue', '<div v-html="post.body"></div>', 'template-raw-html'],
    ['a.tsx', '<a href="javascript:void(0)">x</a>', 'javascript-url'],
    ['a.ts', 'const r = eval(expr);', 'eval'],
    ['a.ts', 'const f = new Function("a", body);', 'eval'],
    ['a.ts', 'const r = model.evaluate(x); retrieval(x);', null],
    ['a.ts', 'setTimeout("tick()", 100);', 'string-timer'],
    ['a.ts', 'setTimeout(() => tick(), 100);', null],
    ['a.ts', 'db.query(`SELECT * FROM users WHERE id = ${id}`);', 'sql-injection'],
    ['a.ts', 'db.query("SELECT * FROM users WHERE id = " + id);', 'sql-injection'],
    ['a.py', 'cur.execute(f"DELETE FROM users WHERE id = {uid}")', 'sql-injection'],
    ['a.ts', 'db.query(sql`SELECT * FROM users WHERE id = ${id}`);', null],
    ['a.ts', 'db.query("SELECT * FROM users WHERE id = $1", [id]);', null],
    ['a.ts', 'exec(`git log ${branch}`);', 'command-injection'],
    ['a.ts', "execFile('git', ['log', branch]);", null],
  ];
  for (const [path, line, rule] of cases) {
    const got = flags(path, line);
    if (rule) assert.ok(got.includes(rule), `${line} → expected ${rule}, got ${got}`);
    else assert.deepEqual(got, [], `${line} → expected nothing, got ${got}`);
  }
});

test('flags access-control, crypto, config and auth problems', () => {
  const cases: [string, string][] = [
    ['res.sendFile(path.join(dir, req.query.file));', 'path-traversal'],
    ['res.redirect(req.query.next);', 'open-redirect'],
    ['window.location.href = params.get("next");'.replace('params.get', 'searchParams.get'), 'open-redirect'],
    ["frame.contentWindow.postMessage(data, '*');", 'postmessage-wildcard'],
    ['const key = process.env.NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY;', 'public-env-secret'],
    ["crypto.createHash('md5').update(password)", 'weak-hash'],
    ['const resetToken = Math.random().toString(36);', 'insecure-random'],
    ["jwt.verify(t, k, { algorithms: ['none'] })", 'jwt-none'],
    ["app.use(cors({ origin: '*' }))", 'cors-wildcard'],
    ["res.setHeader('Access-Control-Allow-Origin', '*')", 'cors-wildcard'],
    ['res.cookie("sid", id, { httpOnly: false })', 'insecure-cookie'],
    ['https.request({ rejectUnauthorized: false })', 'tls-disabled'],
    ["localStorage.setItem('accessToken', token)", 'token-in-web-storage'],
  ];
  for (const [line, rule] of cases) assert.ok(flags('a.ts', line).includes(rule), `${line} → ${rule}`);
  assert.deepEqual(flags('a.ts', "localStorage.setItem('theme', 'dark')"), []);
  assert.deepEqual(flags('a.ts', 'const id = Math.random();'), []);
  assert.deepEqual(flags('a.ts', "app.use(cors({ origin: ['https://app.example.com'] }))"), []);
  assert.deepEqual(flags('a.ts', '// el.innerHTML = userInput;'), [], 'code rules skip comments');
});

test('finds hardcoded secrets, masks them, and skips placeholders', () => {
  const [f] = scanSecurity(added('a.ts', ['const stripe = "sk_live_51HxQ2aBcDeFgHiJkLmNoPqRsT";']), null);
  assert.equal(f?.rule, 'hardcoded-secret');
  assert.ok(!f?.snippet.includes('51HxQ2aBcDeFgHiJkLmNoPqRsT'), `secret masked: ${f?.snippet}`);
  assert.ok(flags('a.ts', 'const apiKey = "a8f5f167f44f4964e6c998dee827110c";').includes('hardcoded-secret'));
  assert.ok(flags('a.ts', '// token: ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789').includes('hardcoded-secret'));
  assert.deepEqual(flags('a.ts', 'const apiKey = process.env.API_KEY;'), []);
  assert.deepEqual(flags('a.ts', 'const password = "your-password-here";'), []);
  assert.deepEqual(flags('a.ts', 'const passwordLabel = "Password";'), []);
});

test('flags committed .env files and their secret values, but not examples', () => {
  const env = scanSecurity(added('.env.local', ['DATABASE_PASSWORD=hunter2hunter2', 'PORT=3000'], 'added'), null);
  assert.deepEqual(env.map((f) => [f.rule, f.line]), [['hardcoded-secret', 1], ['env-file-committed', 1]]);
  assert.deepEqual(scanSecurity(added('.env.example', ['DATABASE_PASSWORD=changeme'], 'added'), null), []);
});

test('dangerouslySetInnerHTML: multi-line sanitiser is safe, raw HTML is flagged', () => {
  const unsafe = ['export const A = ({ html }) => (', '  <div dangerouslySetInnerHTML={{ __html: html }} />', ');'];
  assert.deepEqual(rules('a.tsx', unsafe), ['dangerously-set-inner-html']);
  const safe = [
    'export const A = ({ html }) => (',
    '  <div',
    '    dangerouslySetInnerHTML={{',
    '      __html: DOMPurify.sanitize(html),',
    '    }}',
    '  />',
    ');',
  ];
  assert.deepEqual(rules('a.tsx', safe), []);
  assert.deepEqual(rules('a.tsx', ['export const A = () => <style dangerouslySetInnerHTML={{ __html: "a{}" }} />']), []);
});

test('only lines added by the change are checked', () => {
  const file = added('a.ts', ['const ok = 1;']);
  // eval exists in the file but on an unchanged line.
  assert.deepEqual(scanSecurity(file, 'const ok = 1;\neval(x);'), []);
});

test('masks secret values but keeps names readable', () => {
  assert.equal(maskSecrets('NEXT_PUBLIC_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiJ9.x'), 'NEXT_PUBLIC_SERVICE_ROLE_KEY=eyJh••••');
  assert.equal(maskSecrets('const STRIPE_KEY = "sk_live_51HxQ2aBcDeFgHiJ";'), 'const STRIPE_KEY = "sk_l••••";');
  assert.equal(maskSecrets('// token: ghp_aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789'), '// token: ghp_••••');
  const env = scanSecurity(added('.env.local', ['NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY=eyJhbGciOiJIUzI1NiJ9.service'], 'added'), null);
  assert.ok(env.length >= 2);
  for (const f of env) assert.ok(!f.snippet.includes('IUzI1NiJ9'), `${f.rule} masks: ${f.snippet}`);
});

test('JSON-LD script with JSON.stringify is not flagged; other raw HTML still is', () => {
  const ld = '<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />';
  assert.deepEqual(rules('a.tsx', [`export const A = () => ${ld};`]), []);
  // Look-alikes that must still be flagged.
  const div = '<div dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />';
  assert.deepEqual(rules('a.tsx', [`export const A = () => ${div};`]), ['dangerously-set-inner-html']);
  const plain = '<script type="text/javascript" dangerouslySetInnerHTML={{ __html: JSON.stringify(schema) }} />';
  assert.deepEqual(rules('a.tsx', [`export const A = () => ${plain};`]), ['dangerously-set-inner-html']);
  const raw = '<script type="application/ld+json" dangerouslySetInnerHTML={{ __html: userHtml }} />';
  assert.deepEqual(rules('a.tsx', [`export const A = () => ${raw};`]), ['dangerously-set-inner-html']);
});

test('MD5 or SHA-1 is flagged only next to something sensitive, not as a fingerprint', () => {
  assert.deepEqual(rules('a.ts', ["const h = createHash('sha1').update(password).digest('hex');"]), ['weak-hash']);
  assert.deepEqual(rules('a.ts', ["const sig = crypto.createHash('md5').update(token).digest('hex');"]), ['weak-hash']);
  assert.deepEqual(rules('a.ts', ["const hashText = (text: string) => createHash('sha1').update(text).digest('hex');"]), []);
  assert.deepEqual(rules('a.ts', ["const etag = createHash('md5').update(body).digest('hex');"]), []);
});
