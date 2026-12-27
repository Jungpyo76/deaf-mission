// 주중 고정 일정의 날짜별 변경 (config 'weeklyEx': { 'YYYY-MM-DD|이름': { title, time, place, note, off } })
// 앱(js/app.js)과 알림(tools/notify-core.mjs)이 같이 씀
export const exKey = (day, title) => `${day}|${title}`;

/** 그날(요일 dow)의 주중 고정 일정. off(쉼)는 keepOff일 때만 남김(앱 표시용) */
export function weeklyItems(cfg, ex, day, dow, { keepOff = false } = {}) {
  const out = [];
  (cfg || []).forEach((w, i) => {
    if (Number(w.dow) !== dow) return;
    const x = (ex || {})[exKey(day, w.title)];
    if (x?.off && !keepOff) return;
    out.push({ idx: i, base: w, title: x?.title || w.title, time: x?.time ?? w.time, place: x?.place || '', note: x?.note || '', off: !!x?.off, changed: !!x });
  });
  return out;
}
