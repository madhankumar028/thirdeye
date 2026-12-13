import { calleeName, children, parseSource, type AstNode } from './frontend.js';
import type { FileDiff, SecurityFinding, Severity } from './types.js';

// Heuristic, rule-based checks for common OWASP Top 10 (2021) problems on the
// lines a change adds. Not a replacement for a SAST tool: the aim is to point
// a human reviewer at lines that deserve a second look.

const A01 = 'A01:2021 Broken Access Control';
const A02 = 'A02:2021 Cryptographic Failures';
const A03 = 'A03:2021 Injection';
const A05 = 'A05:2021 Security Misconfiguration';
const A07 = 'A07:2021 Identification and Authentication Failures';
const A10 = 'A10:2021 Server-Side Request Forgery';

interface LineRule {
  rule: string;
  title: string;
  owasp: string;
  severity: Severity;
  advice: string;
  test: (line: string, path: string) => boolean;
  /** Secrets: match even in comments, and mask the value in the snippet. */
  secret?: boolean;
}

const PLACEHOLDER = /^(x+|\*+|your[_-]|changeme|change[_-]me|example|placeholder|dummy|test|todo|redacted|<|\$\{|\{\{|process\.env|import\.meta\.env|os\.environ)/i;

const SECRET_VALUE =
  /\b([A-Za-z0-9_]*(?:api[_-]?key|secret|passw(?:or)?d|private[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)[A-Za-z0-9_]*)\b["']?\s*[:=]\s*["'`]([^"'`\s]{8,})["'`]/i;

const SQL = /\b(select\s[\s\S]*\sfrom|insert\s+into|update\s+[\w."`]+\s+set|delete\s+from)\b/i;

const isComment = (line: string) => /^\s*(\/\/|\/\*|\*|#|<!--)/.test(line);
const code = (fn: (line: string, path: string) => boolean) => (line: string, path: string) =>
  !isComment(line) && fn(line, path);

const RULES: LineRule[] = [
  // ---- A03 Injection: XSS ----
  {
    rule: 'dom-xss-sink',
    title: 'HTML written into the DOM',
    owasp: A03,
    severity: 'high',
    advice: 'Set textContent, or sanitise the HTML (e.g. DOMPurify.sanitize) before inserting it.',
    test: code((l) => {
      if (/\.(innerHTML|outerHTML)\s*\+?=(?!=)/.test(l)) {
        // Assigning a constant string (often '' to clear) is safe.
        return !/\.(innerHTML|outerHTML)\s*=\s*(["'])[^"'$]*\2\s*;?\s*$/.test(l);
      }
      return /\binsertAdjacentHTML\s*\(|\bdocument\.write(ln)?\s*\(/.test(l);
    }),
  },
  {
    rule: 'template-raw-html',
    title: 'Raw HTML in a template (v-html / {@html})',
    owasp: A03,
    severity: 'high',
    advice: 'Render text instead, or sanitise the HTML before binding it.',
    test: code((l) => /\bv-html\s*=|\{@html\s/.test(l)),
  },
  {
    rule: 'javascript-url',
    title: 'javascript: URL',
    owasp: A03,
    severity: 'high',
    advice: 'Use an event handler instead of a javascript: URL, and validate URL schemes from user data.',
    test: code((l) => /\b(href|src|action|formAction)\s*=\s*\{?\s*["'`]\s*javascript:/i.test(l)),
  },
  // ---- A03 Injection: code, SQL, command ----
  {
    rule: 'eval',
    title: 'Dynamic code execution (eval / new Function)',
    owasp: A03,
    severity: 'high',
    advice: 'Avoid eval and new Function; parse data with JSON.parse or use a lookup table.',
    test: code((l) => /(^|[^\w.$])eval\s*\(|\bnew\s+Function\s*\(/.test(l)),
  },
  {
    rule: 'string-timer',
    title: 'setTimeout / setInterval with a string',
    owasp: A03,
    severity: 'medium',
    advice: 'Pass a function, not a string, so no code is evaluated.',
    test: code((l) => /\bset(Timeout|Interval)\s*\(\s*["'`]/.test(l)),
  },
  {
    rule: 'sql-injection',
    title: 'SQL built from strings',
    owasp: A03,
    severity: 'high',
    advice: 'Use parameterised queries or a tagged sql`` template, never interpolation or concatenation.',
    test: code((l) => {
      if (!SQL.test(l)) return false;
      if (/\b(sql|SQL|Prisma\.sql|Prisma\.raw|db\.sql)`/.test(l)) return false; // tagged = parameterised
      return (
        /`[^`]*\$\{[^`]*`/.test(l) || // template interpolation
        /["']\s*\+\s*[\w(]|[\w)\]]\s*\+\s*["']/.test(l) || // concatenation
        /\bf["'][^"']*\{/.test(l) || // python f-string
        /["']\s*%\s*[(\w]|\.format\s*\(/.test(l) // python % / format
      );
    }),
  },
  {
    rule: 'command-injection',
    title: 'Shell command built from strings',
    owasp: A03,
    severity: 'high',
    advice: 'Use execFile/spawn with an argument array, never a shell string with user data.',
    test: code((l) =>
      /\b(exec|execSync)\s*\(\s*(`[^`]*\$\{|["'][^"']*["']\s*\+)/.test(l) ||
      /\bos\.system\s*\(|subprocess\.\w+\([^)]*shell\s*=\s*True/.test(l),
    ),
  },
  // ---- A01 Broken Access Control ----
  {
    rule: 'path-traversal',
    title: 'File path from request data',
    owasp: A01,
    severity: 'high',
    advice: 'Resolve the path and check it stays inside an allowed directory; never pass request input straight to fs.',
    test: code((l) => /\b(readFile|readFileSync|createReadStream|sendFile|writeFile|unlink)\w*\s*\([^)]*\breq\.(query|params|body)/.test(l)),
  },
  {
    rule: 'open-redirect',
    title: 'Redirect to a URL from request data',
    owasp: A01,
    severity: 'medium',
    advice: 'Only redirect to relative paths or an allow-list of hosts.',
    test: code((l) =>
      /\bredirect\s*\(\s*req\.(query|body|params)/.test(l) ||
      /\b(window\.)?location(\.href)?\s*=\s*[^=;]*(searchParams\.get|location\.search|query\.|params\.)/.test(l),
    ),
  },
  {
    rule: 'postmessage-wildcard',
    title: "postMessage to any origin ('*')",
    owasp: A01,
    severity: 'medium',
    advice: 'Pass the exact target origin, and check event.origin in message listeners.',
    test: code((l) => /\.postMessage\s*\(.*,\s*["']\*["']\s*\)/.test(l)),
  },
  {
    secret: true,
    rule: 'public-env-secret',
    title: 'Secret in a browser-exposed env variable',
    owasp: A01,
    severity: 'high',
    advice: 'NEXT_PUBLIC_/VITE_/REACT_APP_ variables are shipped to the browser. Keep secrets server-side.',
    test: (l) => /\b(NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|PUBLIC)_[A-Z0-9_]*(SECRET|PRIVATE|PASSWORD|SERVICE_ROLE)[A-Z0-9_]*/.test(l),
  },
  // ---- A02 Cryptographic Failures ----
  {
    rule: 'weak-hash',
    title: 'Weak hash (MD5 / SHA-1)',
    owasp: A02,
    severity: 'low',
    advice: 'Use SHA-256 or better; for passwords use bcrypt, scrypt or argon2.',
    // Only where the line is about something sensitive: MD5 or SHA-1 as a fingerprint, cache key or etag is fine.
    test: code(
      (l) =>
        /createHash\s*\(\s*["'](md5|sha1)["']|hashlib\.(md5|sha1)\s*\(/i.test(l) &&
        /passw|passwd|secret|token|credential|\bauth|signature|\bsalt/i.test(l),
    ),
  },
  {
    rule: 'insecure-random',
    title: 'Math.random() for a security value',
    owasp: A02,
    severity: 'medium',
    advice: 'Use crypto.randomUUID() or crypto.getRandomValues() for tokens, ids and secrets.',
    test: code((l) => /Math\.random\s*\(/.test(l) && /token|secret|password|nonce|otp|salt|session|key/i.test(l)),
  },
  {
    rule: 'jwt-none',
    title: "JWT accepts the 'none' algorithm",
    owasp: A02,
    severity: 'high',
    advice: 'Pin the expected algorithm, e.g. algorithms: ["HS256"].',
    test: code((l) => /algorithms?\s*:\s*\[?\s*["']none["']/i.test(l)),
  },
  // ---- A05 Security Misconfiguration ----
  {
    rule: 'cors-wildcard',
    title: 'CORS allows any origin',
    owasp: A05,
    severity: 'medium',
    advice: 'List the allowed origins explicitly, especially when credentials are allowed.',
    test: code((l) =>
      /Access-Control-Allow-Origin["']?\s*[,:]\s*["']\*["']/i.test(l) ||
      (/\bcors\b|\borigin\s*:/.test(l) && /\borigin\s*:\s*(["']\*["']|true\b)/.test(l)),
    ),
  },
  {
    rule: 'insecure-cookie',
    title: 'Cookie without httpOnly',
    owasp: A05,
    severity: 'medium',
    advice: 'Set httpOnly (and secure, sameSite) on session and auth cookies.',
    test: code((l) => /\bhttpOnly\s*:\s*false\b/i.test(l)),
  },
  // ---- A07 Identification and Authentication Failures ----
  {
    rule: 'tls-disabled',
    title: 'TLS certificate checks disabled',
    owasp: A07,
    severity: 'high',
    advice: 'Keep certificate validation on; trust a custom CA instead of disabling checks.',
    test: code((l) =>
      /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED["']?\s*[\]=:]+\s*["']?0|\bverify\s*=\s*False\b|InsecureSkipVerify\s*:\s*true/.test(l),
    ),
  },
  {
    rule: 'token-in-web-storage',
    title: 'Auth token stored in localStorage / sessionStorage',
    owasp: A07,
    severity: 'medium',
    advice: 'Any XSS can read web storage. Prefer an httpOnly, secure, sameSite cookie.',
    test: code((l) => /\b(local|session)Storage\.setItem\s*\(\s*["'`][^"'`]*(token|jwt|auth|session|password|secret)/i.test(l)),
  },
  {
    rule: 'hardcoded-secret',
    title: 'Hardcoded secret or credential',
    owasp: A07,
    severity: 'high',
    secret: true,
    advice: 'Move it to an environment variable or secret manager, and rotate it: it is now in git history.',
    test: (l) => {
      if (
        /\bAKIA[0-9A-Z]{16}\b/.test(l) ||
        /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/.test(l) ||
        /\bgh[pousr]_[A-Za-z0-9]{36,}\b/.test(l) ||
        /\bxox[abprs]-[A-Za-z0-9-]{10,}/.test(l) ||
        /\b(sk|rk)_live_[0-9a-zA-Z]{20,}/.test(l) ||
        /\bAIza[0-9A-Za-z_-]{35}\b/.test(l) ||
        /\bsk-(proj-|ant-)?[A-Za-z0-9_-]{32,}/.test(l)
      ) {
        return true;
      }
      const m = l.match(SECRET_VALUE);
      if (!m) return false;
      const [, name, value] = m as unknown as [string, string, string];
      if (PLACEHOLDER.test(value) || /^[a-z]+(\.[a-z]+)+$/i.test(value)) return false; // i18n keys
      if (/(label|field|placeholder|name|message|text|hint|title|prompt|error|url|path|route|type)$/i.test(name)) return false;
      // Real secrets have digits or are long; "Password" or "hunter" are UI words.
      return /\d/.test(value) || value.length >= 20;
    },
  },
];

const ENV_FILE = /(^|\/)\.env(\.[\w-]+)?$/;
const ENV_EXAMPLE = /\.(example|sample|template|dist|defaults)$/;

const hide = (v: string) => `${v.slice(0, 4)}••••`;

/** Hide secret values but keep names readable: KEY=va••••, apiKey = "sk_l••••". */
export function maskSecrets(s: string): string {
  // KEY=value (env files, shell)
  const env = s.match(/^(\s*(?:export\s+)?[A-Za-z_][\w.]*\s*=\s*)(["']?)([^"'\s#]+)(.*)$/);
  if (env && !/[({]/.test(env[3]!)) return `${env[1]}${env[2]}${hide(env[3]!)}${env[4]!.replace(/^[^"'\s#]*/, '')}`;
  // Quoted values of 8+ characters
  let out = s.replace(/(["'`])([^"'`\s]{8,})\1/g, (_m, q: string, v: string) => `${q}${hide(v)}${q}`);
  // Bare token-like runs (keys pasted outside quotes)
  out = out.replace(/\b(?=[A-Za-z0-9_\-]*\d)[A-Za-z0-9_\-]{20,}\b/g, (v) => (/^[A-Z0-9_]+$/.test(v) ? v : hide(v)));
  return out;
}

function clip(s: string): string {
  const t = s.trim();
  return t.length > 160 ? `${t.slice(0, 157)}…` : t;
}

/** dangerouslySetInnerHTML whose __html is not a constant or a sanitiser call. */
function unsafeInnerHtml(program: AstNode): { line: number; endLine: number }[] {
  const out: { line: number; endLine: number }[] = [];
  const jsonLd = new WeakSet<AstNode>();
  const walk = (n: AstNode) => {
    // <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }} />: the usual way to add structured data.
    if (n.type === 'JSXOpeningElement' && n.name?.name === 'script') {
      const attrs = (n.attributes ?? []) as AstNode[];
      const isLd = attrs.some((a) => a.name?.name === 'type' && a.value?.value === 'application/ld+json');
      if (isLd) for (const a of attrs) jsonLd.add(a);
    }
    if (n.type === 'JSXAttribute' && n.name?.name === 'dangerouslySetInnerHTML') {
      const obj = n.value?.expression;
      const html = obj?.type === 'ObjectExpression'
        ? (obj.properties as AstNode[]).find((p) => p.key?.name === '__html' || p.key?.value === '__html')?.value
        : undefined;
      const safe =
        html?.type === 'StringLiteral' ||
        (html?.type === 'TemplateLiteral' && html.expressions.length === 0) ||
        (html?.type === 'CallExpression' && /sanitiz|purify|escape/i.test(calleeName(html.callee) ?? '')) ||
        (html?.type === 'CallExpression' && /purify/i.test(html.callee?.object?.name ?? '')) ||
        (jsonLd.has(n) && html?.type === 'CallExpression' && html.callee?.object?.name === 'JSON' && html.callee?.property?.name === 'stringify');
      if (!safe) out.push({ line: n.loc.start.line, endLine: n.loc.end.line });
    }
    for (const c of children(n)) walk(c);
  };
  walk(program);
  return out;
}

const SCRIPT = /\.(jsx|tsx|js|mjs|cjs|ts|mts|cts)$/i;
const SKIP = /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?)$|\.min\.(js|css)$|\.map$/;

/**
 * Security findings for the lines a file's diff adds. `newCode` (the full new
 * file) lets multi-line JSX checks run on the parsed code.
 */
export function scanSecurity(file: FileDiff, newCode: string | null): SecurityFinding[] {
  if (file.binary || !file.newPath || SKIP.test(file.path)) return [];
  const added = new Map<number, string>();
  for (const h of file.hunks) for (const l of h.lines) if (l.type === 'add' && l.newNo !== undefined) added.set(l.newNo, l.content);
  if (!added.size) return [];

  const isEnv = ENV_FILE.test(file.path) && !ENV_EXAMPLE.test(file.path);
  const findings: SecurityFinding[] = [];
  const seen = new Set<string>();
  const report = (r: Omit<SecurityFinding, 'snippet'>, raw: string, secret = false) => {
    const key = `${r.rule}:${r.line}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ ...r, snippet: clip(secret || isEnv ? maskSecrets(raw) : raw) });
  };

  if (isEnv && file.status === 'added') {
    report(
      {
        rule: 'env-file-committed',
        title: 'Environment file added to the repository',
        owasp: A05,
        severity: 'medium',
        line: Math.min(...added.keys()),
        advice: 'Add .env files to .gitignore and commit a .env.example without real values.',
      },
      file.path,
    );
  }

  for (const [line, text] of added) {
    if (text.length > 2000) continue; // minified or generated
    for (const r of RULES) {
      if (!r.test(text, file.path)) continue;
      report({ rule: r.rule, title: r.title, owasp: r.owasp, severity: r.severity, line, advice: r.advice }, text, r.secret);
    }
    // KEY=value lines in .env files.
    if (isEnv) {
      const m = text.match(/^\s*(?:export\s+)?([A-Z0-9_]*(SECRET|TOKEN|KEY|PASSWORD|PASS|PRIVATE)[A-Z0-9_]*)\s*=\s*["']?([^"'\s#]{8,})/);
      if (m && !PLACEHOLDER.test(m[3]!)) {
        report(
          {
            rule: 'hardcoded-secret',
            title: 'Hardcoded secret or credential',
            owasp: A07,
            severity: 'high',
            line,
            advice: 'Keep real values out of git; rotate this secret since it is now in history.',
          },
          text,
          true,
        );
      }
    }
  }

  if (SCRIPT.test(file.path) && newCode !== null && newCode.length < 1024 * 1024) {
    let hits: { line: number; endLine: number }[] = [];
    try {
      hits = unsafeInnerHtml(parseSource(newCode, file.path));
    } catch {
      // Unparseable: fall back to the line check below.
      hits = [...added]
        .filter(([, t]) => /dangerouslySetInnerHTML/.test(t) && !/sanitiz|purify/i.test(t))
        .map(([line]) => ({ line, endLine: line }));
    }
    for (const h of hits) {
      const lines = Array.from({ length: h.endLine - h.line + 1 }, (_, i) => h.line + i);
      if (!lines.some((n) => added.has(n))) continue; // not touched by this change
      report(
        {
          rule: 'dangerously-set-inner-html',
          title: 'dangerouslySetInnerHTML with unsanitised HTML',
          owasp: A03,
          severity: 'high',
          line: h.line,
          advice: 'Render as text, or sanitise first: { __html: DOMPurify.sanitize(html) }.',
        },
        added.get(h.line) ?? newCode.split('\n')[h.line - 1] ?? '',
      );
    }
  }

  // One problem, one finding: a browser-exposed secret is already a hardcoded secret.
  const exposed = new Set(findings.filter((f) => f.rule === 'public-env-secret').map((f) => f.line));
  const deduped = findings.filter((f) => !(f.rule === 'hardcoded-secret' && exposed.has(f.line)));

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return deduped.sort((a, b) => rank[a.severity] - rank[b.severity] || a.line - b.line);
}
