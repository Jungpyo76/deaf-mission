// 일정 분류 호환 (저장된 값은 그대로 두고 읽을 때 변환)
// - 예전 '총회·집회' → '총회' / '교회집회'(대전도집회)
// - '집회(대구교회)', '소집회' → '교회집회'
// - '전국' → '총회'
// 앱(js/app.js)과 알림(tools/notify-core.mjs)이 함께 씀
export const OLD_GA = '총회·집회';
export const CAT_GA = '총회';
export const CAT_LOCAL = '교회집회';
const TO_LOCAL = ['집회(대구교회)', '소집회'];

/** 예전 분류 → 새 분류 */
export function normCat(category, title = '') {
  if (TO_LOCAL.includes(category)) return CAT_LOCAL;
  if (category === '전국') return CAT_GA;
  if (category !== OLD_GA) return category;
  return /대전도집회/.test(title) ? CAT_LOCAL : CAT_GA;
}
export const normEvent = (e) => {
  if (!e) return e;
  const c = normCat(e.category, e.title);
  return c === e.category ? e : { ...e, category: c };
};
/** 알림·필터에 저장된 분류 목록: 예전 '총회·집회'를 고른 사람은 총회·교회집회 둘 다 */
export function normCats(list) {
  const out = [];
  for (const c of list || []) for (const x of c === OLD_GA ? [CAT_GA, CAT_LOCAL] : [normCat(c)]) if (!out.includes(x)) out.push(x);
  return out;
}
