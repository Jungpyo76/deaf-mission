// 알림 규칙 — 가상 데이터만. 실제 발송·Firestore 접속 없음
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeSchedule, eligibleSubs, classify, deviceId, planRun, settle, pruneSent, noticeMessage, kstNow, REG } from '../../tools/notify-core.mjs';

const titles = (xs) => xs.map((x) => `${x.time || ''} ${x.title}`.trim());

test('T10: 주일 정기일정·교제 순환', () => {
  const sc = makeSchedule({});
  // 2027-01-03 = 첫째 주일 → 전체교제
  assert.deepEqual(titles(sc.itemsOn('2027-01-03')), ['10:00 봉사자 모임', '11:00 주일 말씀', '13:00 오후 교제 (점심식사 후) · 전체교제']);
  // 2027-01-17 = 셋째 주일, 1월(홀수) + zoneOdd false → 초청교제
  assert.match(titles(sc.itemsOn('2027-01-17'))[2], /초청교제/);
  // 2027-02-21 = 셋째 주일, 2월(짝수) → 구역교제
  assert.match(titles(sc.itemsOn('2027-02-21'))[2], /구역교제/);
  // 수요말씀·봉사자 교제
  assert.deepEqual(titles(sc.itemsOn('2027-01-06')), ['19:00 수요말씀']);
  assert.deepEqual(titles(sc.itemsOn('2027-01-07')), ['19:30 봉사자 교제']);
});

test('T10: 대전도집회 주간은 주중 정기일정 쉼, 주일은 집회로 대체 (따로 계획하면 그 계획)', () => {
  const events = [{ id: 'r', title: '대전도집회', date: '2027-03-01', endDate: '2027-03-07', category: '총회·집회' }];
  const sc = makeSchedule({ events });
  assert.deepEqual(titles(sc.itemsOn('2027-03-03')).filter((t) => /수요말씀/.test(t)), []);
  assert.deepEqual(titles(sc.itemsOn('2027-03-07')).filter((t) => !/^대전도집회$/.test(t)), ['11:00 대전도집회 주일 집회 (11:00~12:30)']);
  const sc2 = makeSchedule({ events, sundays: [{ id: '2027-03-07', planned: true }] });
  assert.equal(sc2.itemsOn('2027-03-07').filter((i) => i.category === REG).length, 3);
});

test('예전 총회·집회 분류: 알림에서 총회 / 교회집회로 나뉘고, 예전 선택은 둘 다 받음', () => {
  const events = [{ id: 'r', title: '대전도집회', date: '2027-03-01', endDate: '2027-03-07', category: '총회·집회' }, { id: 's', title: '춘계 수양회', date: '2027-03-02', category: '총회·집회' }];
  const sc = makeSchedule({ events });
  const cats = sc.itemsOn('2027-03-02').map((i) => i.category);
  assert.ok(cats.includes('교회집회') && cats.includes('총회') && !cats.includes('총회·집회'));
});

test('주중 고정 일정 날짜별 변경: 이 날만 시간·이름 변경, 쉼은 알림에서 빠짐', () => {
  const ex = { '2027-01-06|수요말씀': { title: '수요말씀(소예배실)', time: '19:30' }, '2027-01-07|봉사자 교제': { off: true } };
  const sc = makeSchedule({ config: [{ key: 'weeklyEx', value: ex }] });
  assert.deepEqual(titles(sc.itemsOn('2027-01-06')), ['19:30 수요말씀(소예배실)']);
  assert.deepEqual(titles(sc.itemsOn('2027-01-07')), []);
  assert.deepEqual(titles(sc.itemsOn('2027-01-13')), ['19:00 수요말씀']);
});

test('T10: 특별 일정 주일, 예전 교제 이름, 수어교육 취소 회기 제외', () => {
  const sc = makeSchedule({
    sundays: [{ id: '2027-01-10', off: true, note: '연합' }, { id: '2027-01-24', fellowship: '회별교제 후 팀별교제' }],
    courses: [{ title: '가상수어', sessions: [{ no: 1, date: '2027-01-05', time: '19:00' }, { no: 2, date: '2027-01-12', time: '19:00', status: '취소' }] }],
  });
  assert.deepEqual(titles(sc.itemsOn('2027-01-10')), ['주일 특별 일정']);
  assert.match(titles(sc.itemsOn('2027-01-24'))[2], /· 회별교제$/);
  assert.deepEqual(titles(sc.itemsOn('2027-01-05')), ['19:00 가상수어 1회기']);
  assert.deepEqual(titles(sc.itemsOn('2027-01-12')), []);
});

