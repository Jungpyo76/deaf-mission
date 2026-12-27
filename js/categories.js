// 일정 분류 호환: 예전 '총회·집회'를 '총회'와 '집회(대구교회)'로 나눔 (저장된 값은 그대로 두고 읽을 때 변환)
// 앱(js/app.js)과 알림(tools/notify-core.mjs)이 함께 씀
export const OLD_GA = '총회·집회';
export const CAT_GA = '총회';
export const CAT_LOCAL = '집회(대구교회)';

/** 예전 분류 → 새 분류. 대전도집회는 대구교회 집회, 나머지(수양회·수련회·타 지역 집회 등)는 총회 */
export function normCat(category, title = '') {
  if (category !== OLD_GA) return category;
  return /대전도집회/.test(title) ? CAT_LOCAL : CAT_GA;
}
export const normEvent = (e) => (e && e.category === OLD_GA ? { ...e, category: normCat(e.category, e.title) } : e);
/** 알림·필터에 저장된 분류 목록: 예전 '총회·집회'를 고른 사람은 둘 다 */
export function normCats(list) {
  const out = [];
  for (const c of list || []) for (const x of c === OLD_GA ? [CAT_GA, CAT_LOCAL] : [c]) if (!out.includes(x)) out.push(x);
  return out;
}
