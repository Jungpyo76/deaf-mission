// 브라우저 회귀 테스트 (Playwright). 가상 데이터만 사용, 실제 Firebase 접속 없음.
// 실행: npm run test:e2e
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { makeSchedule } = await import('../../tools/notify-core.mjs');
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };

let SW_SUFFIX = ''; // 새 버전 배포 흉내
/** fake=true: store.js를 가짜 저장소로 바꿔서 공유 모드를 흉내. false: 체험 모드(localStorage) */
function serve(fake) {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    if (p === '/js/firebase-config.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end('export const firebaseConfig={apiKey:""};'); }
    if (fake && p === '/js/store.js') p = '/tests/e2e/fake-store.js';
    if (p === '/sw.js' && SW_SUFFIX) { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8') + SW_SUFFIX); }
    const f = path.join(ROOT, p);
    if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  });
}
const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));

const results = [];
async function check(name, fn) {
  try { await fn(); results.push([name, true]); console.log('ok  ', name); } catch (e) {
    results.push([name, false]); console.log('FAIL', name, '\n     ', e.message.split('\n').slice(0, 3).join(' | '));
    // 실패 화면 저장(가상 데이터만): E2E_SHOTS=폴더
    if (process.env.E2E_SHOTS) for (const ctx of browser.contexts()) for (const pg of ctx.pages()) await pg.screenshot({ path: path.join(process.env.E2E_SHOTS, `${results.length}.png`) }).catch(() => {});
    for (const ctx of browser.contexts()) await ctx.close().catch(() => {});
  }
}
const assert = (c, m) => { if (!c) throw new Error(m); };

const fakeSrv = serve(true); const fakePort = await listen(fakeSrv);
const localSrv = serve(false); const localPort = await listen(localSrv);
const browser = await chromium.launch();