test('KST 기준 날짜: UTC 15시 = 한국 다음날 0시', () => {
  assert.deepEqual(kstNow(Date.parse('2026-12-31T15:00:00Z')), { today: '2027-01-01', hour: 0 });
});

test('T09: 회수·중지·미등록 계정 기기에는 보내지 않음', () => {
  const r = eligibleSubs(
    [{ id: 't1', email: 'A@example.test' }, { id: 't2', email: 'b@example.test' }, { id: 't3', email: 'gone@example.test' }, { id: 't4' }],
    [{ id: 'a@example.test' }, { id: 'b@example.test', enabled: false }],
  );
  assert.deepEqual(r.subs.map((s) => s.id), ['t1']);
  assert.deepEqual(r.skipped, { noAccount: 1, disabled: 1, noEmail: 1 });
});

test('FCM 응답 분류', () => {
  assert.equal(classify(200), 'ok');
  assert.equal(classify(404, { error: { status: 'NOT_FOUND' } }), 'permanent');
  assert.equal(classify(400, { error: { status: 'INVALID_ARGUMENT', details: [{ errorCode: 'UNREGISTERED' }] } }), 'permanent');
  assert.equal(classify(400, { error: { status: 'INVALID_ARGUMENT', message: 'The registration token is not a valid FCM registration token' } }), 'permanent');
  assert.equal(classify(503, { error: { status: 'UNAVAILABLE' } }), 'transient');
  assert.equal(classify(429, {}), 'transient');
  assert.equal(classify(401, {}), 'fatal');
  assert.equal(classify(0, {}), 'transient');
});

test('잠금 화면: 공지 본문은 보내지 않음', () => {
  const m = noticeMessage([{ id: 'n1', title: '가상 공지', note: '가상 민감 본문' }]);
  assert.ok(!JSON.stringify(m).includes('민감'));
});

test('익명 기기 ID: 토큰 원문 없음, 같은 토큰은 같은 ID', () => {
  const d = deviceId('secret-token-abc');
  assert.match(d, /^dev-[0-9a-f]{12}$/);
  assert.equal(d, deviceId('secret-token-abc'));
  assert.ok(!d.includes('secret'));
});

const SUBS = [
  { id: 'tokA', token: 'tokA', email: 'a@example.test', cats: ['공지', REG], times: ['eve', 'morn'] },
  { id: 'tokB', token: 'tokB', email: 'b@example.test', cats: [REG], times: ['eve'] },
];
const sc = makeSchedule({});
const NOW = { today: '2027-01-02', hour: 20, ms: Date.parse('2027-01-02T11:00:00Z') };

test('T13: 첫 실행은 예전 공지를 보내지 않고 기준만 잡음', () => {
  const p = planRun({ now: NOW, subs: SUBS, events: [{ id: 'n0', category: '공지', title: 'x', createdAt: 1 }], schedule: sc, state: {} });
  assert.equal(p.jobs.filter((j) => j.keys[0].startsWith('notice')).length, 0);
  assert.ok(p.next.noticeTs >= 1);
});

test('T13: 부분 실패 → 성공 기기는 다시 안 보냄, 실패 기기만 재시도, 모두 끝나야 상태 전진', () => {
  const events = [{ id: 'n1', category: '공지', title: '가상공지', createdAt: 100 }];
  const state = { noticeTs: 50 };
  let sent = {};
  let p = planRun({ now: NOW, subs: SUBS, events, schedule: sc, state, sent });
  // 공지 1(A) + 내일 일정 2(A, B)
  assert.deepEqual(p.jobs.map((j) => j.keys[0].split(':')[0]).sort(), ['eve', 'eve', 'notice']);
  const devA = deviceId('tokA'); const devB = deviceId('tokB');
  const results = p.jobs.map((j) => ({ dev: j.dev, keys: j.keys, result: j.dev === devB ? 'transient' : 'ok' }));
  let r = settle({ now: NOW, state, next: p.next, groups: p.groups, sent, results });
  assert.equal(r.state.noticeTs, 100, '공지는 A만 대상이라 끝남');
  assert.equal(r.state.eve, undefined, 'B가 실패해 저녁 알림 상태는 그대로');
  sent = r.sent;
  // 다음 실행: B만 재시도
  p = planRun({ now: NOW, subs: SUBS, events, schedule: sc, state: r.state, sent });
  assert.deepEqual(p.jobs.map((j) => j.dev), [devB]);
  r = settle({ now: NOW, state: r.state, next: p.next, groups: p.groups, sent, results: [{ dev: devB, keys: p.jobs[0].keys, result: 'ok' }] });
  assert.equal(r.state.eve, NOW.today);
  assert.equal(sent[devA]['eve:2027-01-03'], 'ok');
});

