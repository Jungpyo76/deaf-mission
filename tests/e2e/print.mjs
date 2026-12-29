// A4 인쇄 점검 (가상 데이터): 조작 버튼이 인쇄에 나오지 않는지, 가로로 잘리지 않는지
// 사용법: node tests/e2e/print.mjs [--out 폴더]   (--out을 주면 PDF 저장)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : '';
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

// A4 세로, 여백 12mm → 인쇄 폭 186mm ≈ 703 CSS px
const PRINT_W = 703;
const JOBS = [
  ['roles', null], ['zones', null, 1],
['sunday', null], ['transport', null],
  ['schedule-month', async (p) => { await p.goto(base + '#/schedule'); await p.waitForTimeout(300); await p.click('[data-act="schedView"][data-v="month"]').catch(() => {}); }],
  ['schedule-year', async (p) => {
    // 일정이 가장 많은 해(2027 연간 일정)를 불러와 한 장에 들어가는지 확인
    await p.goto(base + '#/settings'); await p.waitForTimeout(300);
    await p.click('[data-act="importPreset"]'); await p.click('.ask-box [data-yes]'); await p.waitForTimeout(1500);
    await p.goto(base + '#/schedule'); await p.waitForTimeout(300); await p.click('[data-act="schedView"][data-v="year"]');
    for (let i = 0; i < 3 && !(await p.locator('text=2027년 연간 일정').count()); i++) { await p.click('[data-act="schedYear"][data-d="1"]'); await p.waitForTimeout(200); }
  }, 1],
  ['minute', async (p) => { await p.goto(base + '#/minutes'); await p.waitForTimeout(300); const h = await p.getAttribute('a[href^="#/minute/"]', 'href'); await p.goto(base + h); }],
  // 실제와 비슷한 규모(가상: 2구역 × 농인 22명 + 봉사자 18명)도 한 장
  ['zones-big', async (p) => {
    await p.evaluate(() => {
      const CL = ['봉사회', '어머니회', '은장회', '청년회'];
      const ms = JSON.parse(localStorage.getItem('dm_members') || '[]');
      let n = 0;
      for (let z = 1; z <= 2; z++) for (let i = 0; i < 22; i++) ms.push({ id: `zb${n++}`, name: `가상${z}${String.fromCharCode(65 + i)}`, kind: '농인', status: '출석', group: `${z}구역`, club: CL[i % 4], position: i === 0 ? '구역장' : i === 1 ? '조장' : '' });
      for (let i = 0; i < 18; i++) ms.push({ id: `zv${i}`, name: `봉사${i + 1}`, kind: '봉사자', status: '출석', group: i < 16 ? `${(i % 2) + 1}구역` : '', position: i % 3 === 0 ? '통역' : i % 3 === 1 ? '수송' : '' });
      localStorage.setItem('dm_members', JSON.stringify(ms));
    });
    await p.goto(base + '#/zones'); await p.reload(); await p.waitForTimeout(500);
  }, 1], ];
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: PRINT_W, height: 1000 } });
const p = await ctx.newPage();
await p.goto(base + '#/settings');
await p.waitForTimeout(300);
await p.click('[data-act="sampleData"]').catch(() => {});
await p.waitForTimeout(800);
let bad = 0;
for (const [name, go, maxPages] of JOBS) {
  if (go) await go(p); else await p.goto(base + '#/' + name);
  await p.waitForTimeout(500);
  await p.emulateMedia({ media: 'print' });
  const r = await p.evaluate(() => {
    const vis = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden'; };
    const ctrls = [...document.querySelectorAll('button:not(.tick), .fab, label.btnlike, input, select, nav.tabs, header.top')].filter(vis)
      .map((el) => `${el.tagName.toLowerCase()}.${(el.className || '').toString().split(' ')[0]}${el.dataset.act ? '[' + el.dataset.act + ']' : ''}`);
    const vw = document.documentElement.clientWidth;
    const cut = [...document.querySelectorAll('main *')].filter((el) => vis(el) && el.getBoundingClientRect().right > vw + 1).slice(0, 3).map((el) => el.tagName.toLowerCase() + '.' + (el.className || '').toString().split(' ')[0]);
    return { ctrls: [...new Set(ctrls)], over: document.documentElement.scrollWidth - vw, cut, text: document.querySelector('main').innerText.length };
  });
  const ok = !r.ctrls.length && r.over <= 0 && r.text > 20;
  if (!ok) bad++;
  console.log(`${ok ? '✓' : '✗'} ${name}: 글자 ${r.text}자${r.ctrls.length ? ` · 인쇄에 보이는 조작 요소 ${r.ctrls.join(', ')}` : ''}${r.over > 0 ? ` · 가로 넘침 ${r.over}px (${r.cut.join(', ')})` : ''}`);
  if (OUT || maxPages) {
    const pdf = await p.pdf({ ...(OUT ? { path: path.join(OUT, `${name}.pdf`) } : {}), format: 'A4', margin: { top: '12mm', bottom: '12mm', left: '12mm', right: '12mm' }, printBackground: true });
    const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    if (maxPages && pages > maxPages) { bad++; console.log(`✗ ${name}: ${pages}쪽 (최대 ${maxPages}쪽)`); } else if (maxPages) console.log(`  ${name}: ${pages}쪽`);
  }
  await p.emulateMedia({ media: 'screen' });
}
await browser.close(); srv.close();
console.log(bad ? `\n문제 ${bad}건` : '\nA4 인쇄 점검 통과');
process.exit(bad ? 1 : 0);