async function open(u, hash = '', opt = {}) {
  const ctx = await browser.newContext({ viewport: opt.viewport || { width: 390, height: 844 } });
  if (u) await ctx.addInitScript((v) => localStorage.setItem('e2e_user', v), JSON.stringify(u));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${u ? fakePort : localPort}/index.html${hash}`);
  await page.waitForTimeout(400);
  page.errors = errors;
  return page;
}
const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const subscribed = (page) => page.evaluate(() => window.__fake.log.filter((x) => x[0] === 'subscribe').map((x) => x[1]));

// ---- 로그인 결과 화면 ----
for (const [state, text] of [['needLogin', 'Google 계정으로 로그인'], ['denied', '등록되지 않은 계정'], ['disabled', '사용이 중지된 계정'], ['error', '연결할 수 없습니다']]) {
  await check(`로그인 결과 화면: ${state}`, async () => {
    const p = await open({ email: 'x@example.test', state });
    assert(await p.getByText(text).first().isVisible(), `'${text}' 안 보임`);
    assert(!(await p.evaluate(() => window.__fake.log.length)), '구독하면 안 됨');
    await p.context().close();
  });
}

// ---- 역할별 구독 ----
await check('일반 열람: 출석·심방·계정 컬렉션 구독 안 함', async () => {
  const p = await open({ email: 'viewer@example.test', roles: ['viewer'] });
  const s = await subscribed(p);
  for (const c of ['attendance', 'visits', 'allowed']) assert(!s.includes(c), `${c} 구독됨`);
  assert(s.includes('members') && s.includes('events'), '기본 컬렉션 구독 안 됨');
  assert(!(await visible(p, 'text=최근 심방')), '홈에 심방 카드가 보임');
  assert(!(await visible(p, 'text=최근 출석')), '홈에 출석 카드가 보임');
  assert(!(await visible(p, 'nav.tabs a[data-page="attendance"]')), '출석 탭이 보임');
  assert(!(await visible(p, 'button:has-text("공지 쓰기")')), '공지 쓰기 버튼이 보임');
  assert(!p.errors.length, p.errors.join());
  await p.context().close();
});
await check('관리자: 모든 컬렉션 구독', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] });
  const s = await subscribed(p);
  for (const c of ['members', 'attendance', 'visits', 'allowed', 'config']) assert(s.includes(c), `${c} 구독 안 됨`);
  assert(await visible(p, 'text=최근 심방'), '심방 카드 없음');
  await p.context().close();
});

// ---- 직접 URL 접근 ----
for (const hash of ['#/visits', '#/attendance', '#/stats', '#/photos']) {
  await check(`일반 열람이 ${hash} 직접 접근 → 권한 없음`, async () => {
    const p = await open({ email: 'viewer@example.test', roles: ['viewer'] }, hash);
    assert(await visible(p, 'text=권한이 없습니다'), '권한 없음 화면이 아님');
    assert(!(await visible(p, 'text=가상 내용')), '심방 내용이 보임');
    await p.context().close();
  });
}
await check('일반 열람의 설정: 계정 관리·백업 숨김', async () => {
  const p = await open({ email: 'viewer@example.test', roles: ['viewer'] }, '#/settings');
  assert(!(await visible(p, 'text=봉사자 계정·권한')), '계정 관리가 보임');
  assert(!(await visible(p, 'button:has-text("백업 내보내기")')), '백업 버튼이 보임');
  assert(await visible(p, 'text=내 권한'), '내 권한 없음');
  await p.context().close();
});
await check('출석 담당: 출석 화면 사용, 기록 삭제 버튼 없음, 심방 차단', async () => {
  const p = await open({ email: 'att@example.test', roles: ['attendance'] }, '#/attendance');
  assert(!(await visible(p, 'text=권한이 없습니다')), '출석 화면이 막힘');
  assert(await visible(p, '[data-act="attSave"]'), '저장 버튼 없음');
  assert(!(await visible(p, '[data-act="attDelete"]')), '삭제 버튼이 보임');
  await p.goto(p.url().replace(/#.*/, '#/visits'));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=권한이 없습니다'), '심방 화면이 열림');
  await p.context().close();
});
await check('구독 실패 시 안내 표시', async () => {
  const p = await open({ email: 'viewer@example.test', roles: ['viewer'], failCols: ['events'] });
  assert(await visible(p, 'text=일부 자료를 불러오지 못했습니다'), '실패 안내 없음');
  await p.context().close();
});

// ---- 권한 회수·변경 ----
await check('사용 중 권한 회수 → 구독 해제·데이터 정리·안내', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/visits');
  assert(await visible(p, 'text=가상 내용'), '심방이 안 보임(사전 조건)');
  await p.evaluate(() => window.__fake.setSelf(null));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=등록되지 않은 계정'), '차단 화면 아님');
  assert(!(await visible(p, 'text=가상 내용')), '민감 정보가 남아 있음');
  const un = await p.evaluate(() => window.__fake.log.filter((x) => x[0] === 'unsubscribe').length);
  assert(un >= 5, `구독 해제 ${un}건`);
  await p.context().close();
});
await check('사용 중 중지 → 중지 화면', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] });
  await p.evaluate(() => window.__fake.setSelf({ roles: ['admin'], enabled: false }));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=사용이 중지된 계정'), '중지 화면 아님');
  await p.context().close();
});
await check('사용 중 역할 축소(관리자→열람) → 심방 즉시 차단', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/visits');
  await p.evaluate(() => window.__fake.setSelf({ roles: ['viewer'], enabled: true }));
  await p.waitForTimeout(300);
  assert(await visible(p, 'text=권한이 없습니다'), '심방 화면이 계속 열림');
  const s = await p.evaluate(() => window.__fake.data && window.__fake.log.filter((x) => x[0] === 'subscribe').map((x) => x[1]));
  assert(s.filter((c) => c === 'visits').length === 1, '심방 재구독됨');
  await p.context().close();
});

// ---- 계정 관리 ----
await check('관리자: 새 계정은 일반 열람으로 추가 + 변경 이력', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/settings');
  await p.click('[data-act="addAllowed"]');
  await p.fill('input[name="email"]', 'New@Example.test');
  await p.fill('input[name="name"]', '가상신규');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const r = await p.evaluate(() => [window.__fake.data.allowed.find((a) => a.id === 'new@example.test'), window.__fake.data.audit]);
  assert(r[0] && r[0].roles.join() === 'viewer' && r[0].enabled === true, JSON.stringify(r[0]));
  assert(r[1].some((a) => a.col === 'allowed' && a.docId === 'new@example.test'), '이력 없음');
  assert(!JSON.stringify(r[1]).includes('가상신규'), '이력에 이름이 들어감');
  await p.context().close();
});
await check('관리자: 마지막 관리자 해제 거부', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/settings');
  await p.click('[data-act="editAccount"][data-id="admin@example.test"]');
  await p.click('.sheet label.check:has-text("관리자")');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const a = await p.evaluate(() => window.__fake.data.allowed.find((x) => x.id === 'admin@example.test'));
  assert(a.roles.includes('admin'), '관리자 권한이 빠짐');
  assert(await visible(p, 'text=최소 1명'), '안내 없음');
  await p.context().close();
});
await check('관리자: 다른 계정 역할 부여·중지', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/settings');
  await p.click('[data-act="editAccount"][data-id="viewer@example.test"]');
  await p.click('.sheet label.check:has-text("출석 담당")');
  await p.selectOption('.sheet select[name="enabled"]', 'off');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const a = await p.evaluate(() => window.__fake.data.allowed.find((x) => x.id === 'viewer@example.test'));
  assert(a.roles.includes('attendance') && a.roles.includes('viewer') && a.enabled === false, JSON.stringify(a));
  await p.context().close();
});

// ---- 체험 모드 회귀 ----
await check('체험 모드: 모든 메뉴 열림, 오류 없음', async () => {
  const p = await open(null);
  for (const h of ['#/home', '#/members', '#/zones', '#/visits', '#/attendance', '#/stats', '#/schedule', '#/edu', '#/sunday', '#/roles', '#/transport', '#/minutes', '#/settings', '#/notify', '#/photos']) {
    await p.goto(p.url().replace(/#.*|$/, h));
    await p.waitForTimeout(120);
    assert(!(await visible(p, 'text=권한이 없습니다')), `${h} 막힘`);
  }
  assert(!p.errors.length, p.errors.join());
  await p.context().close();
});

// ================= 2단계: 출석·휴지통·백업 =================
const ADMIN = { email: 'admin@example.test', roles: ['admin'] };
async function pickSession(p, date, service = '주일 말씀') {
  await p.evaluate(([d, sv]) => {
    const di = document.getElementById('attDate'); di.value = d;
    const si = document.getElementById('attService'); si.value = sv;
    si.dispatchEvent(new Event('change', { bubbles: true }));
  }, [date, service]);
  await p.waitForTimeout(100);
}
const attDocs = (p, date) => p.evaluate((d) => window.__fake.data.attendance.filter((a) => a.date === d), date);
const saveAndWait = async (p) => { await p.click('[data-act="attSave"]'); await p.waitForTimeout(450); };

await check('출석 새 세션: 고정 ID(날짜_예배키)로 저장, 다시 저장해도 문서 1개', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2026-12-20');
  await p.click('[data-act="attToggle"][data-id="m1"]');
  await saveAndWait(p);
  await p.click('[data-act="attToggle"][data-id="m2"]');
  await saveAndWait(p);
  const d = await attDocs(p, '2026-12-20');
  assert(d.length === 1 && d[0].id === '2026-12-20_sun', JSON.stringify(d.map((x) => x.id)));
  assert(d[0].present.sort().join() === 'm1,m2', d[0].present.join());
  assert(d[0].serviceKey === 'sun', 'serviceKey 없음');
  assert(await visible(p, 'text=저장 완료'), '저장 완료 표시 없음');
  await p.context().close();
});
await check('예전 기록(랜덤 ID·예전 예배 이름)은 그 문서를 이어서 씀', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2026-12-13');
  assert(await visible(p, 'text=저장된 기록'), '예전 기록을 못 찾음');
  await p.click('[data-act="attToggle"][data-id="m2"]');
  await saveAndWait(p);
  const d = await attDocs(p, '2026-12-13');
  assert(d.length === 1 && d[0].id === 'a1', JSON.stringify(d.map((x) => x.id)));
  assert(d[0].present.sort().join() === 'm1,m2', d[0].present.join());
  await p.context().close();
});
await check('T03: 다른 기기가 그 사이 체크한 성도도 보존', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2026-12-13');
  await p.click('[data-act="attToggle"][data-id="m2"]');
  await p.evaluate(() => window.__fake.patchSilently('attendance', 'a1', { present: ['m1', 'v1'] }));
  await saveAndWait(p);
  const d = await attDocs(p, '2026-12-13');
  assert(d[0].present.sort().join() === 'm1,m2,v1', d[0].present.join());
  await p.context().close();
});
await check('T04: 화면엔 없던 기록을 다른 기기가 먼저 만든 경우에도 문서 1개로 합침', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2026-12-27');
  await p.click('[data-act="attToggle"][data-id="m1"]');
  await p.evaluate(() => window.__fake.patchSilently('attendance', '2026-12-27_sun', { date: '2026-12-27', service: '주일 말씀', present: ['m2'], guests: 4 }));
  await saveAndWait(p);
  const d = await attDocs(p, '2026-12-27');
  assert(d.length === 1, `문서 ${d.length}개`);
  assert(d[0].present.sort().join() === 'm1,m2' && d[0].guests === 4, JSON.stringify(d[0]));
  await p.context().close();
});
await check('T05: 방문자 수를 둘이 다르게 바꾸면 물어보고, 고른 값으로 저장', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2026-12-13');
  await p.fill('#attGuests', '3');
  await p.evaluate(() => window.__fake.patchSilently('attendance', 'a1', { guests: 5 }));
  await p.click('[data-act="attSave"]');
  await p.waitForSelector('.ask-box', { timeout: 2000 });
  assert(await visible(p, '.ask-box >> text=방문자 수'), '충돌 안내 없음');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(450);
  let d = await attDocs(p, '2026-12-13');
  assert(d[0].guests === 3, '내 값 아님: ' + d[0].guests);
  // 반대로 '다른 봉사자 값 유지'
  await p.fill('#attGuests', '7');
  await p.evaluate(() => window.__fake.patchSilently('attendance', 'a1', { guests: 9 }));
  await p.click('[data-act="attSave"]');
  await p.waitForSelector('.ask-box');
  await p.click('.ask-box [data-no]');
  await p.waitForTimeout(450);
  d = await attDocs(p, '2026-12-13');
  assert(d[0].guests === 9, '서버 값 아님: ' + d[0].guests);
  await p.context().close();
});
await check('T06: 저장 실패 → 실패 표시·변경 유지, 다시 저장하면 성공', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2027-01-03');
  await p.click('[data-act="attToggle"][data-id="m1"]');
  await p.evaluate(() => window.__fake.failOnce());
  await saveAndWait(p);
  assert(await visible(p, 'text=저장 실패'), '실패 표시 없음');
  assert((await attDocs(p, '2027-01-03')).length === 0, '실패인데 저장됨');
  assert(await p.locator('[data-act="attToggle"][data-id="m1"].on').count() === 1, '체크가 사라짐');
  await saveAndWait(p);
  assert((await attDocs(p, '2027-01-03')).length === 1, '재시도 실패');
  await p.context().close();
});
await check('T06: 저장 버튼 연타 → 저장 1번, 저장 중 버튼 잠김', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2027-01-10');
  await p.click('[data-act="attToggle"][data-id="m1"]');
  const before = await p.evaluate(() => window.__fake.txCount);
  await p.evaluate(() => { const b = document.querySelector('[data-act="attSave"]'); b.click(); b.click(); });
  await p.waitForTimeout(30);
  assert(await p.locator('[data-act="attSave"][disabled]').count() === 1, '저장 중 버튼이 잠기지 않음');
  await p.evaluate(() => document.querySelector('[data-act="attSave"]').click());
  await p.waitForTimeout(450);
  const n = await p.evaluate(() => window.__fake.txCount) - before;
  assert(n === 1, `저장 ${n}번`);
  await p.context().close();
});
await check('출석 담당: 저장된 기록을 열어도 삭제 버튼 없음', async () => {
  const p = await open({ email: 'att@example.test', roles: ['attendance'] }, '#/attendance');
  await pickSession(p, '2026-12-13');
  assert(await visible(p, 'text=저장된 기록'), '기록이 안 열림');
  assert(!(await visible(p, '[data-act="attDelete"]')), '삭제 버튼이 보임');
  await p.context().close();
});
await check('출석 기록 삭제 → 휴지통(논리 삭제) → 되살리기', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2026-12-13');
  await p.click('[data-act="attDelete"]');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(200);
  let a = (await attDocs(p, '2026-12-13'))[0];
  assert(a && a.deleted === true, '문서가 지워졌거나 표시 없음');
  await p.goto(p.url().replace(/#.*/, '#/settings'));
  await p.waitForTimeout(200);
  await p.click('[data-act="restoreAtt"]');
  await p.waitForTimeout(200);
  a = (await attDocs(p, '2026-12-13'))[0];
  assert(a.deleted === false, '되살리지 못함');
  await p.context().close();
});
await check('성도 삭제 → 휴지통, 출석 이력 이름 유지, 되살리기', async () => {
  const p = await open(ADMIN, '#/member/m1');
  await p.click('[data-act="editMember"]');
  await p.click('.sheet [data-del]');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(200);
  const m = await p.evaluate(() => window.__fake.data.members.find((x) => x.id === 'm1'));
  assert(m && m.deleted === true, '논리 삭제 아님');
  await p.goto(p.url().replace(/#.*/, '#/members'));
  await p.waitForTimeout(150);
  assert(!(await visible(p, 'text=가상성도1')), '명단에 남아 있음');
  await p.goto(p.url().replace(/#.*/, '#/attendance'));
  await pickSession(p, '2026-12-13');
  assert(await visible(p, '[data-act="attToggle"][data-id="m1"]:has-text("가상성도1")'), '삭제된 성도의 출석 이력 이름이 사라짐');
  await p.goto(p.url().replace(/#.*/, '#/settings'));
  await p.waitForTimeout(150);
  assert(await visible(p, '.card:has-text("휴지통") >> text=가상성도1'), '휴지통에 없음');
  await p.click('[data-act="restoreMember"][data-id="m1"]');
  await p.waitForTimeout(150);
  assert((await p.evaluate(() => window.__fake.data.members.find((x) => x.id === 'm1'))).deleted === false, '되살리지 못함');
  await p.context().close();
});
await check('중복 점검: 같은 날 같은 예배 기록 2개 표시, 자동 삭제 없음', async () => {
  const ctxp = await open(ADMIN, '#/home');
  await ctxp.evaluate(() => { window.__fake.data.attendance.push({ id: 'dupX', date: '2026-12-13', service: '주일 말씀', present: ['m2'] }); window.__fake.emit('attendance'); });
  await ctxp.goto(ctxp.url().replace(/#.*/, '#/settings'));
  await ctxp.waitForTimeout(150);
  assert(await visible(ctxp, 'text=1곳'), '중복 보고 없음');
  assert((await attDocs(ctxp, '2026-12-13')).length === 2, '자동으로 지움');
  await ctxp.goto(ctxp.url().replace(/#.*/, '#/attendance'));
  await pickSession(ctxp, '2026-12-13');
  assert(await visible(ctxp, 'text=기록이 2개'), '출석 화면 경고 없음');
  await ctxp.context().close();
});
await check('백업 v2 내보내기: 경고 후 내보냄, 권한·토큰 없음', async () => {
  const p = await open(ADMIN, '#/settings');
  await p.click('[data-act="exportData"]');
  assert(await visible(p, '.ask-box >> text=개인정보'), '경고 없음');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('.ask-box [data-yes]')]);
  const j = JSON.parse(fs.readFileSync(await dl.path(), 'utf8'));
  assert(j.schemaVersion === 2 && j.counts.members === 3, JSON.stringify(j.counts));
  assert(!j.data.allowed && !j.allowed, '계정 정보 포함');
  assert(await p.evaluate(() => window.__fake.data.audit.some((a) => a.type === 'backup.export')), '이력 없음');
  await p.context().close();
});
await check('T08: 가져오기 미리보기 — 쓰기 전 분류, 기본은 충돌 건너뜀, 실제 건수 보고', async () => {
  const p = await open(ADMIN, '#/settings');
  const file = { app: 'deaf-mission', schemaVersion: 2, data: {
    members: [{ id: 'm1', name: '가상성도1', kind: '농인', status: '출석', group: '1구역', comm: ['수어'] }, { id: 'm2', name: '바뀐이름' }, { id: 'm7', name: '가상추가' }, { name: 'ID없음' }],
    allowed: [{ id: 'evil@example.test', roles: ['admin'] }] } };
  const before = await p.evaluate(() => JSON.stringify(window.__fake.data.members));
  await p.setInputFiles('#importFile', { name: 'b.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await p.waitForTimeout(200);
  assert(await visible(p, '.sheet >> text=백업 가져오기'), '미리보기 없음');
  const cells = await p.locator('.sheet table tbody tr').first().locator('td').allInnerTexts();
  assert(cells.slice(1).join() === '1,1,1,1', '분류 ' + cells.join());
  assert(await p.evaluate((b) => JSON.stringify(window.__fake.data.members) === b, before), '미리보기에서 저장됨');
  await p.click('.sheet button[type=submit]');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(300);
  const ms = await p.evaluate(() => window.__fake.data.members);
  assert(ms.find((m) => m.id === 'm7'), '추가 안 됨');
  assert(ms.find((m) => m.id === 'm2').name === '가상성도2', '충돌을 덮어씀');
  assert(!(await p.evaluate(() => window.__fake.data.allowed.some((a) => a.id === 'evil@example.test'))), '권한을 가져옴');
  assert(await visible(p, '.sheet >> text=1건 저장 완료'), '결과 보고 없음');
  await p.context().close();
});
await check('T08: 잘못된 파일은 아무것도 쓰지 않음', async () => {
  const p = await open(ADMIN, '#/settings');
  await p.setInputFiles('#importFile', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"schemaVersion":2,"counts":{"members":5},"data":{"members":[{"id":"q","name":"a"}]}}') });
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=가져올 수 없습니다'), '거부 안내 없음');
  assert(!(await p.evaluate(() => window.__fake.data.members.some((m) => m.id === 'q'))), '저장됨');
  await p.context().close();
});
await check('관리자: 변경 이력 보기', async () => {
  const p = await open(ADMIN, '#/attendance');
  await pickSession(p, '2027-01-17');
  await p.click('[data-act="attToggle"][data-id="m1"]');
  await saveAndWait(p);
  await p.goto(p.url().replace(/#.*/, '#/settings'));
  await p.waitForTimeout(150);
  await p.click('[data-act="showAudit"]');
  await p.waitForTimeout(150);
  assert(await visible(p, '.sheet >> text=출석 저장'), '이력 없음');
  const au = await p.evaluate(() => JSON.stringify(window.__fake.data.audit));
  assert(!au.includes('가상성도'), '이력에 개인정보');
  await p.context().close();
});

await check('체험 모드: 출석 저장·재저장 문서 1개', async () => {
  const p = await open(null, '#/attendance');
  await p.evaluate(() => localStorage.setItem('dm_members', JSON.stringify([{ id: 'l1', name: '가상A', kind: '농인', status: '출석' }, { id: 'l2', name: '가상B', kind: '농인', status: '출석' }])));
  await p.reload();
  await p.waitForTimeout(300);
  await pickSession(p, '2027-03-07');
  await p.locator('[data-act="attToggle"]').first().click();
  await saveAndWait(p);
  await p.locator('[data-act="attToggle"]').nth(1).click();
  await saveAndWait(p);
  const d = await p.evaluate(() => JSON.parse(localStorage.getItem('dm_attendance') || '[]').filter((a) => a.date === '2027-03-07'));
  assert(d.length === 1 && d[0].present.length === 2, JSON.stringify(d.map((x) => [x.id, x.present.length])));
  assert(!p.errors.length, p.errors.join());
  await p.context().close();
});

// ================= 3단계: 홈·담당자 연결 =================
const sunOf = (p) => p.locator('.go-row [data-act="homeGo"][data-to="roles"]').getAttribute('data-date');
const seed = async (p, fn, arg) => { const r = await p.evaluate(fn, arg); await p.waitForTimeout(150); return r; };
async function fillRole(p, date, role, person, { confirm = true } = {}) {
  await p.keyboard.press('Escape'); // 열려 있는 입력창 닫기
  await p.goto(p.url().replace(/#.*/, '#/roles'));
  await p.waitForTimeout(150);
  await p.click(`[data-act="editRoleCell"][data-date="${date}"][data-role="${role}"]`);
  await p.fill('.sheet input[name="person"]', person);
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(150);
  if (await p.locator('.ask-box').count()) { await p.click(confirm ? '.ask-box [data-yes]' : '.ask-box [data-no]'); await p.waitForTimeout(150); }
}
const rolesOn = (p, date, role) => p.evaluate(([d, r]) => window.__fake.data.roles.filter((x) => x.date === d && x.role === r), [date, role]);

await check('홈: 이번/다음 주일 전환, 준비 상태(담당 미정·운전자 미정) 표시', async () => {
  const p = await open(ADMIN, '#/home');
  const d0 = await sunOf(p);
  assert(await visible(p, 'text=준비 상태'), '준비 상태 없음');
  assert(await visible(p, '.ready >> text=담당 미정'), '담당 미정 없음');
  assert(await visible(p, '.ready >> text=운전자 미정'), '운전자 미정 없음');
  await p.click('[data-act="homeSun"][data-v="1"]');
  await p.waitForTimeout(100);
  const d1 = await sunOf(p);
  assert((new Date(d1) - new Date(d0)) / 864e5 === 7, `${d0} → ${d1}`);
  assert(!p.errors.length, p.errors.join());
  await p.context().close();
});
await check('홈 → 출석 체크: 선택한 주일 유지', async () => {
  const p = await open(ADMIN, '#/home');
  await p.click('[data-act="homeSun"][data-v="1"]');
  await p.waitForTimeout(100);
  const d1 = await sunOf(p);
  await p.click('[data-act="homeGo"][data-to="attendance"]');
  await p.waitForTimeout(150);
  assert(await p.inputValue('#attDate') === d1, '날짜가 바뀜');
  await p.context().close();
});
await check('역할 배정: 동명이인은 확인 후 미확정, "이름 · 구역"으로 고르면 연결', async () => {
  const p = await open(ADMIN, '#/home');
  const d = await sunOf(p);
  await seed(p, () => { window.__fake.data.members.push({ id: 'm5', name: '가상성도1', kind: '농인', status: '출석', group: '3구역' }); window.__fake.emit('members'); });
  await fillRole(p, d, '찬송', '가상성도1');
  let r = await rolesOn(p, d, '찬송');
  assert(r.length === 1 && r[0].personIds[0] === null, JSON.stringify(r));
  await fillRole(p, d, '찬송', '가상성도1 · 3구역');
  r = await rolesOn(p, d, '찬송');
  assert(r[0].personIds[0] === 'm5' && r[0].person === '가상성도1', JSON.stringify(r));
  await p.context().close();
});
await check('겸임: 같은 날 두 역할이면 확인, 표에 ⚠ 표시', async () => {
  const p = await open(ADMIN, '#/home');
  const d = await sunOf(p);
  await fillRole(p, d, '찬송', '가상성도2');
  await fillRole(p, d, '광고', '가상성도2', { confirm: false });
  assert((await rolesOn(p, d, '광고')).length === 0, '취소했는데 저장됨');
  await fillRole(p, d, '광고', '가상성도2');
  assert((await rolesOn(p, d, '광고')).length === 1, '겸임 저장 안 됨');
  assert(await visible(p, '.dbl'), '⚠ 표시 없음');
  await p.goto(p.url().replace(/#.*/, '#/home'));
  await p.waitForTimeout(150);
  assert(await visible(p, '.ready >> text=겸임'), '홈 준비 상태에 겸임 없음');
  await p.context().close();
});
await check('개명: ID로 연결된 역할은 새 이름으로 표시', async () => {
  const p = await open(ADMIN, '#/home');
  const d = await sunOf(p);
  await fillRole(p, d, '설교', '가상성도2');
  await seed(p, () => { window.__fake.data.members.find((m) => m.id === 'm2').name = '가상개명'; window.__fake.emit('members'); });
  await p.goto(p.url().replace(/#.*/, '#/roles'));
  await p.waitForTimeout(150);
  assert(await visible(p, `[data-act="editRoleCell"][data-date="${d}"][data-role="설교"] >> text=가상개명`), '새 이름 아님');
  await p.context().close();
});
await check('나의 할 일: ID로 내 역할·할 일만 (동명이인 다른 사람 제외)', async () => {
  const p = await open({ email: 'v@example.test', roles: ['viewer'], memberId: 'm1' }, '#/home');
  const d = await sunOf(p);
  await seed(p, (dd) => {
    const f = window.__fake;
    f.data.members.push({ id: 'm5', name: '가상성도1', kind: '농인', status: '출석', group: '3구역' });
    f.data.roles.push({ id: 'r1', date: dd, role: '암송', person: '가상성도1', personIds: ['m1'] });
    f.data.roles.push({ id: 'r2', date: dd, role: '광고', person: '가상성도1', personIds: ['m5'] });
    f.data.minutes.push({ id: 'mn1', date: dd, title: '가상회의', todos: [{ text: '가상할일A', who: '가상성도1', whoIds: ['m1'] }, { text: '가상할일B', who: '가상성도1', whoIds: ['m5'] }] });
    ['members', 'roles', 'minutes'].forEach((c) => f.emit(c));
  }, d);
  const card = p.locator('.card:has-text("나의 할 일")');
  assert(await card.locator('text=암송').count() === 1, '내 역할 없음');
  assert(await card.locator('text=광고').count() === 0, '동명이인 역할이 보임');
  assert(await card.locator('text=가상할일A').count() === 1, '내 할 일 없음');
  assert(await card.locator('text=가상할일B').count() === 0, '남의 할 일이 보임');
  await p.context().close();
});
await check('회의 할 일 완료: 일반 열람 가능, 다른 사람의 완료 표시 보존', async () => {
  const p = await open({ email: 'v@example.test', roles: ['viewer'] }, '#/home');
  await seed(p, () => { const f = window.__fake; f.data.minutes.push({ id: 'mn2', date: '2026-12-01', title: 'x', todos: [{ text: '가상A' }, { text: '가상B' }] }); f.emit('minutes'); });
  await p.goto(p.url().replace(/#.*/, '#/minute/mn2'));
  await p.waitForTimeout(150);
  await seed(p, () => { window.__fake.data.minutes.find((m) => m.id === 'mn2').todos[1].done = true; }); // 다른 기기
  await p.click('[data-act="toggleTodo"][data-i="0"]');
  await p.waitForTimeout(300);
  const t = await p.evaluate(() => window.__fake.data.minutes.find((m) => m.id === 'mn2').todos.map((x) => !!x.done));
  assert(t.join() === 'true,true', t.join());
  await p.context().close();
});
await check('담당자 연결 점검: 유일 일치만 연결, 동명이인·외부는 그대로', async () => {
  const p = await open(ADMIN, '#/home');
  await seed(p, () => {
    const f = window.__fake;
    f.data.members.push({ id: 'm5', name: '가상성도1', kind: '농인', status: '출석', group: '3구역' });
    f.data.roles.push({ id: 'o1', date: '2026-11-01', role: '찬송', person: '가상성도2' });
    f.data.roles.push({ id: 'o2', date: '2026-11-01', role: '광고', person: '가상성도1' });
    f.data.roles.push({ id: 'o3', date: '2026-11-01', role: '설교', person: '외부강사' });
    f.data.sundays.push({ id: '2026-11-01', date: '2026-11-01', transport: { 'P:둔산': '가상봉사자' } });
    ['members', 'roles', 'sundays'].forEach((c) => f.emit(c));
  });
  await p.goto(p.url().replace(/#.*/, '#/settings'));
  await p.waitForTimeout(150);
  assert(await visible(p, '.card:has-text("담당자 연결 점검") >> text=연결 가능 2건'), '연결 가능 건수 다름');
  await p.click('[data-act="linkPeople"]');
  assert(await visible(p, '.ask-box >> text=역할표'), '미리보기 없음');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(300);
  const r = await p.evaluate(() => Object.fromEntries(window.__fake.data.roles.filter((x) => x.id.startsWith('o')).map((x) => [x.id, x.personIds || null])));
  assert(JSON.stringify(r) === JSON.stringify({ o1: ['m2'], o2: null, o3: null }), JSON.stringify(r));
  const sd = await p.evaluate(() => window.__fake.data.sundays.find((x) => x.id === '2026-11-01'));
  assert(sd.transportIds['P:둔산'][0] === 'v1' && sd.transport['P:둔산'] === '가상봉사자', JSON.stringify(sd));
  await p.context().close();
});
await check('수송 담당: 운전자 지정 시 ID 저장', async () => {
  const p = await open({ email: 'bus@example.test', roles: ['transport'] }, '#/transport');
  await p.locator('[data-act="editTransport"]').first().click();
  await p.locator('.sheet input[list]').first().fill('가상봉사자');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  const sd = await p.evaluate(() => window.__fake.data.sundays[0]);
  const k = Object.keys(sd.transport)[0];
  assert(sd.transportIds[k][0] === 'v1', JSON.stringify(sd));
  await p.context().close();
});

await check('수송: 이번 주 운행 안 함 → 운전자 미정 경고에서 빠짐', async () => {
  const p = await open({ email: 'bus@example.test', roles: ['transport'] }, '#/home');
  const d = await sunOf(p);
  const before = await p.locator('.ready').innerText();
  assert(/운전자 미정 \d+/.test(before), '처음엔 운전자 미정 경고가 있어야 함: ' + before.replace(/\n/g, ' '));
  const n0 = Number(before.match(/운전자 미정 (\d+)/)[1]);
  await p.goto(p.url().replace(/#.*/, '#/transport'));
  await p.waitForTimeout(200);
  await p.click(`[data-act="editTransport"][data-date="${d}"]`);
  await p.locator('.sheet label.check:has(input[name="transportSkip"])').first().click();
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(250);
  const sd = await p.evaluate((dd) => window.__fake.data.sundays.find((x) => x.id === dd || x.date === dd), d);
  assert(sd.transportSkip?.length === 1, JSON.stringify(sd));
  assert(await p.locator('.tpt.off >> text=이번 주 운행 안 함').count() >= 1, '수송 화면에 운행 안 함 표시 없음');
  await p.goto(p.url().replace(/#.*/, '#/home'));
  await p.waitForTimeout(250);
  const after = await p.locator('.ready').innerText();
  const n1 = Number((after.match(/운전자 미정 (\d+)/) || [0, 0])[1]);
  assert(n1 === n0 - 1, `경고 수 ${n0} → ${n1}`);
  await p.context().close();
});

await check('찬송·암송: 목록 추가 → 주일 기록과 번호로 연결, 수어 영상 링크, 일반 열람은 수정 불가', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/home');
  const d = await sunOf(p);
  await seed(p, (dd) => { const f = window.__fake; f.data.sundays.push({ id: dd, date: dd, planned: true, details: { 찬송: '288장', 암송: '시편 23:1' } }); f.emit('sundays'); }, d);
  await p.goto(p.url().replace(/#.*/, '#/praise'));
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=목록에 없는 기록'), '목록에 없는 기록 안내 없음');
  await p.click('[data-act="addFromUsage"]');
  assert(await p.inputValue('.sheet input[name="no"]') === '288', '번호 미리 채움 안 됨');
  await p.fill('.sheet input[name="title"]', '가상 찬송');
  await p.fill('.sheet input[name="video"]', 'javascript:alert(1)');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  assert(await p.locator('.sheet').count() === 1, '잘못된 영상 주소인데 저장됨');
  await p.fill('.sheet input[name="video"]', 'https://example.test/v');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(300);
  const lib = await p.evaluate(() => window.__fake.data.library);
  assert(lib.length === 1 && lib[0].no === '288' && lib[0].kind === '찬송', JSON.stringify(lib));
  assert(await p.locator('#praiseList >> text=모두 1회').count() === 1, '사용 횟수 연결 안 됨');
  assert(!(await visible(p, 'text=목록에 없는 기록')), '연결 후에도 목록에 없음으로 남음');
  await p.click('[data-act="praiseKind"][data-v="암송"]');
  assert(await visible(p, '[data-act="addFromUsage"] >> text=시편 23:1'), '암송 기록 안 보임');
  await p.goto(p.url().replace(/#.*/, '#/sunday'));
  await p.waitForTimeout(200);
  assert(await p.locator('a.vlink[href="https://example.test/v"]').count() >= 1, '주일 순서에 영상 링크 없음');
  await p.context().close();
  const v = await open({ email: 'v@example.test', roles: ['viewer'] }, '#/praise');
  await seed(v, () => { const f = window.__fake; f.data.library.push({ id: 'h9', kind: '찬송', no: '1', title: '가상' }); f.emit('library'); });
  assert(await v.locator('.praise-item').count() === 1, '일반 열람에 목록 안 보임');
  assert(await v.locator('.praise-item[data-act]').count() === 0 && await v.locator('[data-act="addLibrary"]').isHidden(), '일반 열람이 수정 가능');
  await v.context().close();
});

await check('월별 암송: 담당·구절 저장 → 역할표·주일 순서에 실제 기록, 직접 바꾼 주는 유지', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/home');
  const d = await sunOf(p);
  const [yy, mm] = [d.slice(0, 4), Number(d.slice(5, 7))];
  const ym = `${yy}-${String(mm).padStart(2, '0')}`;
  await p.goto(p.url().replace(/#.*/, '#/praise'));
  await p.click('[data-act="praiseKind"][data-v="암송"]');
  await p.click('[data-act="editRotation"]');
  await p.selectOption('#f_year', yy);
  await p.fill(`.sheet input[name="m${mm}"]`, '가상봉사자');
  await p.fill(`.sheet input[name="v${mm}"]`, '시편 23:1-3');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(400);
  const st = await p.evaluate((dd) => ({ cfg: window.__fake.data.config.find((x) => x.key === 'reciteRotation'), roles: window.__fake.data.roles.filter((r) => r.date === dd), sun: window.__fake.data.sundays.find((x) => x.id === dd) }), d);
  assert(st.cfg?.value[ym]?.verse === '시편 23:1-3' && st.cfg.value[ym].ids[0] === 'v1', JSON.stringify(st.cfg));
  assert(st.roles.length === 1 && st.roles[0].role === '암송' && st.roles[0].personIds[0] === 'v1' && st.roles[0].fromRotation, JSON.stringify(st.roles));
  assert(st.sun?.details?.암송 === '시편 23:1-3', JSON.stringify(st.sun));
  assert(await p.locator('.rot li.on >> text=시편 23:1-3').count() === 1, '이번 달 구절 표시 없음');
  await p.goto(p.url().replace(/#.*/, '#/sunday'));
  await p.waitForTimeout(200);
  const recite = (await p.$$eval('.order li', (ls) => ls.map((l) => l.innerText.replace(/\s+/g, ' ')))).filter((t) => t.startsWith('암송')).join(' | ');
  assert(recite.includes('가상봉사자') && !recite.includes('시편'), `주일 순서 암송은 책임자만: ${recite}`);
  await p.goto(p.url().replace(/#.*/, '#/praise'));
  await p.click('[data-act="praiseKind"][data-v="암송"]');
  // 역할표에서 그 주만 바꾸기
  await p.goto(p.url().replace(/#.*/, '#/roles'));
  await p.waitForTimeout(200);
  const cell = p.locator(`[data-act="editRoleCell"][data-date="${d}"][data-role="암송"]`);
  assert((await cell.innerText()).includes('월별 순서'), '월별 순서 표시 없음');
  await cell.click();
  await p.fill('.sheet input[name="person"]', '가상성도2');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(300);
  assert(!(await cell.innerText()).includes('월별 순서') && (await cell.innerText()).includes('가상성도2'), '그 주 변경 안 됨');
  // 월별 담당을 바꿔 다시 저장해도 직접 바꾼 주는 유지, 구절은 바뀜
  await p.goto(p.url().replace(/#.*/, '#/praise'));
  await p.click('[data-act="praiseKind"][data-v="암송"]');
  await p.click('[data-act="editRotation"]');
  await p.selectOption('#f_year', yy);
  await p.fill(`.sheet input[name="m${mm}"]`, '');
  await p.fill(`.sheet input[name="v${mm}"]`, '요한복음 3:16');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(400);
  const st2 = await p.evaluate((dd) => ({ roles: window.__fake.data.roles.filter((r) => r.date === dd), sun: window.__fake.data.sundays.find((x) => x.id === dd) }), d);
  assert(st2.roles.length === 1 && st2.roles[0].person.includes('가상성도2'), JSON.stringify(st2.roles));
  assert(st2.sun.details.암송 === '요한복음 3:16', JSON.stringify(st2.sun));
  await p.context().close();
});

await check('월별 암송: 연도 이동(◀▶), 잘못 넣은 해 값을 다른 해로 옮기기, 위쪽 탭 한 줄(360·큰 글씨)', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/home', { viewport: { width: 360, height: 780 } });
  const D = await p.evaluate(() => { const d = new Date(); const s = new Date(d.getFullYear(), d.getMonth(), d.getDate() + ((7 - d.getDay()) % 7)); return s.getFullYear() + (s.getMonth() === 11 ? 1 : 0); });
  const A = D - 1;
  await seed(p, (a) => { const f = window.__fake; f.data.config.push({ id: 'reciteRotation', key: 'reciteRotation', value: { [`${a}-01`]: { person: '가상봉사자', ids: ['v1'], verse: '시편 1:1' } } }); f.emit('config'); }, A);
  await p.evaluate(() => { localStorage.setItem('dm.largeText', '1'); document.documentElement.classList.add('large'); });
  await p.goto(p.url().replace(/#.*/, '#/praise'));
  await p.click('[data-act="praiseKind"][data-v="암송"]');
  const hs = await p.$$eval('.seg a', (as) => as.map((a) => a.getBoundingClientRect().height));
  assert(hs.every((h) => h <= 52), `위쪽 탭 줄바꿈: ${hs}`);
  assert(await p.evaluate(() => document.documentElement.scrollWidth <= 360), '가로 넘침');
  assert(await visible(p, `text=${D}년 월별 암송`), '기본 연도 아님');
  await p.click('[data-act="rotYear"][data-d="-1"]');
  assert(await visible(p, '.rot >> text=시편 1:1'), '이전 해 이동 안 됨');
  await p.click('[data-act="editRotation"]');
  await p.selectOption('#f_year', String(D));
  assert(await p.inputValue('.sheet input[name="v1"]') === '시편 1:1', '값이 유지되지 않음');
  await p.click('.sheet button[type=submit]');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(400);
  const keys = await p.evaluate(() => Object.keys(window.__fake.data.config.find((x) => x.key === 'reciteRotation').value));
  assert(keys.length === 1 && keys[0] === `${D}-01`, JSON.stringify(keys));
  await p.context().close();
});

await check('일정 분류: 예전 총회·집회 → 총회 / 교회집회, 월별 인쇄 달력에 모든 일정', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/schedule');
  const ym = await p.evaluate(() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
  await seed(p, (ym) => { const f = window.__fake; f.data.events.push(
    { id: 'g1', title: '대전도집회 (가상)', date: `${ym}-10`, category: '총회·집회' },
    { id: 'g2', title: '가상 수양회', date: `${ym}-10`, category: '총회·집회' },
    { id: 'g3', title: '가상 일정 셋', date: `${ym}-10`, category: '교회' }); f.emit('events'); }, ym);
  await p.waitForTimeout(200);
  assert(await p.locator('.cal .ev.cat-교회집회').count() >= 1 && await p.locator('.cal .ev.cat-총회').count() >= 1, '달력 분류 색 없음');
  assert(await p.evaluate(() => window.__fake.data.events.find((e) => e.id === 'g1').category) === '총회·집회', '저장 값이 바뀌면 안 됨');
  await p.click('.cal [data-date$="-10"]');
  await p.click('.card [data-act="editEvent"] >> nth=0').catch(() => {});
  await p.emulateMedia({ media: 'print' });
  const pr = await p.evaluate(() => ({ cal: getComputedStyle(document.querySelector('.cal')).display, pcal: getComputedStyle(document.querySelector('.pcal')).display, text: document.querySelector('.pcal').innerText }));
  assert(pr.cal === 'none' && pr.pcal === 'table', JSON.stringify(pr).slice(0, 200));
  assert(['대전도집회 (가상)', '가상 수양회', '가상 일정 셋'].every((t) => pr.text.includes(t)), '인쇄 달력에 일정이 잘림');
  const ps = await p.evaluate(() => { const el = document.querySelector('.psun'); return el && { d: getComputedStyle(el).display, rows: el.querySelectorAll('tbody tr').length, list: [...document.querySelectorAll('main section.card')].filter((c) => getComputedStyle(c).display !== 'none').length }; });
  assert(ps && ps.d === 'block' && ps.rows >= 4 && ps.list === 0, `역할표 인쇄: ${JSON.stringify(ps)}`);
  await p.emulateMedia({ media: 'screen' });
  assert(await p.locator('.pcal').isHidden(), '화면에 인쇄용 달력이 보임');
  await p.context().close();
});

await check('주중 고정 일정: 이 날만 수정·이 날 삭제·되살리기, 매주 바꾸기', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/schedule');
  const wed = await p.evaluate(() => { const d = new Date(); d.setDate(d.getDate() + ((3 - d.getDay() + 7) % 7 || 7)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; });
  await p.evaluate((w) => { const [y, m] = w.split('-').map(Number); return w; }, wed);
  const goDay = async () => { await p.goto(p.url().replace(/#.*/, '#/schedule')); await p.waitForTimeout(150);
    for (let i = 0; i < 2 && !(await p.locator(`.cal [data-date="${wed}"]`).count()); i++) { await p.click('[data-act="schedMonth"][data-d="1"]'); await p.waitForTimeout(100); }
    await p.click(`.cal [data-date="${wed}"]`); await p.waitForTimeout(100); };
  await goDay();
  await p.click(`.card [data-act="editEvent"][data-id^="w-"]`);
  assert(await p.inputValue('.sheet select[name="scope"]') === '이 날만', '기본 범위가 이 날만이 아님');
  await p.fill('.sheet input[name="time"]', '19:30');
  await p.fill('.sheet input[name="note"]', '가상 메모');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(300);
  const ex = await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'weeklyEx')?.value);
  assert(ex && ex[`${wed}|수요말씀`]?.time === '19:30', JSON.stringify(ex));
  assert(!(await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'weekly'))), '매주 설정이 바뀌면 안 됨');
  await goDay();
  assert(await visible(p, '.card >> text=가상 메모'), '이 날 변경 안 보임');
  // 이 날 삭제 → 달력에서 사라짐
  await p.click(`.card [data-act="editEvent"][data-id^="w-"]`);
  await p.click('.sheet [data-del]');
  await p.click('.ask-box [data-yes]');
  await p.waitForTimeout(300);
  assert((await p.evaluate((w) => window.__fake.data.config.find((x) => x.key === 'weeklyEx').value[`${w}|수요말씀`], wed)).off === true, '삭제 저장 안 됨');
  await goDay();
  assert(await p.locator('.card [data-act="editEvent"][data-id^="w-"]').count() === 0, '삭제했는데 보임');
  assert(!(await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'weekly'))), '매주 설정이 바뀌면 안 됨');
  // 설정에서 되살리기
  await p.goto(p.url().replace(/#.*/, '#/settings'));
  await p.click('[data-act="restoreWeekly"]');
  await p.waitForTimeout(300);
  const ex2 = await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'weeklyEx')?.value);
  assert(!ex2[`${wed}|수요말씀`], '원래대로 안 됨');
  // 매주 바꾸기
  await goDay();
  await p.click(`.card [data-act="editEvent"][data-id^="w-"]`);
  await p.selectOption('.sheet select[name="scope"]', { index: 1 });
  await p.fill('.sheet input[name="time"]', '19:10');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(300);
  const wk = await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'weekly')?.value);
  assert(wk?.find((w) => w.title === '수요말씀')?.time === '19:10', JSON.stringify(wk));
  await p.context().close();
});

await check('입력 창 저장 버튼: 긴 창에서도 스크롤 없이 아래에 보이고 누를 수 있음(휴대폰)', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/members', { viewport: { width: 390, height: 664 } });
  await p.click('[data-act="addMember"] >> nth=0');
  await p.waitForTimeout(300);
  const r = await p.evaluate(() => { const bt = document.querySelector('.sheet .form-actions .primary'); const b = bt.getBoundingClientRect();
    const hit = [[0.5, 0.5], [0.1, 0.15], [0.9, 0.85]].every(([x, y]) => bt.contains(document.elementFromPoint(b.left + b.width * x, b.top + b.height * y)));
    return { top: b.top, bottom: b.bottom, h: b.height, w: b.width, vh: innerHeight, hit }; });
  assert(r.hit && r.bottom <= r.vh - 8 && r.h >= 48 && r.w >= 300, JSON.stringify(r));
  await p.context().close();
});

await check('입력 창 저장 버튼(PC): 숨은 체크박스가 버튼을 덮지 않음, 버튼 어디를 눌러도 됨', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/member/m1', { viewport: { width: 1440, height: 900 } });
  await p.click('[data-act="editMember"]');
  await p.waitForTimeout(300);
  const r = await p.evaluate(() => {
    const stray = [...document.querySelectorAll('.sheet .check input')].filter((i) => { const a = i.getBoundingClientRect(); const b = i.parentElement.getBoundingClientRect(); return a.left < b.left - 1 || a.top < b.top - 1 || a.right > b.right + 1 || a.bottom > b.bottom + 1; }).length;
    const bt = document.querySelector('.sheet .form-actions .primary'); bt.scrollIntoView({ block: 'center' }); const b = bt.getBoundingClientRect();
    const miss = [];
    for (const x of [0.05, 0.3, 0.5, 0.7, 0.95]) for (const y of [0.1, 0.5, 0.9]) { const el = document.elementFromPoint(b.left + b.width * x, b.top + b.height * y); if (!bt.contains(el)) miss.push(`${x},${y}:${el?.tagName}.${el?.name || el?.className}`); }
    return { stray, miss };
  });
  assert(!r.stray && !r.miss.length, JSON.stringify(r));
  await p.context().close();
});

await check('구역편성: 봉사자도 구역에 편성되어 구역 카드·합계에 나옴, 미배정 봉사자 표시', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/zones');
  await seed(p, () => { const f = window.__fake; const m1 = f.data.members.find((m) => m.id === 'm1'); m1.group = '가상1구역';
    f.data.members.find((m) => m.id === 'v1').group = '가상1구역';
    f.data.members.push({ id: 'v2', name: '가상봉사자둘', kind: '봉사자', status: '출석' }); f.emit('members'); });
  await p.waitForTimeout(200);
  const card = p.locator('section.zone', { hasText: '가상1구역' });
  assert(await card.locator('.zvcol >> text=가상봉사자').count() === 1, '구역 카드에 봉사자 칸 없음');
  assert((await card.locator('h2').innerText()).includes('봉사자 1명'), '봉사자 수 없음');
  assert(await visible(p, '.zt >> text=봉사자'), '합계 표에 봉사자 줄 없음');
  assert(await visible(p, '.vcell:has-text("가상봉사자둘") >> text=구역 미배정'), '미배정 표시 없음');
  await p.emulateMedia({ media: 'print' });
  const pr = await p.evaluate(() => ({ col: [...document.querySelectorAll('.zvcol')].some((e) => e.offsetParent), zoned: [...document.querySelectorAll('.vols .vcell.zoned')].filter((e) => getComputedStyle(e).display !== 'none').length, un: [...document.querySelectorAll('.vols .vcell:not(.zoned)')].filter((e) => getComputedStyle(e).display !== 'none').length }));
  assert(pr.col && pr.zoned === 0 && pr.un === 1, `인쇄: ${JSON.stringify(pr)}`);
  await p.emulateMedia({ media: 'screen' });
  await p.context().close();
});

await check('장기결석 자동: 주일 4주 연속 결석이면 표시(저장 값 유지), 기준 바꾸기, 다시 출석하면 풀림', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/members');
  const dates = await p.evaluate(() => { const out = []; const d = new Date(); d.setDate(d.getDate() - d.getDay() - 7); for (let i = 0; i < 4; i++) { out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`); d.setDate(d.getDate() - 7); } return out; });
  await seed(p, (ds) => { const f = window.__fake; f.data.members.find((m) => m.id === 'm1').status = '출석'; f.data.attendance = [];
    for (const d of ds) f.data.attendance.push({ id: `${d}_sun`, date: d, service: '주일 말씀', present: ['m2'] }); f.emit('members'); f.emit('attendance'); }, dates);
  await p.waitForTimeout(200);
  const item = (id) => p.locator(`.member-item:has(a[href="#/member/${id}"])`);
  assert(await item('m1').locator('text=장기결석 · 자동').count() === 1, '자동 장기결석 표시 없음');
  assert(await item('m2').locator('text=장기결석').count() === 0, '출석자가 장기결석');
  await p.click('[data-act="memberStatus"][data-v="장기결석"]');
  assert(await item('m1').isVisible() && !(await item('m2').isVisible()), '상태 필터에 반영 안 됨');
  assert(await p.evaluate(() => window.__fake.data.members.find((m) => m.id === 'm1').status) === '출석', '저장 값이 바뀌면 안 됨');
  await p.goto(p.url().replace(/#.*/, '#/member/m1'));
  assert(await visible(p, 'text=4주 연속 결석'), '상세 안내 없음');
  // 기준 6주로
  await p.goto(p.url().replace(/#.*/, '#/settings'));
  await p.click('[data-act="absenceWeeks"][data-v="2"]');
  await p.waitForTimeout(200);
  assert((await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'absence')?.value?.weeks)) === 2, '2주 저장 안 됨');
  await p.click('[data-act="absenceWeeks"][data-v="6"]');
  await p.waitForTimeout(200);
  assert((await p.evaluate(() => window.__fake.data.config.find((x) => x.key === 'absence')?.value?.weeks)) === 6, '기준 저장 안 됨');
  await p.goto(p.url().replace(/#.*/, '#/members'));
  assert(await item('m1').locator('text=장기결석').count() === 0, '6주 기준인데 표시됨');
  // 4주로 되돌리고 가장 최근 주일에 출석
  await seed(p, (d) => { const f = window.__fake; f.data.config.find((x) => x.key === 'absence').value.weeks = 4; f.data.attendance.find((a) => a.date === d).present.push('m1'); f.emit('config'); f.emit('attendance'); }, dates[0]);
  await p.waitForTimeout(200);
  assert(await item('m1').locator('text=장기결석').count() === 0, '다시 출석했는데 풀리지 않음');
  await p.context().close();
});

await check('장기결석: 출석 기록이 아예 없으면(등록일이 최근이어도) 장기결석, 홈 명단·바로가기, 기록이 적으면 안내', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/home');
  const dates = await p.evaluate(() => { const out = []; const d = new Date(); d.setDate(d.getDate() - d.getDay() - 7); for (let i = 0; i < 5; i++) { out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`); d.setDate(d.getDate() - 7); } return out; });
  // 기록 2번뿐 → 안내
  await seed(p, (ds) => { const f = window.__fake; f.data.attendance = ds.slice(0, 2).map((d) => ({ id: `${d}_sun`, date: d, service: '주일 말씀', present: ['m1'] }));
    const m2 = f.data.members.find((m) => m.id === 'm2'); m2.status = '출석'; m2.registered = ds[0]; f.emit('members'); f.emit('attendance'); }, dates);
  await p.waitForTimeout(200);
  assert(await visible(p, 'text=주일 출석 기록이 아직 2번뿐'), '기록 부족 안내 없음');
  // 기록 5번 → m2(기록 없음, 최근 등록일) 장기결석
  await seed(p, (ds) => { const f = window.__fake; f.data.attendance = ds.map((d) => ({ id: `${d}_sun`, date: d, service: '주일 말씀', present: ['m1'] })); f.emit('attendance'); }, dates);
  await p.waitForTimeout(200);
  const card = p.locator('section.card', { hasText: '🚨 장기결석' });
  assert(await card.locator('text=출석 기록 없음').count() >= 1, '기록 없는 성도가 명단에 없음');
  assert(await card.locator('a[href="#/member/m1"]').count() === 0, '출석자가 명단에 있음');
  await card.locator('[data-act="showLongAbsent"]').click();
  await p.waitForTimeout(200);
  assert(p.url().endsWith('#/members') && await p.locator('[data-act="memberStatus"][data-v="장기결석"].on').count() === 1, '성도 목록 장기결석 필터로 가지 않음');
  await p.context().close();
});

await check('수요말씀 담당: 역할표 아래 표에서 말씀준비·통역 배정 → 달력·나의 할 일·월별 인쇄에 표시, 주일 표에는 안 섞임', async () => {
  const p = await open(ADMIN, '#/roles');
  const cellSel = '.wed-roles [data-act="editRoleCell"][data-role="말씀준비"]';
  assert(await p.locator(cellSel).count() >= 4, '수요말씀 표 없음');
  const futureWed = await p.$$eval('.wed-roles tbody tr', (rs) => rs.filter((r) => !r.classList.contains('past')).map((r) => r.querySelector('[data-act]').dataset.date)[0]);
  await p.click(`${cellSel}[data-date="${futureWed}"]`);
  assert(await p.locator('.sheet select[name="role"] option').allInnerTexts().then((o) => o.join() === '말씀준비,통역'), '수요말씀 역할 선택지가 다름');
  await p.fill('.sheet input[name="person"]', '가상봉사자');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  if (await p.locator('.ask-box').count()) { await p.click('.ask-box [data-yes]'); await p.waitForTimeout(150); }
  await p.click(`.wed-roles [data-act="editRoleCell"][data-role="통역"][data-date="${futureWed}"]`);
  await p.fill('.sheet input[name="person"]', '가상성도1');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(200);
  if (await p.locator('.ask-box').count()) { await p.click('.ask-box [data-yes]'); await p.waitForTimeout(150); }
  const saved = await p.evaluate((d) => window.__fake.data.roles.filter((r) => r.date === d).map((r) => `${r.role}:${r.person}:${(r.personIds || []).join()}`).sort(), futureWed);
  assert(JSON.stringify(saved) === JSON.stringify(['말씀준비:가상봉사자:v1', '통역:가상성도1:m1']), JSON.stringify(saved));
  assert(await p.locator(`table.roles:not(.wed-roles) [data-date="${futureWed}"]`).count() === 0, '주일 표에 수요일 줄이 생김');
  assert(await p.locator('table.roles:not(.wed-roles) th', { hasText: '말씀준비' }).count() === 0, '주일 표에 말씀준비 칸');
  // 달력 (계산 함수는 E2E 표시가 있을 때만 열림)
  await p.context().addInitScript(() => { window.__E2E = true; });
  const keep = await p.evaluate(() => window.__fake.data.roles);
  await p.reload(); await p.waitForTimeout(300);
  await seed(p, (rs) => { window.__fake.data.roles = rs; window.__fake.emit('roles'); }, keep); // 새로 고침하면 가짜 저장소가 처음으로 돌아가므로 다시 넣음
  const day = await p.evaluate((d) => window.__dm.allOn(d).find((e) => e.title === '수요말씀'), futureWed);
  assert(day?.note.includes('말씀준비 가상봉사자 · 통역 가상성도1'), JSON.stringify(day));
  // 월별 인쇄 역할표
  const [yy, mm] = futureWed.split('-').map(Number);
  await p.goto(p.url().replace(/#.*/, '#/schedule'));
  await p.waitForTimeout(200);
  const pw = await p.evaluate(([y, m]) => window.__dm.printSundays?.(y, m) || '', [yy, mm]);
  assert(pw.includes('pwed') && pw.includes('가상봉사자'), '월별 인쇄에 수요말씀 없음');
  await p.context().close();
  // 나의 할 일 (계정에 연결된 성도: 가상봉사자)
  const q = await open({ email: 'v@example.test', roles: ['admin'], memberId: 'v1' }, '#/home');
  await seed(q, (d) => { window.__fake.data.roles.push({ id: 'rw', date: d, role: '말씀준비', person: '가상봉사자', personIds: ['v1'] }); window.__fake.emit('roles'); }, futureWed);
  assert(await visible(q, '.card >> text=말씀준비'), '나의 할 일에 말씀준비 없음');
  await q.context().close();
});

await check('오후 교제 추가 순서: 주일 순서 편집에서 체크·메모 → 오후 교제 칸에 표시(말씀 추가와 따로), 생월축하 명단, 저장 값', async () => {
  const p = await open(ADMIN, '#/sunday');
  const d = await p.$eval('.card.sunday [data-act="editSunday"]', (b) => b.dataset.date);
  await seed(p, () => { const m = window.__fake.data.members.find((x) => x.id === 'm1'); m.birth = `1960-${String(new Date(document.querySelector('.card.sunday [data-act="editSunday"]').dataset.date).getMonth() + 1).padStart(2, '0')}-05`; window.__fake.emit('members'); });
  await p.click(`.card.sunday [data-act="editSunday"][data-date="${d}"]`);
  await p.$$eval('.sheet [name="extras"]:checked', (xs) => xs.forEach((x) => x.click())); // 말씀 쪽 추가 순서는 비움
  await p.click('.sheet [name="felExtras"][value="생월축하"]');
  await p.fill('.sheet input[name="felExtraNote"]', '가상 케이크');
  await p.click('.sheet button[type=submit]');
  await p.waitForTimeout(300);
  if (await p.locator('.ask-box').count()) { await p.click('.ask-box [data-yes]'); await p.waitForTimeout(200); }
  const doc = await p.evaluate((dd) => window.__fake.data.sundays.find((x) => x.id === dd || x.date === dd), d);
  assert(JSON.stringify(doc.felExtras) === '["생월축하"]' && doc.felExtraNote === '가상 케이크' && doc.extras.length === 0, JSON.stringify(doc));
  const card = p.locator('.card.sunday', { has: p.locator(`[data-act="editSunday"][data-date="${d}"]`) });
  const blocks = card.locator('.prog .blk');
  const fel = await blocks.nth(2).innerText();
  assert(fel.includes('생월축하') && fel.includes('가상 케이크') && fel.includes('가상성도1'), fel);
  assert(!(await blocks.nth(1).innerText()).includes('생월축하'), '말씀 쪽에 생월축하가 나옴');
  await p.context().close();
});

// ================= 4단계: 앱 ↔ 알림 일정 계산 일치 (T10) =================
await check('T10: 앱과 알림 스크립트가 같은 날 같은 일정을 만듦 (70일, 집회·특별 주일·교육 취소 포함)', async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { window.__E2E = true; localStorage.setItem('e2e_user', JSON.stringify({ email: 'admin@example.test', roles: ['admin'] })); });
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${fakePort}/index.html#/home`);
  await p.waitForTimeout(300);
  const data = {
    events: [
      { id: 'rv', title: '대전도집회', date: '2027-03-01', endDate: '2027-03-07', category: '총회·집회' },
      { id: 'e1', title: '가상 행사', date: '2027-02-13', time: '14:00', category: '행사' },
      { id: 'n1', title: '가상 공지', date: '2027-02-02', category: '공지' },
    ],
    sundays: [{ id: '2027-02-14', date: '2027-02-14', off: true, planned: true, note: '연합' }, { id: '2027-02-28', date: '2027-02-28', planned: true, fellowship: '회별교제 후 팀별교제' }],
    courses: [{ id: 'c1', title: '가상수어', sessions: [{ no: 1, date: '2027-02-02', time: '19:00' }, { no: 2, date: '2027-02-09', time: '19:00', status: '취소' }, { no: 3, date: '2027-02-16', time: '19:00', status: '완료' }] }],
    config: [{ id: 'weekly', key: 'weekly', value: [{ dow: 3, time: '19:00', title: '수요말씀' }, { dow: 4, time: '19:30', title: '봉사자 교제' }] }],
  };
  await p.evaluate((d) => { const f = window.__fake; for (const [c, rows] of Object.entries(d)) { f.data[c].push(...rows); f.emit(c); } }, data);
  await p.waitForTimeout(200);
  const norm = (xs) => xs.map((x) => `${x.time || ''}|${x.category}|${String(x.title).replace(/\s*\([^)]*\)/g, '').replace(/ ✓$/, '').trim()}`).sort();
  const sc = makeSchedule(data);
  const diffs = [];
  for (let i = 0; i < 70; i++) {
    const day = new Date(Date.UTC(2027, 1, 1 + i)).toISOString().slice(0, 10);
    const app = norm(await p.evaluate((dd) => window.__dm.allOn(dd), day));
    const bot = norm(sc.itemsOn(day));
    if (JSON.stringify(app) !== JSON.stringify(bot)) diffs.push(`${day}\n   앱: ${app.join(' / ')}\n   알림: ${bot.join(' / ')}`);
  }
  assert(!diffs.length, `${diffs.length}일 다름\n` + diffs.slice(0, 3).join('\n'));
  await ctx.close();
});

// ================= 4단계: PWA (T14) =================
await check('T14: 앱 껍데기 캐시 — 같은 출처의 성공한 정적 응답만, 오류 응답 없음', async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('e2e_user', JSON.stringify({ email: 'admin@example.test', roles: ['admin'] })));
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${fakePort}/index.html#/home`);
  await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 });
  await p.reload(); await p.waitForTimeout(500);
  await p.evaluate(() => fetch('js/nope.js').catch(() => {}));
  await p.waitForTimeout(300);
  const keys = await p.evaluate(async () => { const out = []; for (const n of await caches.keys()) { const c = await caches.open(n); for (const r of await c.keys()) out.push(new URL(r.url).pathname); } return out; });
  assert(keys.some((k) => k.endsWith('/index.html')) && keys.some((k) => k.endsWith('/js/app.js')), keys.join());
  assert(!keys.some((k) => k.includes('nope')), '오류 응답이 캐시됨');
  assert(keys.every((k) => /\.(html|js|css|webmanifest|png|svg|ico|json)$/.test(k) || k.endsWith('/')), '정적 파일 아닌 것: ' + keys.join());
  const names = await p.evaluate(() => caches.keys());
  assert(names.length === 1, '이전 캐시가 남음: ' + names.join());
  await ctx.close();
});
await check('T14: 오프라인 — 앱 껍데기는 열리고 연결 끊김 안내', async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('e2e_user', JSON.stringify({ email: 'admin@example.test', roles: ['admin'] })));
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${fakePort}/index.html#/home`);
  await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 });
  await p.reload(); await p.waitForTimeout(500);
  await ctx.setOffline(true);
  await p.reload(); await p.waitForTimeout(600);
  assert(await visible(p, 'text=인터넷 연결이 끊겼습니다'), '오프라인 안내 없음');
  assert(await visible(p, 'text=준비 상태'), '오프라인에서 앱이 안 열림');
  await ctx.setOffline(false);
  await p.waitForTimeout(300);
  assert(!(await visible(p, 'text=인터넷 연결이 끊겼습니다')), '다시 연결됐는데 안내가 남음');
  await ctx.close();
});
await check('T14: 새 버전 — 바로 바꾸지 않고 안내, 입력 중이면 확인 후 교체', async () => {
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('e2e_user', JSON.stringify({ email: 'admin@example.test', roles: ['admin'] })));
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${fakePort}/index.html#/attendance`);
  await p.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 });
  await p.click('[data-act="attToggle"][data-id="m1"]'); // 저장 안 된 변경
  SW_SUFFIX = `\n// 새 버전 ${Date.now()}\n`;
  await p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); await r.update(); });
  await p.waitForSelector('#updateBtn', { timeout: 5000 });
  assert(await p.locator('[data-act="attToggle"][data-id="m1"].on').count() === 1, '안내만으로 화면이 바뀜');
  await p.click('#updateBtn');
  assert(await visible(p, '.ask-box >> text=저장하지 않은 출석'), '입력 보호 확인 없음');
  await p.click('.ask-box [data-no]');
  await p.waitForTimeout(300);
  assert(await p.locator('[data-act="attToggle"][data-id="m1"].on').count() === 1, '취소했는데 바뀜');
  await p.click('#updateBtn');
  await Promise.all([p.waitForEvent('load', { timeout: 5000 }), p.click('.ask-box [data-yes]')]);
  SW_SUFFIX = '';
  await ctx.close();
});

