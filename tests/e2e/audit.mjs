// 화면 점검 (가상 데이터): 해상도별 가로 넘침, 터치 영역(휴대전화·태블릿 44px, PC 24px 미만), 14px 미만 글씨
// 실행: node tests/e2e/audit.mjs [--shots 폴더]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const srv = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  if (p === '/js/firebase-config.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('export const firebaseConfig={apiKey:""};'); }
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${srv.address().port}/index.html`;

export const SIZES = [[360, 800], [390, 844], [768, 1024], [1024, 768], [1440, 900]];
export const PAGES = ['home', 'members', 'zones', 'visits', 'attendance', 'stats', 'schedule', 'edu', 'sunday', 'roles', 'transport', 'praise', 'minutes', 'settings', 'notify'];

const browser = await chromium.launch();
const report = [];
for (const [w, h] of SIZES) {
  const touch = w <= 768;
  const LARGE = process.argv.includes('--large'); // 큰 글씨 모드로 점검 // 휴대전화·태블릿은 손가락(44px), PC는 마우스(WCAG 2.5.8 최소 24px)
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch });
  if (LARGE) await ctx.addInitScript(() => localStorage.setItem('dm.largeText', '1'));
  const p = await ctx.newPage();
  await p.goto(base + '#/settings');
  await p.waitForTimeout(300);
  if (!(await p.evaluate(() => JSON.parse(localStorage.getItem('dm_members') || '[]').length))) {
    await p.click('[data-act="sampleData"]').catch(() => {});
    await p.waitForTimeout(800);
  }
  for (const pg of PAGES) {
    await p.goto(base + '#/' + pg);
    await p.waitForTimeout(600);
    if (process.env.AUDIT_DETAIL) await p.evaluate(() => { window.__detail = 1; });
    const r = await p.evaluate((minH) => {
      const vw = document.documentElement.clientWidth;
      const overflow = document.documentElement.scrollWidth - vw;
      const vis = (el) => { const b = el.getBoundingClientRect(); const s = getComputedStyle(el); return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && !el.closest('[hidden]') && !el.closest('.table-wrap, .tablewrap'); };
      const small = [];
      for (const el of document.querySelectorAll('main button, main a, main [data-act], main select, main input:not([type=hidden]):not([type=file]), main label.check, nav.tabs a')) {
        if (!vis(el)) continue;
        const b = el.getBoundingClientRect();
        if (b.height < minH && !(el.tagName === 'A' && !el.className && el.closest('p'))) small.push(`${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]}[${el.dataset.act || ''}]${window.__detail ? ' ' + el.outerHTML.slice(0, 90) + ' in .' + el.parentElement.className : ''} ${Math.round(b.height)}px`);
      }
      const tiny = new Set();
      const walker = document.createTreeWalker(document.querySelector('main'), NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const t = walker.currentNode; if (!t.textContent.trim()) continue;
        const el = t.parentElement; if (!vis(el)) continue;
        const fs = parseFloat(getComputedStyle(el).fontSize);
        if (fs < 14) tiny.add(`${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]}${window.__detail ? ' in .' + el.parentElement.className : ''} ${fs}px`);
      }
      const wide = [...document.querySelectorAll('main *')].filter((el) => el.getBoundingClientRect().right > vw + 1 && !el.closest('.table-wrap, .tablewrap, .filters, .seg, .catf')).slice(0, 3).map((el) => `${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]}`);
      return { overflow, small, tiny: [...tiny], wide };
    }, touch ? 44 : 24);
    const cnt = (a) => Object.entries(a.reduce((m, x) => { const k = x.replace(/ \d+(\.\d+)?px$/, ''); m[k] = (m[k] || 0) + 1; return m; }, {})).map(([k, n]) => `${k}×${n}`);
    report.push({ size: `${w}x${h}`, page: pg, overflow: r.overflow, wide: r.wide, small: cnt(r.small), tiny: r.tiny });
    if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${pg}-${w}.png`), fullPage: true });
  }
  await ctx.close();
}
await browser.close(); srv.close();
let over = 0;
for (const r of report) {
  if (r.overflow > 0) over++;
  if (r.overflow > 0 || r.small.length || r.tiny.length) console.log(`${r.size} ${r.page}: ${r.overflow > 0 ? `가로 넘침 ${r.overflow}px (${r.wide.join(', ')}) · ` : ''}${r.small.length ? `작은 터치 ${r.small.join(', ')} · ` : ''}${r.tiny.length ? `작은 글씨 ${r.tiny.join(', ')}` : ''}`);
}
console.log(`\n점검 ${report.length}화면 · 가로 넘침 ${over}화면`);
