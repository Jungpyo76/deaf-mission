/** 사진 일괄 등록 파일 검사 (DOM 없이 테스트 가능) */
export const BULK_MAX_IMG = 15 * 1024 * 1024, BULK_MAX_JSON = 30 * 1024 * 1024, BULK_MAX_N = 300;
/** 사진 일괄 등록 파일 검사 (순수 함수: 유형·크기·개수) */
export function checkBulkFiles(files) {
  const ok = [], bad = [];
  for (const f of files) {
    const json = /json/.test(f.type) || /\.json$/i.test(f.name);
    const img = /^image\/(jpeg|png|webp|gif|heic|heif|bmp)$/.test(f.type) || (!f.type && /\.(jpe?g|png|webp|gif|heic|heif|bmp)$/i.test(f.name));
    if (!json && !img) bad.push({ name: f.name, why: '사진·JSON 파일이 아님' });
    else if (json && f.size > BULK_MAX_JSON) bad.push({ name: f.name, why: '파일이 너무 큼(30MB 초과)' });
    else if (img && f.size > BULK_MAX_IMG) bad.push({ name: f.name, why: '사진이 너무 큼(15MB 초과)' });
    else if (!f.size) bad.push({ name: f.name, why: '빈 파일' });
    else if (ok.length >= BULK_MAX_N) bad.push({ name: f.name, why: `한 번에 ${BULK_MAX_N}개까지` });
    else ok.push(f);
  }
  return { ok, bad };
}