await check('역할표: 오른쪽 끝 칸 겸임 ⚠ 표시가 페이지를 넓히지 않음 (휴대폰 360px)', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/home', { viewport: { width: 360, height: 800 } });
  const d = await sunOf(p);
  await seed(p, (dd) => {
    const f = window.__fake;
    f.data.roles.push({ id: 'x1', date: dd, role: '통역', person: '가상봉사자', personIds: ['v1'] });
    f.data.roles.push({ id: 'x2', date: dd, role: '광고', person: '가상봉사자', personIds: ['v1'] });
    f.emit('roles');
  }, d);
  await p.goto(p.url().replace(/#.*/, '#/roles'));
  await p.waitForTimeout(300);
  assert(await p.locator('.dbl').count() === 2, '겸임 표시 없음');
  const r = await p.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  assert(r.sw <= r.cw, `페이지 가로 넘침 ${r.sw - r.cw}px`);
  await p.click(`[data-act="editRoleCell"][data-date="${d}"][data-role="광고"]`);
  const sh = await p.evaluate(() => document.querySelector('.sheet').getBoundingClientRect().left);
  assert(sh >= 0, `입력 창이 왼쪽으로 밀림 ${sh}`);
  await p.context().close();
});
await check('맡는 봉사 분야: 봉사자 프로필에서 지정 → 역할 고를 때 ★ 먼저', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/member/m1');
  await p.click('[data-act="editMember"]');
  assert(await p.locator('.sheet input[name="serves"]').first().isHidden(), '농인에게 봉사 분야 칸이 보임');
  await p.keyboard.press('Escape');
  await p.goto(p.url().replace(/#.*/, '#/member/v1'));
  await p.waitForTimeout(200);
  await p.click('[data-act="editMember"]');
  await p.click('.sheet label.check:has(input[name="serves"][value="찬송"])');
  await p.click('.sheet button[type="submit"]');
  await p.waitForTimeout(300);
  assert(await visible(p, '.profile >> text=맡는 봉사 분야'), '프로필에 분야 안 보임');
  const saved = await p.evaluate(() => window.__fake.data.members.find((m) => m.id === 'v1').serves);
  assert(JSON.stringify(saved) === '["찬송"]', `저장값 ${JSON.stringify(saved)}`);
  await p.goto(p.url().replace(/#.*/, '#/roles'));
  await p.waitForTimeout(200);
  await p.locator('[data-act="editRoleCell"][data-role="찬송"]').first().click();
  const first = () => p.evaluate(() => { const o = document.querySelector('#f_person_list option'); return o.value + '|' + (o.getAttribute('label') || ''); });
  assert(await first() === '가상봉사자|★ 찬송', `찬송 첫 후보 ${await first()}`);
  await p.selectOption('#f_role', '암송');
  assert(!(await first()).includes('★'), '암송인데 ★ 표시');
  await p.context().close();
});

await check('성도 출석: 출석/전체 = 올해 지난 주일 수 기준, 예전 예배 이름도 셈', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/member/m1');
  const want = await p.evaluate(() => {
    const t = new Date(); const y = t.getFullYear(); let n = 0; let last = '';
    const d = new Date(y, 0, 1); const iso = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    while (d <= t) { if (d.getDay() === 0) { n++; last = iso(d); } d.setDate(d.getDate() + 1); }
    // 예전 이름으로 저장된 기록만 둠: 이번 해 마지막 주일 '말씀 예배' 1건
    const f = window.__fake; f.data.attendance = [{ id: 'old1', date: last, service: '말씀 예배', present: ['m1'] }]; f.emit('attendance');
    return { n, y };
  });
  await p.waitForTimeout(200);
  const txt = await p.locator('.stats3').innerText();
  // 새해 첫 주일 전(예: 1월 1일)에는 올해 지난 주일이 없어 0/0
  assert(txt.includes(want.n ? `1/${want.n}` : '0/0') && txt.includes('출석/전체') && txt.includes(`${want.y}년 주일 출석률`), txt.replace(/\n/g, ' '));
  await p.context().close();
});

await check('성도 정보: 구원일 날짜 입력(생년월일 앞), 예전 글자 기록은 날짜를 넣기 전까지 유지', async () => {
  const p = await open({ email: 'admin@example.test', roles: ['admin'] }, '#/member/m1');
  await p.click('[data-act="editMember"]');
  const order = await p.$$eval('.sheet [name]', (els) => els.map((e) => e.name));
  assert(order.indexOf('salvation') === order.indexOf('birth') - 1, `순서: ${order.join(',')}`);
  assert(await p.getAttribute('.sheet input[name="salvation"]', 'type') === 'date', '날짜 칸 아님');
  await p.fill('.sheet input[name="salvation"]', '2015-08-01');
  await p.click('.sheet button[type="submit"]');
  await p.waitForTimeout(300);
  assert(await p.evaluate(() => window.__fake.data.members.find((m) => m.id === 'm1').salvation) === '2015-08-01', '저장 안 됨');
  const kv = await p.$$eval('.profile .kv', (ks) => ks.map((k) => k.innerText.replace(/\s+/g, ' ')));
  const iS = kv.findIndex((t) => t.startsWith('구원일')); const iB = kv.findIndex((t) => t.startsWith('생년월일'));
  assert(iS >= 0 && (iB < 0 || iS < iB), `상세 순서: ${kv.join(' | ')}`);
  // 예전 글자 기록
  await seed(p, () => { const f = window.__fake; f.data.members.find((m) => m.id === 'm2').salvation = '가상 수양회'; f.emit('members'); });
  await p.goto(p.url().replace(/#.*/, '#/member/m2'));
  await p.click('[data-act="editMember"]');
  assert(await visible(p, '.sheet >> text=기존 기록: 가상 수양회'), '기존 기록 안내 없음');
  await p.click('.sheet button[type="submit"]');
  await p.waitForTimeout(300);
  assert(await p.evaluate(() => window.__fake.data.members.find((m) => m.id === 'm2').salvation) === '가상 수양회', '예전 기록이 지워짐');
  await p.context().close();
});

// ---- 5단계: 화면·접근성 ----
await check('T15: PC 로그인 화면이 실제 가운데 (사이드바 여백 없음)', async () => {
  const p = await open({ email: 'x@example.test', state: 'needLogin' }, '', { viewport: { width: 1440, height: 900 } });
  const r = await p.evaluate(() => { const b = document.querySelector('.login').getBoundingClientRect(); return { cx: b.left + b.width / 2, cy: b.top + b.height / 2, pl: getComputedStyle(document.body).paddingLeft }; });
  assert(Math.abs(r.cx - 720) <= 2, `가로 중앙 아님 ${r.cx}`);
  assert(Math.abs(r.cy - 450) <= 60, `세로 중앙 아님 ${r.cy}`);
  assert(r.pl === '0px', `왼쪽 여백 ${r.pl}`);
  assert(await visible(p, 'text=담당자에게 문의'), '지원 안내 없음');
  await p.context().close();
});
await check('T15: 키보드 — Tab으로 카드에 가서 Enter로 열고, Esc로 닫으면 제자리로', async () => {
  const p = await open(null, '#/settings', { viewport: { width: 1024, height: 768 } });
  await p.click('[data-act="sampleData"]').catch(() => {});
  await p.waitForTimeout(600);
  await p.goto(`http://127.0.0.1:${localPort}/index.html#/home`);
  await p.waitForTimeout(400);
  const card = p.locator('.notice[data-act="editEvent"]').first();
  assert(await card.getAttribute('tabindex') === '0' && await card.getAttribute('role') === 'button', '카드에 키보드 이동 불가');
  await card.focus();
  await p.keyboard.press('Enter');
  await p.waitForSelector('#modal:not([hidden]) form', { timeout: 2000 });
  await p.keyboard.press('Escape');
  await p.waitForTimeout(100);
  assert(await p.evaluate(() => document.activeElement?.matches('.notice[data-act="editEvent"]')), '닫은 뒤 포커스가 제자리로 안 돌아옴');
  const ring = await card.evaluate((el) => getComputedStyle(el).outlineStyle);
  assert(ring !== 'none', '포커스 테두리 안 보임');
  assert(!p.errors.length, p.errors.join(' / '));
  await p.context().close();
});
await check('T15: 큰 글씨 모드 — 이 기기에서만 켜고 끔', async () => {
  const p = await open(null, '#/settings');
  const fs = () => p.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));
  const before = await fs();
  await p.click('[data-act="textSize"][data-v="large"]');
  assert(await fs() > before + 1, '글씨가 안 커짐');
  await p.reload(); await p.waitForTimeout(300);
  assert(await fs() > before + 1, '다시 열면 원래대로');
  await p.click('[data-act="textSize"][data-v="normal"]');
  assert(await fs() === before, '보통으로 안 돌아옴');
  await p.context().close();
});
await check('사진 일괄 등록 — 사진이 아닌 파일·빈 파일 안내', async () => {
  const p = await open(null, '#/photos');
  await p.setInputFiles('#bulkFile', [
    { name: 'memo.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    { name: 'empty.jpg', mimeType: 'image/jpeg', buffer: Buffer.alloc(0) },
  ]);
  await p.waitForSelector('.ask-box', { timeout: 2000 });
  const t = await p.textContent('.ask-box');
  assert(t.includes('2개 파일은 넣지 않습니다') && t.includes('memo.pdf') && t.includes('빈 파일'), t);
  await p.click('.ask-box [data-yes]');
  assert(await visible(p, 'text=넣을 사진이 없습니다'), '안내 없음');
  await p.context().close();
});

await browser.close();
fakeSrv.close(); localSrv.close();
const fail = results.filter((r) => !r[1]).length;
console.log(`\n${results.length - fail}/${results.length} 통과`);
process.exit(fail ? 1 : 0);
