// 찬송·암송 목록(library)과 주일 기록(sundays.details) 연결 — DOM 없이 테스트 가능
// library 항목: { id, kind: '찬송'|'암송', no: '288'(찬송 번호), title, ref: '시편 23:1'(암송 장절), video: 'https://…', note }
export const PRAISE_KINDS = ['찬송', '암송'];

const squash = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
/** 찬송 기록에서 번호 찾기: '288장 …', '288 …', '새찬송가 288장' */
export function hymnNo(text) {
  const m = String(text || '').match(/(\d{1,4})\s*장/) || String(text || '').match(/^\s*(\d{1,4})(?!\d|:)/);
  return m ? String(Number(m[1])) : '';
}
/** 목록 항목을 주일 편집 칸에 넣을 글자로 */
export function itemText(it) {
  if (!it) return '';
  if (it.kind === '찬송') return [it.no ? `${Number(it.no)}장` : '', it.title || ''].filter(Boolean).join(' ');
  return [it.ref || '', it.title || ''].filter(Boolean).join(' ');
}
/** 목록에서 보여 줄 이름 */
export const itemLabel = (it) => itemText(it) || '(이름 없음)';

/** 주일 기록 글자 → 목록 항목 (번호 또는 장절로 찾음. 없으면 제목 전체 일치) */
export function matchItem(kind, text, library) {
  const list = (library || []).filter((x) => x.kind === kind && !x.deleted);
  if (!text || !list.length) return null;
  if (kind === '찬송') {
    const no = hymnNo(text);
    if (no) { const hit = list.find((x) => x.no && String(Number(x.no)) === no); if (hit) return hit; }
  } else {
    const t = squash(text);
    const hit = list.filter((x) => x.ref && t.includes(squash(x.ref))).sort((a, b) => squash(b.ref).length - squash(a.ref).length)[0];
    if (hit) return hit;
  }
  const t = squash(text);
  return list.find((x) => x.title && squash(x.title) === t) || null;
}

/**
 * 주일 기록 모음: [{ date, kind, text, who, item }] 최신순
 * sundays: [{ id|date, details: {찬송, 암송} }], roles: [{date, role, person}]
 */
export function usageList(sundays, roles, library, { from = '', to = '9999-12-31' } = {}) {
  const out = [];
  for (const s of sundays || []) {
    const date = s.date || s.id;
    if (!date || date < from || date > to) continue;
    for (const kind of PRAISE_KINDS) {
      const text = (s.details || {})[kind];
      if (!text) continue;
      const who = (roles || []).filter((r) => r.date === date && r.role === kind).map((r) => r.person).filter(Boolean).join(', ');
      out.push({ date, kind, text, who, item: matchItem(kind, text, library) });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** 항목별 사용 요약: { [id]: { count, last, year } } */
export function usageStats(usage, year) {
  const st = {};
  for (const u of usage) {
    if (!u.item) continue;
    const s = (st[u.item.id] ||= { count: 0, last: '', year: 0 });
    s.count++;
    if (u.date > s.last) s.last = u.date;
    if (u.date.startsWith(String(year))) s.year++;
  }
  return st;
}

/** 영상 주소는 http(s)만 */
export const safeUrl = (u) => (/^https?:\/\/[^\s"'<>]+$/i.test(String(u || '').trim()) ? String(u).trim() : '');

/** 암송 글자에서 장절만: '벧전 1:8-9 예수를 …' → '벧전 1:8-9'. 장절이 없으면 그대로 */
export function verseRef(text) {
  const t = String(text || '').trim();
  const m = t.match(/^((?:[1-3]\s*)?[가-힣A-Za-z]+(?:\s*[가-힣A-Za-z]+)?\s*\d+\s*[:：장]\s*\d+(?:\s*절)?(?:\s*[-~,]\s*\d+(?:\s*[:：]\s*\d+)?(?:\s*절)?)*)/);
  return m ? m[1].trim() : t;
}
