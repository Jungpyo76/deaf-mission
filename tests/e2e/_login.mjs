import { createRequire } from 'node:module'; import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = process.cwd();
const srv = http.createServer((req, res) => { let p = new URL(req.url, 'http://x').pathname; if (p.endsWith('/')) p += 'index.html';
  if (p === '/js/firebase-config.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('export const firebaseConfig={apiKey:"x",projectId:"demo"};'); }
  if (p === '/js/store.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(fs.readFileSync('tests/e2e/fake-store.js')); }
  const f = path.join(ROOT, p); if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res); });
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const b = await chromium.launch();
for (const [w, h] of [[1440, 900], [360, 800]]) { const p = await (await b.newContext({ viewport: { width: w, height: h } })).newPage();
  await p.addInitScript(() => { localStorage.setItem('e2e_user', JSON.stringify({ state: 'needLogin' })); });
  await p.goto(`http://127.0.0.1:${srv.address().port}/index.html?login=1`); await p.waitForTimeout(700);
  await p.screenshot({ path: `${process.argv[2]}/login-${w}.png` });
  console.log(w, await p.evaluate(() => { const l = document.querySelector('.login'); if (!l) return document.body.className + ' no login'; const r = l.getBoundingClientRect(); return { cx: r.left + r.width / 2, vw: innerWidth }; })); }
await b.close(); srv.close();
