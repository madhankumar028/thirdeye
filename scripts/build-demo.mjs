// Builds site/demo.html: the current UI (dist/ui) in one file, with a small script that answers the app's
// /api/* requests from saved data, so the demo needs no server.
//
//   npm run build && node scripts/build-demo.mjs
//
// scripts/demo-data.json holds what a real thirdeye server returned for a small sample repository
// ("risky-sample"). To refresh it, run thirdeye on a sample repo and save each GET /api/<name> response.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ui = join(root, 'dist/ui');
const index = readFileSync(join(ui, 'index.html'), 'utf8');
const asset = (re) => {
  const m = index.match(re);
  if (!m) throw new Error(`dist/ui/index.html has no ${re}; run "npm run build" first`);
  return readFileSync(join(ui, m[1]), 'utf8');
};
const css = asset(/<link[^>]+href="\/(assets\/[^"]+\.css)"/);
const js = asset(/<script[^>]+src="\/(assets\/[^"]+\.js)"/);
const data = JSON.parse(readFileSync(join(root, 'scripts/demo-data.json'), 'utf8'));
const previous = readFileSync(join(root, 'site/demo.html'), 'utf8');
const description = previous.match(/<meta name="claude:search"[^>]*>/)?.[0] ?? '';

// A script element ends at the first "</script" in its text, so break that up wherever it appears in the bundle.
const safe = (s) => s.replace(/<\/(script|style)/gi, '<\\/$1');

const shim = `
// Demo build: answer the app's /api requests from saved data (made-up keys, a sample repository),
// since there is no thirdeye server here.
window.__THIRDEYE_DEMO__ = ${JSON.stringify(data)};
(function () {
  var realFetch = window.fetch ? window.fetch.bind(window) : null;
  var json = function (body, status) {
    return Promise.resolve(new Response(JSON.stringify(body), { status: status || 200, headers: { 'content-type': 'application/json' } }));
  };
  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    var m = url.match(/\\/api\\/([a-z]+)(\\?|$)/);
    if (!m) return realFetch ? realFetch(input, init) : Promise.reject(new Error('fetch unavailable'));
    var method = ((init && init.method) || 'GET').toUpperCase();
    if (method !== 'GET') return json({ error: 'This is a demo: this button works in the real app, where it writes your comments for the AI agent in your repository.' }, 400);
    var body = window.__THIRDEYE_DEMO__[m[1]];
    if (!body) return json({ error: 'Not in the demo' }, 404);
    if (m[1] === 'diff') body = Object.assign({}, body, { generatedAt: new Date().toISOString() });
    return json(body);
  };
})();`;

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <title>thirdeye demo</title>
    <link rel="icon" href="favicon.svg" type="image/svg+xml">
    ${description}
    <script>${safe(shim)}</script>
    <style>${safe(css)}</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module">${safe(js)}</script>
  </body>
</html>
`;
writeFileSync(join(root, 'site/demo.html'), html);
console.log(`site/demo.html written (${(html.length / 1024).toFixed(0)} KB)`);