test('T13: 계속 실패하는 기기는 재시도 한도 후 멈춤(다른 기기 상태 막지 않음)', () => {
  let sent = {}; let state = { noticeTs: 50 };
  const devB = deviceId('tokB');
  for (let i = 0; i < 3; i++) {
    const p = planRun({ now: NOW, subs: [SUBS[1]], events: [], schedule: sc, state, sent });
    const r = settle({ now: NOW, state, next: p.next, groups: p.groups, sent, results: p.jobs.map((j) => ({ dev: j.dev, keys: j.keys, result: 'transient' })) });
    sent = r.sent; state = r.state;
  }
  assert.equal(sent[devB]['eve:2027-01-03'], 3);
  assert.equal(state.eve, NOW.today);
  assert.equal(planRun({ now: NOW, subs: [SUBS[1]], events: [], schedule: sc, state: {}, sent }).jobs.length, 0);
});

test('T13: 새 공지가 더해져도 이미 받은 공지는 다시 안 보냄', () => {
  const devA = deviceId('tokA');
  const k1 = `notice:${kstNow(100).today}:n1`;
  const p = planRun({ now: NOW, subs: [SUBS[0]], events: [{ id: 'n1', category: '공지', title: '하나', createdAt: 100 }, { id: 'n2', category: '공지', title: '둘', createdAt: 200 }], schedule: sc, state: { noticeTs: 50, eve: NOW.today }, sent: { [devA]: { [k1]: 'ok' } } });
  const j = p.jobs.find((x) => x.keys[0].startsWith('notice'));
  assert.equal(j.keys.length, 1);
  assert.match(j.msg.title, /둘/);
});

test('기기별 기록 정리: 3일 지난 날짜 키 삭제', () => {
  const out = pruneSent({ d1: { 'eve:2026-12-01': 'ok', 'eve:2027-01-02': 'ok' }, d2: { 'morn:2026-11-01': 'ok' } }, '2027-01-03');
  assert.deepEqual(out, { d1: { 'eve:2027-01-02': 'ok' } });
});

test('기기별 기록 정리: 진행 중인 공지 기록은 오래돼도 남김', () => {
  const out = pruneSent({ d1: { 'notice:2026-11-01:n1': 'ok', 'notice:2026-11-01:n0': 'ok' } }, '2027-01-03', 3, ['n1']);
  assert.deepEqual(out, { d1: { 'notice:2026-11-01:n1': 'ok' } });
});

test('수요말씀 담당: 일정 계산·알림 본문에 붙음, 주일 역할·다른 날은 안 붙음', async () => {
  const { dutyText, isWedRole } = await import('../../js/weekly.js');
  const roles = [
    { date: '2027-01-06', role: '말씀준비', person: '가상A' },
    { date: '2027-01-06', role: '통역', person: '가상B, 가상C' },
    { date: '2027-01-03', role: '통역', person: '가상D' }, // 주일 통역은 수요말씀 아님
  ];
  assert.equal(isWedRole(roles[0]), true);
  assert.equal(isWedRole(roles[2]), false);
  assert.equal(dutyText(roles, '2027-01-06'), '말씀준비 가상A · 통역 가상B, 가상C');
  assert.equal(dutyText(roles, '2027-01-13'), '');
  const s2 = makeSchedule({ roles });
  const wed = s2.itemsOn('2027-01-06').find((i) => i.title === '수요말씀');
  assert.equal(wed.who, '말씀준비 가상A · 통역 가상B, 가상C');
  assert.ok(!s2.itemsOn('2027-01-07').some((i) => i.who));
  const p = planRun({ now: { today: '2027-01-05', hour: 20, ms: 0 }, subs: SUBS, events: [], schedule: s2, state: { noticeTs: 1 } });
  const eve = p.jobs.find((j) => j.keys[0] === 'eve:2027-01-06');
  assert.match(eve.msg.body, /수요말씀 \(말씀준비 가상A · 통역 가상B, 가상C\)/);
});
