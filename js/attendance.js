// 출석 세션 규칙 (순수 함수 — 브라우저와 Node 테스트에서 함께 씀)
// - 세션 = 날짜(YYYY-MM-DD, 한국 시간) + 예배 종류 키(serviceKey)
// - 새 기록의 문서 ID는 `${date}_${serviceKey}` 로 고정 → 두 기기가 동시에 처음 저장해도 문서가 하나
// - 예전 기록(랜덤 ID, 예전 예배 이름)은 그대로 두고, 같은 세션이면 그 문서를 이어서 씀

/** 예배 이름(예전 이름 포함) → 바뀌지 않는 키 */
export const SERVICE_KEY = {
  '주일 말씀': 'sun', 주일예배: 'sun', '말씀 예배': 'sun',
  '오후 교제': 'aft', 오후예배: 'aft',
  수요말씀: 'wed', 수요예배: 'wed',
  '봉사자 교제': 'vol',
  수어교육: 'edu',
  금요기도회: 'fri',
  기타: 'etc',
};

/** 알 수 없는 이름도 안정적인 키로 (문서 ID에 못 쓰는 / 는 바꿈) */
export function serviceKey(name) {
  const n = String(name || '').trim();
  return SERVICE_KEY[n] || 'x-' + n.replace(/[/\s.#$[\]]+/g, '_').slice(0, 40);
}

export const sessionId = (date, service) => `${date}_${serviceKey(service)}`;

const keyOf = (r) => r.serviceKey || serviceKey(r.service);

/** 이 세션의 기록들: primary = 이어서 쓸 문서, dups = 같은 세션의 다른 문서(중복 후보) */
export function findSession(records, date, service) {
  const k = serviceKey(service);
  const id = `${date}_${k}`;
  const same = records.filter((r) => r.date === date && keyOf(r) === k && !r.deleted);
  if (!same.length) return { id, primary: null, dups: [] };
  // 고정 ID 문서가 있으면 그것, 없으면 가장 먼저 만든 예전 문서
  const sorted = [...same].sort((a, b) => (a.id === id ? -1 : b.id === id ? 1 : (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id))));
  return { id: sorted[0].id, primary: sorted[0], dups: sorted.slice(1) };
}

const setOf = (x) => new Set(x || []);

/**
 * 변경분 병합: 내가 불러온 뒤(base) 바꾼 것만 서버 최신값(server)에 반영.
 * mine = { present:Set|Array, guests, note }, resolve = { guests:'mine'|'theirs', note:'mine'|'theirs' }
 * 반환: { next, conflicts:[{field, base, theirs, mine}], added, removed, othersChanged }
 */
export function mergeAttendance(server, base, mine, resolve = {}) {
  const b = setOf(base?.present);
  const m = setOf(mine.present);
  const added = [...m].filter((x) => !b.has(x));
  const removed = [...b].filter((x) => !m.has(x));
  const srv = server && !server.deleted ? server : null;
  const out = setOf(srv?.present);
  // 다른 사람이 바꾼 성도 수 (base 대비 서버)
  const s = setOf(srv?.present);
  const othersChanged = [...s].filter((x) => !b.has(x)).length + [...b].filter((x) => !s.has(x)).length;
  added.forEach((x) => out.add(x));
  removed.forEach((x) => out.delete(x));

  const conflicts = [];
  const pick = (field, def) => {
    const bv = base?.[field] ?? def;
    const sv = srv ? (srv[field] ?? def) : bv;
    const mv = mine[field] ?? def;
    if (mv === bv) return sv; // 나는 안 바꿈 → 서버값
    if (sv === bv || sv === mv) return mv; // 서버는 안 바꿈 → 내 값
    // 둘 다 다르게 바꿈
    if (resolve[field] === 'mine') return mv;
    if (resolve[field] === 'theirs') return sv;
    conflicts.push({ field, base: bv, theirs: sv, mine: mv });
    return sv;
  };
  const guests = pick('guests', 0);
  const note = pick('note', '');
  return { next: { present: [...out], guests, note }, conflicts, added, removed, othersChanged };
}

/** 관리자 검토용 중복 보고서: 같은 날짜·같은 예배 키에 문서가 2개 이상 (자동 삭제·합치기 없음) */
export function duplicateReport(records) {
  const g = new Map();
  for (const r of records) {
    if (r.deleted || !r.date) continue;
    const k = `${r.date}_${keyOf(r)}`;
    if (!g.has(k)) g.set(k, []);
    g.get(k).push(r);
  }
  return [...g.entries()].filter(([, rs]) => rs.length > 1)
    .map(([key, rs]) => ({
      key, date: rs[0].date,
      names: [...new Set(rs.map((r) => r.service))],
      docs: rs.map((r) => ({ id: r.id, service: r.service, count: (r.present || []).length, guests: r.guests || 0, fixedId: r.id === key })),
      union: new Set(rs.flatMap((r) => r.present || [])).size,
    }))
    .sort((a, b) => b.date.localeCompare(a.date));
}
