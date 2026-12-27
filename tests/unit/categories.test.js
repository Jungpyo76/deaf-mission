import test from 'node:test';
import assert from 'node:assert/strict';
import { normCat, normEvent, normCats } from '../../js/categories.js';

test('예전 분류 바꾸기: 총회·집회 나누기, 집회(대구교회)·소집회 → 교회집회', () => {
  assert.equal(normCat('총회·집회', '대전도집회 (가상 목사)'), '교회집회');
  assert.equal(normCat('총회·집회', '춘계 수양회'), '총회');
  assert.equal(normCat('총회·집회', '창원집회'), '총회');
  assert.equal(normCat('집회(대구교회)', '대전도집회'), '교회집회');
  assert.equal(normCat('소집회', '초등부 숙박집회'), '교회집회');
  assert.equal(normCat('교회', '대전도집회'), '교회');
  assert.equal(normCat('전국', '가상 전국 행사'), '총회');
  assert.equal(normCat('전국 농선부', '가상'), '전국 농선부');
  const e = { id: 'a', title: '대전도집회', category: '총회·집회' };
  assert.equal(normEvent(e).category, '교회집회');
  assert.equal(e.category, '총회·집회'); // 원본은 그대로
  const same = { id: 'b', category: '교회' };
  assert.equal(normEvent(same), same);
  assert.deepEqual(normCats(['공지', '총회·집회', '총회', '소집회', '집회(대구교회)', '전국']), ['공지', '총회', '교회집회']);
});
