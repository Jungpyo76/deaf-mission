// 담당자(사람) 연결 규칙 — 순수 함수 (브라우저·Node 테스트 공용)
// 이름은 표시용으로 남기고, 가능하면 바뀌지 않는 성도 ID(memberId)를 함께 저장한다.
// 동명이인은 자동으로 확정하지 않는다.

export const splitNames = (text) => String(text || '').split(/\s*[,，、]\s*/).map((x) => x.trim()).filter(Boolean);

/** 동명이인 구별용 표시 이름: "이름 · 구역/직분" */
export function labelOf(m, members) {
  const dup = members.filter((x) => x.name === m.name && !x.deleted).length > 1;
  if (!dup) return m.name;
  return `${m.name} · ${m.group || m.position || m.kind || m.id.slice(0, 4)}`;
}

/**
 * 이름(또는 "이름 · 구역" 표시 이름) 하나 → { name, id|null, status }
 * status: 'ok'(유일 일치) | 'ambiguous'(동명이인) | 'external'(명단에 없음: 외부 설교자 등)
 */
export function resolveOne(raw, members) {
  const live = members.filter((m) => !m.deleted);
  const byLabel = live.filter((m) => labelOf(m, live) === raw);
  if (byLabel.length === 1) return { name: byLabel[0].name, id: byLabel[0].id, status: 'ok' };
  const same = live.filter((m) => m.name === raw);
  if (same.length === 1) return { name: raw, id: same[0].id, status: 'ok' };
  if (same.length > 1) return { name: raw, id: null, status: 'ambiguous', candidates: same.map((m) => m.id) };
  return { name: raw, id: null, status: 'external' };
}

/** 쉼표로 여러 명 → { names:[표시이름], ids:[id|null], ambiguous:[이름] } */
export function resolveMany(text, members) {
  const rs = splitNames(text).map((n) => resolveOne(n, members));
  return { names: rs.map((r) => r.name), ids: rs.map((r) => r.id), ambiguous: rs.filter((r) => r.status === 'ambiguous').map((r) => r.name), results: rs };
}

/** 저장된 담당 기록 → 지금 보여 줄 이름들 (ID가 있으면 성도의 현재 이름: 개명 반영) */
export function displayNames(names, ids, members) {
  return (names || []).map((n, i) => {
    const id = ids?.[i];
    const m = id && members.find((x) => x.id === id);
    return m ? m.name : n;
  });
}

/** 이 담당 기록이 이 성도의 것인가 (ID 우선, ID가 없을 때만 이름 일치) */
export function isMine(names, ids, me) {
  if (!me) return false;
  return (names || []).some((n, i) => (ids?.[i] ? ids[i] === me.id : n === me.name));
}

/** 같은 날 한 사람이 여러 역할 → 겸임 목록 [{ who, roles:[] }] (ID 우선, 없으면 이름) */
export function doubleBooked(entries) {
  // entries: [{ role, names:[], ids:[] }]
  const by = new Map();
  for (const e of entries) e.names.forEach((n, i) => {
    const k = e.ids?.[i] || `name:${n}`;
    if (!by.has(k)) by.set(k, { who: n, roles: [] });
    if (!by.get(k).roles.includes(e.role)) by.get(k).roles.push(e.role);
  });
  return [...by.values()].filter((x) => x.roles.length > 1);
}

/**
 * 기존 이름 기반 기록 점검 — 아무것도 쓰지 않음.
 * items: [{ ref, names:[], ids:[] }] → { linkable:[{ref, ids}], ambiguous:[{ref,name}], external:[{ref,name}], linked:n }
 * linkable = 모든 이름이 유일하게 일치해서 ID를 채울 수 있는 기록 (동명이인·외부가 하나라도 있으면 해당 자리만 비움)
 */
export function linkReport(items, members) {
  const out = { linkable: [], ambiguous: [], external: [], linked: 0 };
  for (const it of items) {
    const names = it.names || [];
    if (!names.length) continue;
    const cur = it.ids || [];
    if (names.every((_, i) => cur[i])) { out.linked++; continue; }
    const ids = names.map((n, i) => {
      if (cur[i]) return cur[i];
      const r = resolveOne(n, members);
      if (r.status === 'ambiguous') out.ambiguous.push({ ref: it.ref, name: n });
      if (r.status === 'external') out.external.push({ ref: it.ref, name: n });
      return r.id;
    });
    if (ids.some((id, i) => id && !cur[i])) out.linkable.push({ ref: it.ref, ids });
  }
  return out;
}

/**
 * 주일 준비 상태 — 실제 기록으로만 계산. 데이터가 없으면 해당 항목을 만들지 않는다.
 * input: { off, order:[역할], persons:{역할:[이름]}, entries(겸임용), transport:[{label, driver}], todos:[{text,due,done}], today }
 */
export function readiness({ off, order = [], persons = {}, entries = [], transport = [], todos = [], today }) {
  const items = [];
  if (!off) {
    const missing = order.filter((r) => !(persons[r] || []).length);
    if (missing.length) items.push({ kind: 'unassigned', level: 'warn', text: `담당 미정 ${missing.length}: ${missing.join(', ')}`, link: '#/roles' });
    const dbl = doubleBooked(entries);
    if (dbl.length) items.push({ kind: 'double', level: 'info', text: `겸임 ${dbl.length}: ${dbl.map((d) => `${d.who}(${d.roles.join('·')})`).join(', ')}`, link: '#/roles' });
    const noDriver = transport.filter((t) => !t.driver);
    if (noDriver.length) items.push({ kind: 'driver', level: 'warn', text: `운전자 미정 ${noDriver.length}: ${noDriver.map((t) => t.label).join(', ')}`, link: '#/transport' });
  }
  const overdue = todos.filter((t) => !t.done && t.due && t.due < today);
  if (overdue.length) items.push({ kind: 'overdue', level: 'warn', text: `기한 지난 회의 할 일 ${overdue.length}`, link: '#/minutes' });
  return items;
}
